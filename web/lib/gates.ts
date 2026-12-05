import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import type { EventStatus, GateRole } from '@/lib/utils';

/*
 * Server-side data access. Every function here uses the service-role client, so callers MUST have
 * checked that the user is allowed to see the gate (getMembershipRole) before using the result.
 * device_secret is never selected here.
 */

export type UserGate = { id: string; name: string; role: GateRole };

export type GateEventRow = {
  id: string;
  status: EventStatus;
  created_at: string;
  executed_at: string | null;
  triggered_by_name: string;
  /** Status to show: a pending event the device never claimed within 15 s is shown as expired. */
  display_status: EventStatus;
};

export type GateMemberRow = {
  user_id: string;
  role: GateRole;
  added_at: string;
  full_name: string;
  phone: string;
  email: string;
};

const ROLE_RANK: Record<GateRole, number> = { member: 1, admin: 2, owner: 3 };
export const roleRank = (r: GateRole) => ROLE_RANK[r];

export async function getMembershipRole(gateId: string, userId: string): Promise<GateRole | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('gate_members')
    .select('role')
    .eq('gate_id', gateId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`membership lookup failed: ${error.message}`);
  return (data?.role as GateRole | undefined) ?? null;
}

export async function listUserGates(userId: string): Promise<UserGate[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('gate_members')
    .select('role, gates(id, name)')
    .eq('user_id', userId);
  if (error) throw new Error(`gate list failed: ${error.message}`);

  type Row = { role: GateRole; gates: { id: string; name: string } | { id: string; name: string }[] | null };
  return ((data ?? []) as Row[])
    .map((r) => {
      const g = Array.isArray(r.gates) ? r.gates[0] : r.gates;
      return g ? { id: g.id, name: g.name, role: r.role } : null;
    })
    .filter((g): g is UserGate => g !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getGateName(gateId: string): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin.from('gates').select('name').eq('id', gateId).maybeSingle();
  return data?.name ?? null;
}

type ProfileEmbed = { full_name: string; phone?: string; email?: string };
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

export async function getRecentEvents(gateId: string, limit = 10): Promise<GateEventRow[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('gate_events')
    .select('id, status, created_at, executed_at, profiles(full_name)')
    .eq('gate_id', gateId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`events lookup failed: ${error.message}`);

  type Row = Omit<GateEventRow, 'triggered_by_name' | 'display_status'> & { profiles: ProfileEmbed | ProfileEmbed[] | null };
  const now = Date.now();
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id,
    status: r.status,
    created_at: r.created_at,
    executed_at: r.executed_at,
    triggered_by_name: one(r.profiles)?.full_name ?? 'Unknown user',
    display_status:
      r.status === 'pending' && now - new Date(r.created_at).getTime() > 15_000 ? 'expired' : r.status,
  }));
}

export async function getGateMembers(gateId: string): Promise<GateMemberRow[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('gate_members')
    .select('user_id, role, added_at, profiles(full_name, phone, email)')
    .eq('gate_id', gateId);
  if (error) throw new Error(`members lookup failed: ${error.message}`);

  type Row = { user_id: string; role: GateRole; added_at: string; profiles: ProfileEmbed | ProfileEmbed[] | null };
  return ((data ?? []) as Row[])
    .map((r) => {
      const p = one(r.profiles);
      return {
        user_id: r.user_id,
        role: r.role,
        added_at: r.added_at,
        full_name: p?.full_name ?? 'Unknown user',
        phone: p?.phone ?? '',
        email: p?.email ?? '',
      };
    })
    .sort((a, b) => roleRank(b.role) - roleRank(a.role) || a.full_name.localeCompare(b.full_name));
}

export type InviteRedeemResult =
  | { ok: true; gateId: string; gateName: string; alreadyMember: boolean }
  | { ok: false; error: string };

/** Look up an invite by token. Returns null when it does not exist. */
export async function getInvite(token: string) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('gate_invites')
    .select('id, gate_id, role, expires_at, gates(name)')
    .eq('token', token)
    .maybeSingle();
  if (error) throw new Error(`invite lookup failed: ${error.message}`);
  if (!data) return null;
  const gate = one(data.gates as { name: string } | { name: string }[] | null);
  return {
    id: data.id as string,
    gateId: data.gate_id as string,
    role: data.role as GateRole,
    expiresAt: data.expires_at as string,
    gateName: gate?.name ?? 'Gate',
    expired: new Date(data.expires_at as string).getTime() <= Date.now(),
  };
}

/**
 * Add userId to the invite's gate. Invites are reusable until they expire, and never lower the
 * role of someone who is already a member.
 */
export async function redeemInvite(userId: string, token: string): Promise<InviteRedeemResult> {
  const invite = await getInvite(token);
  if (!invite) return { ok: false, error: 'This invite link is not valid.' };
  if (invite.expired) return { ok: false, error: 'This invite link has expired. Ask for a new one.' };

  const current = await getMembershipRole(invite.gateId, userId);
  if (current && roleRank(current) >= roleRank(invite.role)) {
    return { ok: true, gateId: invite.gateId, gateName: invite.gateName, alreadyMember: true };
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from('gate_members')
    .upsert({ gate_id: invite.gateId, user_id: userId, role: invite.role }, { onConflict: 'gate_id,user_id' });
  if (error) return { ok: false, error: 'Could not join the gate. Please try again.' };

  return { ok: true, gateId: invite.gateId, gateName: invite.gateName, alreadyMember: false };
}
