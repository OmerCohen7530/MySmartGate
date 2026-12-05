'use server';

import { randomBytes, randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getSessionUser } from '@/lib/auth';
import { getMembershipRole, redeemInvite } from '@/lib/gates';
import {
  canManage,
  DEBOUNCE_SECONDS,
  INVITE_TTL_HOURS,
  isUuid,
  isValidInviteToken,
  normalizePhone,
  PhoneFormatError,
  type GateRole,
} from '@/lib/utils';

/*
 * Every action re-checks the caller: server actions are public HTTP endpoints, whatever the UI shows.
 * Writes go through the admin client only after the explicit role check right above them.
 */

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const NOT_SIGNED_IN = fail('Your session has expired. Sign in again.');

const isAssignableRole = (r: unknown): r is Exclude<GateRole, 'owner'> => r === 'admin' || r === 'member';

// ---------------------------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------------------------

export async function createGateAction(
  name: string,
): Promise<ActionResult<{ gateId: string; deviceSecret: string }>> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;

  const gateName = (name ?? '').trim();
  if (gateName.length < 2 || gateName.length > 60) return fail('Gate name must be 2–60 characters.');

  // Generated here so the id/secret are known without a RETURNING (which RLS SELECT could block).
  const gateId = randomUUID();
  const deviceSecret = randomBytes(24).toString('hex');

  // Inserted as the user so the `on_gate_created` trigger and RLS see auth.uid().
  const supabase = await createClient();
  const { error } = await supabase
    .from('gates')
    .insert({ id: gateId, name: gateName, owner_id: user.id, device_secret: deviceSecret });
  if (error) return fail('Could not create the gate. Please try again.');

  // Belt and braces: make sure the creator is the owner even if the trigger did not run.
  const role = await getMembershipRole(gateId, user.id);
  if (role !== 'owner') {
    const admin = createAdminClient();
    await admin
      .from('gate_members')
      .upsert({ gate_id: gateId, user_id: user.id, role: 'owner' }, { onConflict: 'gate_id,user_id' });
  }

  revalidatePath('/');
  return { ok: true, gateId, deviceSecret };
}

export async function triggerOpenGateAction(gateId: string): Promise<ActionResult<{ eventId: string }>> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;
  if (!isUuid(gateId)) return fail('Unknown gate.');

  const role = await getMembershipRole(gateId, user.id);
  if (!role) return fail('You do not have access to this gate.');

  const admin = createAdminClient();

  // 5-second debounce across all members: one RF pulse per window, whoever tapped.
  const since = new Date(Date.now() - DEBOUNCE_SECONDS * 1000).toISOString();
  const { data: recent, error: recentError } = await admin
    .from('gate_events')
    .select('id')
    .eq('gate_id', gateId)
    .gte('created_at', since)
    .limit(1);
  if (recentError) return fail('Could not reach the server. Please try again.');
  if (recent && recent.length > 0) {
    return fail(`The gate was just triggered. Wait ${DEBOUNCE_SECONDS} seconds before trying again.`);
  }

  const { data: event, error } = await admin
    .from('gate_events')
    .insert({ gate_id: gateId, triggered_by: user.id, status: 'pending' })
    .select('id')
    .single();
  if (error || !event) return fail('Could not send the open command. Please try again.');

  return { ok: true, eventId: event.id as string };
}

// ---------------------------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------------------------

type ManagerCheck = { error: { ok: false; error: string } } | { error?: undefined; user: { id: string }; role: GateRole };

async function requireManager(gateId: string): Promise<ManagerCheck> {
  const user = await getSessionUser();
  if (!user) return { error: NOT_SIGNED_IN };
  if (!isUuid(gateId)) return { error: fail('Unknown gate.') };
  const role = await getMembershipRole(gateId, user.id);
  if (!role || !canManage(role)) return { error: fail('Only the gate owner or an admin can do this.') };
  return { user, role };
}

export async function addMemberByPhoneAction(
  gateId: string,
  rawPhone: string,
  role: GateRole,
): Promise<ActionResult<{ fullName: string }>> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  if (!isAssignableRole(role)) return fail('Role must be member or admin.');

  let phone: string;
  try {
    phone = normalizePhone(rawPhone);
  } catch (e) {
    return fail(e instanceof PhoneFormatError ? e.message : 'Invalid phone number.');
  }

  // Profiles of people who share no gate with the caller are hidden by RLS — look up as admin.
  const admin = createAdminClient();
  const { data: profile, error: lookupError } = await admin
    .from('profiles')
    .select('id, full_name')
    .eq('phone', phone)
    .maybeSingle();
  if (lookupError) return fail('Could not look up this phone number.');
  if (!profile) return fail('No MySmartGate user has this phone number. Send them an invite link instead.');

  const existing = await getMembershipRole(gateId, profile.id);
  if (existing === 'owner') return fail('The owner’s role cannot be changed.');

  const { error } = await admin
    .from('gate_members')
    .upsert({ gate_id: gateId, user_id: profile.id, role }, { onConflict: 'gate_id,user_id' });
  if (error) return fail('Could not add this member. Please try again.');

  revalidatePath(`/gates/${gateId}/settings`);
  return { ok: true, fullName: profile.full_name as string };
}

export async function removeMemberAction(gateId: string, targetUserId: string): Promise<ActionResult> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  if (!isUuid(targetUserId)) return fail('Unknown member.');

  const targetRole = await getMembershipRole(gateId, targetUserId);
  if (!targetRole) return fail('This person is not a member of the gate.');
  if (targetRole === 'owner') return fail('The gate owner cannot be removed.');

  const admin = createAdminClient();
  const { error } = await admin.from('gate_members').delete().eq('gate_id', gateId).eq('user_id', targetUserId);
  if (error) return fail('Could not remove this member. Please try again.');

  revalidatePath(`/gates/${gateId}/settings`);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------------------------

export async function createInviteLinkAction(
  gateId: string,
  role: GateRole,
): Promise<ActionResult<{ token: string; expiresAt: string }>> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  if (!isAssignableRole(role)) return fail('Role must be member or admin.');

  const admin = createAdminClient();
  const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3600_000).toISOString();
  const { data, error } = await admin
    .from('gate_invites')
    .insert({ gate_id: gateId, role, created_by: auth.user.id, expires_at: expiresAt })
    .select('token, expires_at')
    .single();
  if (error || !data) return fail('Could not create an invite link. Please try again.');

  return { ok: true, token: data.token as string, expiresAt: data.expires_at as string };
}

export async function acceptInviteAction(token: string): Promise<ActionResult<{ gateId: string }>> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;
  if (!isValidInviteToken(token)) return fail('This invite link is not valid.');

  const res = await redeemInvite(user.id, token);
  if (!res.ok) return res;

  revalidatePath('/');
  return { ok: true, gateId: res.gateId };
}
