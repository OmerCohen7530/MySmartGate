'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getSessionUser } from '@/lib/auth';
import { isDevModeUnlocked } from '@/lib/dev-mode';
import {
  getGateDeviceStatus,
  getMembershipRole,
  getRfLearnSession,
  hasActiveRfLearnSession,
  insertOpenEvent,
  redeemInvite,
  type RfLearnSession,
} from '@/lib/gates';
import { generateGuestToken, generatePairingCode, sha256Hex } from '@/lib/crypto';
import {
  canManage,
  GUEST_PASS_MAX_HOURS,
  GUEST_PASS_PRESETS,
  INVITE_TTL_HOURS,
  isUuid,
  isValidInviteToken,
  normalizeGuestLabel,
  normalizePhone,
  PAIRING_TTL_MINUTES,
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

/** `simulated` (Developer Mode only): a gate for the CLI virtual ESP32, flagged is_simulated. */
export async function createGateAction(name: string, simulated = false): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;

  const gateName = (name ?? '').trim();
  if (gateName.length < 2 || gateName.length > 60) return fail('Gate name must be 2–60 characters.');
  if (simulated && !(await isDevModeUnlocked(user.id))) return fail('Unlock Developer Mode to create a simulated gate.');

  // Generated here so the id is known without a RETURNING (which RLS SELECT could block).
  // No device secret: the ESP32 gets one by pairing with a 6-digit code from the gate settings.
  const gateId = randomUUID();

  // Inserted as the user so the `on_gate_created` trigger and RLS see auth.uid().
  const supabase = await createClient();
  const { error } = await supabase
    .from('gates')
    .insert({ id: gateId, name: gateName, owner_id: user.id, is_simulated: simulated === true });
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
  redirect(`/gates/${gateId}/setup`);
}

export async function triggerOpenGateAction(gateId: string): Promise<ActionResult<{ eventId: string }>> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;
  if (!isUuid(gateId)) return fail('Unknown gate.');

  const role = await getMembershipRole(gateId, user.id);
  if (!role) return fail('You do not have access to this gate.');

  return insertOpenEvent(gateId, { userId: user.id });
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

// ---------------------------------------------------------------------------------------------
// Device pairing
// ---------------------------------------------------------------------------------------------

/**
 * A fresh 6-digit pairing code for this gate, valid for 10 minutes and once. Only its SHA-256 is
 * stored; the code is returned to the owner/admin to type into the ESP32 setup portal.
 * Pairing a new device replaces the old device's secret, so the old device stops working.
 */
export async function generatePairingCodeAction(
  gateId: string,
): Promise<ActionResult<{ code: string; expiresAt: string }>> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;

  const admin = createAdminClient();
  // Free codes that ran out, so they do not collide with new ones.
  await admin
    .from('gates')
    .update({ pairing_code_hash: null, pairing_expires_at: null })
    .lt('pairing_expires_at', new Date().toISOString());

  const expiresAt = new Date(Date.now() + PAIRING_TTL_MINUTES * 60_000).toISOString();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generatePairingCode();
    const { error } = await admin
      .from('gates')
      .update({ pairing_code_hash: sha256Hex(code), pairing_expires_at: expiresAt })
      .eq('id', gateId);
    if (!error) return { ok: true, code, expiresAt };
    if (error.code !== '23505') break; // anything but "another gate holds this code right now"
  }
  return fail('Could not create a pairing code. Please try again.');
}

export async function cancelPairingCodeAction(gateId: string): Promise<ActionResult> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  const admin = createAdminClient();
  const { error } = await admin.from('gates').update({ pairing_code_hash: null, pairing_expires_at: null }).eq('id', gateId);
  if (error) return fail('Could not cancel the code. Please try again.');
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Guest passes
// ---------------------------------------------------------------------------------------------

/**
 * Create a guest pass. `duration` is a preset id ("1h", "4h", "24h", "7d") or an ISO date-time
 * for a custom expiry (at most 30 days ahead). Returns the raw token once; only its hash is stored.
 */
export async function createGuestPassAction(
  gateId: string,
  rawLabel: string,
  duration: string,
): Promise<ActionResult<{ token: string; expiresAt: string; label: string }>> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;

  const label = normalizeGuestLabel(rawLabel);
  if (!label) return fail('Give the pass a short label (1–40 characters), e.g. "Courier".');

  const now = Date.now();
  const preset = GUEST_PASS_PRESETS.find((p) => p.id === duration);
  let expiresMs: number;
  if (preset) {
    expiresMs = now + preset.hours * 3600_000;
  } else {
    expiresMs = new Date(duration).getTime();
    if (!Number.isFinite(expiresMs)) return fail('Choose how long the pass is valid.');
    if (expiresMs <= now + 60_000) return fail('The expiry must be in the future.');
    if (expiresMs > now + GUEST_PASS_MAX_HOURS * 3600_000) return fail('A guest pass can last at most 30 days.');
  }
  const expiresAt = new Date(expiresMs).toISOString();

  const token = generateGuestToken();
  const admin = createAdminClient();
  const { error } = await admin.from('guest_passes').insert({
    gate_id: gateId,
    created_by: auth.user.id,
    label,
    token_hash: sha256Hex(token),
    expires_at: expiresAt,
  });
  if (error) return fail('Could not create the guest pass. Please try again.');

  revalidatePath(`/gates/${gateId}/settings`);
  return { ok: true, token, expiresAt, label };
}

export async function revokeGuestPassAction(gateId: string, passId: string): Promise<ActionResult> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  if (!isUuid(passId)) return fail('Unknown guest pass.');

  const admin = createAdminClient();
  const { error } = await admin
    .from('guest_passes')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', passId)
    .eq('gate_id', gateId)
    .is('revoked_at', null);
  if (error) return fail('Could not revoke the pass. Please try again.');

  revalidatePath(`/gates/${gateId}/settings`);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Remote learning
// ---------------------------------------------------------------------------------------------

/**
 * Start a 30-second "learn remote" scan. Inserting the session makes a DB trigger broadcast
 * `learn_rf_start` on gate-device:<gateId>; the device claims the session before it listens.
 */
export async function startRfLearnAction(gateId: string): Promise<ActionResult<{ sessionId: string }>> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;

  const device = await getGateDeviceStatus(gateId);
  if (!device.paired) return fail('Pair the ESP32 controller first.');
  if (await hasActiveRfLearnSession(gateId)) return fail('A remote scan is already running. Wait for it to finish.');

  const admin = createAdminClient();
  const { data, error } = await admin
    .from('rf_learn_sessions')
    .insert({ gate_id: gateId, created_by: auth.user.id })
    .select('id')
    .single();
  if (error || !data) return fail('Could not start the scan. Please try again.');
  return { ok: true, sessionId: data.id as string };
}

export async function getRfLearnSessionAction(
  gateId: string,
  sessionId: string,
): Promise<ActionResult<{ session: RfLearnSession }>> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  if (!isUuid(sessionId)) return fail('Unknown scan.');
  const session = await getRfLearnSession(gateId, sessionId);
  if (!session) return fail('Unknown scan.');
  if (session.status === 'captured') {
    revalidatePath('/');
    revalidatePath(`/gates/${gateId}/settings`);
  }
  return { ok: true, session };
}

// ---------------------------------------------------------------------------------------------
// Onboarding (/gates/[id]/setup)
// ---------------------------------------------------------------------------------------------

export type GateSetupStatus = { paired: boolean; lastSeenAt: string | null; rfLearned: boolean };

/** Polled by the setup stepper to advance on its own when the device pairs / learns the remote. */
export async function getGateSetupStatusAction(gateId: string): Promise<ActionResult<{ status: GateSetupStatus }>> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  const d = await getGateDeviceStatus(gateId);
  return { ok: true, status: { paired: d.paired, lastSeenAt: d.lastSeenAt, rfLearned: !!d.rf } };
}

/**
 * Status of an open event, for members. The OPEN button polls this next to its postgres_changes
 * subscription, so "Opened!" shows even when the realtime feed is late or unavailable.
 */
export async function getEventStatusAction(
  gateId: string,
  eventId: string,
): Promise<ActionResult<{ status: 'pending' | 'executed' | 'expired' }>> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;
  if (!isUuid(gateId) || !isUuid(eventId)) return fail('Unknown request.');
  if (!(await getMembershipRole(gateId, user.id))) return fail('You do not have access to this gate.');
  const admin = createAdminClient();
  const { data } = await admin.from('gate_events').select('status').eq('id', eventId).eq('gate_id', gateId).maybeSingle();
  if (!data) return fail('Unknown request.');
  return { ok: true, status: data.status as 'pending' | 'executed' | 'expired' };
}

// ---------------------------------------------------------------------------------------------
// Gate lifecycle: nickname (any member), rename + unpair (owner/admin), delete (owner)
// ---------------------------------------------------------------------------------------------

/** Set or clear (empty string) the caller's own nickname for a gate. Never touches the role. */
export async function setGateNicknameAction(gateId: string, rawName: string): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;
  if (!isUuid(gateId)) return fail('Unknown gate.');
  if (!(await getMembershipRole(gateId, user.id))) return fail('You do not have access to this gate.');

  const name = (rawName ?? '').replace(/\s+/g, ' ').trim();
  if (name.length > 60) return fail('A nickname can be at most 60 characters.');

  const admin = createAdminClient();
  const { error } = await admin
    .from('gate_members')
    .update({ custom_name: name || null })
    .eq('gate_id', gateId)
    .eq('user_id', user.id);
  if (error) return fail('Could not save the nickname. Please try again.');

  revalidatePath('/');
  revalidatePath(`/gates/${gateId}/settings`);
  return { ok: true };
}

/** Rename the gate for everyone (owner/admin). */
export async function renameGateAction(gateId: string, rawName: string): Promise<ActionResult> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;
  const name = (rawName ?? '').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 60) return fail('Gate name must be 2–60 characters.');

  const admin = createAdminClient();
  const { error } = await admin.from('gates').update({ name }).eq('id', gateId);
  if (error) return fail('Could not rename the gate. Please try again.');

  revalidatePath('/');
  revalidatePath(`/gates/${gateId}/settings`);
  return { ok: true };
}

/**
 * Unpair the controller (owner/admin): forget its secret, activity and remote, keep the gate,
 * members and history. The old ESP32 / simulator is rejected on its next RPC.
 */
export async function unpairControllerAction(gateId: string): Promise<ActionResult> {
  const auth = await requireManager(gateId);
  if (auth.error) return auth.error;

  const admin = createAdminClient();
  const { error } = await admin
    .from('gates')
    .update({
      device_secret: null,
      device_secret_hash: null,
      pairing_code_hash: null,
      pairing_expires_at: null,
      last_seen_at: null,
      rf_learned_at: null,
      rf_bits: null,
      rf_protocol: null,
    })
    .eq('id', gateId);
  if (error) return fail('Could not unpair the controller. Please try again.');

  revalidatePath('/');
  revalidatePath(`/gates/${gateId}/settings`);
  return { ok: true };
}

/**
 * Delete the gate (owner only). `confirmName` must equal the global gate name exactly. Cascades to
 * members, invites, guest passes, learn sessions and the activity log.
 */
export async function deleteGateAction(gateId: string, confirmName: string): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return NOT_SIGNED_IN;
  if (!isUuid(gateId)) return fail('Unknown gate.');
  if ((await getMembershipRole(gateId, user.id)) !== 'owner') return fail('Only the gate owner can delete it.');

  const admin = createAdminClient();
  const { data: gate } = await admin.from('gates').select('name').eq('id', gateId).maybeSingle();
  if (!gate) return fail('Unknown gate.');
  if (confirmName !== gate.name) return fail('Type the gate name exactly to confirm.');

  const { error } = await admin.from('gates').delete().eq('id', gateId);
  if (error) return fail('Could not delete the gate. Please try again.');

  revalidatePath('/');
  redirect('/');
}
