import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { sha256Hex } from '@/lib/crypto';
import {
  DEBOUNCE_SECONDS,
  formatTimeAgo,
  RF_LEARN_TIMEOUT_MS,
  type EventStatus,
  type GateRole,
  type RfLearnStatus,
} from '@/lib/utils';

/*
 * Server-side data access. Every function here uses the service-role client, so callers MUST have
 * checked that the user is allowed to see the gate (getMembershipRole) before using the result.
 * Secret material (device_secret, device_secret_hash, pairing_code_hash, token_hash) is never
 * returned from here.
 */

/** `name` is what this user sees: their own nickname if set, else the gate's global name. */
export type UserGate = { id: string; name: string; globalName: string; customName: string | null; role: GateRole; simulated: boolean };

export type GateEventRow = {
  id: string;
  status: EventStatus;
  created_at: string;
  executed_at: string | null;
  triggered_by_name: string;
  /** True when the event came from a guest pass (triggered_by_name is then the pass label). */
  is_guest: boolean;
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
    .select('role, custom_name, gates(id, name, is_simulated)')
    .eq('user_id', userId);
  if (error) throw new Error(`gate list failed: ${error.message}`);

  type G = { id: string; name: string; is_simulated: boolean | null };
  type Row = { role: GateRole; custom_name: string | null; gates: G | G[] | null };
  return ((data ?? []) as Row[])
    .map((r) => {
      const g = Array.isArray(r.gates) ? r.gates[0] : r.gates;
      return g
        ? {
            id: g.id,
            name: r.custom_name || g.name,
            globalName: g.name,
            customName: r.custom_name ?? null,
            role: r.role,
            simulated: !!g.is_simulated,
          }
        : null;
    })
    .filter((g): g is UserGate => g !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Global name + this user's nickname for one gate (caller has checked membership). */
export async function getGateNames(
  gateId: string,
  userId: string,
): Promise<{ globalName: string; customName: string | null; displayName: string } | null> {
  const admin = createAdminClient();
  const [{ data: gate }, { data: member }] = await Promise.all([
    admin.from('gates').select('name').eq('id', gateId).maybeSingle(),
    admin.from('gate_members').select('custom_name').eq('gate_id', gateId).eq('user_id', userId).maybeSingle(),
  ]);
  if (!gate) return null;
  const customName = (member?.custom_name as string | null) ?? null;
  return { globalName: gate.name as string, customName, displayName: customName || (gate.name as string) };
}

type ProfileEmbed = { full_name: string; phone?: string; email?: string };
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

export async function getRecentEvents(gateId: string, limit = 10): Promise<GateEventRow[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('gate_events')
    .select('id, status, created_at, executed_at, actor_label, guest_pass_id, profiles(full_name)')
    .eq('gate_id', gateId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`events lookup failed: ${error.message}`);

  type Row = Omit<GateEventRow, 'triggered_by_name' | 'display_status' | 'is_guest'> & {
    actor_label: string | null;
    guest_pass_id: string | null;
    profiles: ProfileEmbed | ProfileEmbed[] | null;
  };
  const now = Date.now();
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id,
    status: r.status,
    created_at: r.created_at,
    executed_at: r.executed_at,
    triggered_by_name: one(r.profiles)?.full_name ?? r.actor_label ?? 'Unknown user',
    is_guest: !one(r.profiles) && r.actor_label !== null,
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

// ---------------------------------------------------------------------------------------------
// Device status (pairing + last activity)
// ---------------------------------------------------------------------------------------------

export type GateDeviceStatus = {
  /** A device secret exists: some device was paired (or flashed before pairing existed). */
  paired: boolean;
  lastSeenAt: string | null;
  /** "Last active 5m ago" / "Paired, waiting for first boot" / "Not paired yet". */
  label: string;
  /** Expiry of a pairing code that is still valid, else null. */
  pairingExpiresAt: string | null;
  /** Created in Developer Mode for the CLI simulator (virtual ESP32). */
  simulated: boolean;
  /** The device reported a learned remote code (the code itself never leaves the device). */
  rf: { learnedAt: string; bits: number | null; protocol: number | null } | null;
};

export async function getGateDeviceStatus(gateId: string): Promise<GateDeviceStatus> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('gates')
    .select('device_secret_hash, last_seen_at, pairing_expires_at, rf_learned_at, rf_bits, rf_protocol, is_simulated')
    .eq('id', gateId)
    .maybeSingle();
  if (error) throw new Error(`device status lookup failed: ${error.message}`);

  const now = Date.now();
  const paired = !!data?.device_secret_hash;
  const lastSeenAt = (data?.last_seen_at as string | null) ?? null;
  const pairingExpiresAt =
    data?.pairing_expires_at && new Date(data.pairing_expires_at).getTime() > now ? (data.pairing_expires_at as string) : null;
  const label = lastSeenAt
    ? `Last active ${formatTimeAgo(lastSeenAt, now)}`
    : paired
      ? 'No device activity yet'
      : 'Not paired yet';
  const rf = data?.rf_learned_at
    ? { learnedAt: data.rf_learned_at as string, bits: data.rf_bits as number | null, protocol: data.rf_protocol as number | null }
    : null;
  return { paired, lastSeenAt, label, pairingExpiresAt, rf, simulated: !!data?.is_simulated };
}

// ---------------------------------------------------------------------------------------------
// Guest passes
// ---------------------------------------------------------------------------------------------

export type GuestPassRow = { id: string; label: string; expires_at: string; created_at: string };

/** Passes that can still open the gate, soonest expiry first. */
export async function listActiveGuestPasses(gateId: string): Promise<GuestPassRow[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('guest_passes')
    .select('id, label, expires_at, created_at')
    .eq('gate_id', gateId)
    .is('revoked_at', null)
    .gt('expires_at', new Date().toISOString())
    .order('expires_at', { ascending: true });
  if (error) throw new Error(`guest pass lookup failed: ${error.message}`);
  return (data ?? []) as GuestPassRow[];
}

export type GuestPassLookup =
  | { ok: true; id: string; gateId: string; gateName: string; label: string; expiresAt: string }
  | { ok: false; reason: 'invalid' | 'expired' | 'revoked' };

/** Resolve a raw guest token (from the URL) to its pass. Only the hash is compared. */
export async function getGuestPassByToken(token: string): Promise<GuestPassLookup> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('guest_passes')
    .select('id, gate_id, label, expires_at, revoked_at, gates(name)')
    .eq('token_hash', sha256Hex(token))
    .maybeSingle();
  if (error) throw new Error(`guest pass lookup failed: ${error.message}`);
  if (!data) return { ok: false, reason: 'invalid' };
  if (data.revoked_at) return { ok: false, reason: 'revoked' };
  if (new Date(data.expires_at as string).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
  const gate = one(data.gates as { name: string } | { name: string }[] | null);
  return {
    ok: true,
    id: data.id as string,
    gateId: data.gate_id as string,
    gateName: gate?.name ?? 'Gate',
    label: data.label as string,
    expiresAt: data.expires_at as string,
  };
}

// ---------------------------------------------------------------------------------------------
// Opening (shared by members and guests)
// ---------------------------------------------------------------------------------------------

export type OpenActor = { userId: string } | { guestPassId: string; label: string };

/**
 * Insert a pending open event, after the 5-second debounce across everyone who can open the gate.
 * The caller must already have checked that `actor` may open `gateId`.
 */
export async function insertOpenEvent(
  gateId: string,
  actor: OpenActor,
): Promise<{ ok: true; eventId: string } | { ok: false; error: string }> {
  const admin = createAdminClient();

  const since = new Date(Date.now() - DEBOUNCE_SECONDS * 1000).toISOString();
  const { data: recent, error: recentError } = await admin
    .from('gate_events')
    .select('id')
    .eq('gate_id', gateId)
    .gte('created_at', since)
    .limit(1);
  if (recentError) return { ok: false, error: 'Could not reach the server. Please try again.' };
  if (recent && recent.length > 0) {
    return { ok: false, error: `The gate was just triggered. Wait ${DEBOUNCE_SECONDS} seconds before trying again.` };
  }

  const row: Record<string, string | null> =
    'userId' in actor
      ? { gate_id: gateId, triggered_by: actor.userId, status: 'pending' }
      : { gate_id: gateId, triggered_by: null, guest_pass_id: actor.guestPassId, actor_label: actor.label, status: 'pending' };
  const { data: event, error } = await admin.from('gate_events').insert(row).select('id').single();
  if (error || !event) return { ok: false, error: 'Could not send the open command. Please try again.' };
  return { ok: true, eventId: event.id as string };
}

// ---------------------------------------------------------------------------------------------
// Remote learning sessions
// ---------------------------------------------------------------------------------------------

export type RfLearnSession = {
  id: string;
  status: RfLearnStatus;
  rfBits: number | null;
  rfProtocol: number | null;
  rfCodeHint: string | null;
};

/** Is a scan already running on this gate? (created < 40 s ago and not finished) */
/** The device claims a scan within about a second when it is online. */
const RF_LEARN_CLAIM_WINDOW_MS = 12_000;

export async function hasActiveRfLearnSession(gateId: string): Promise<boolean> {
  const admin = createAdminClient();
  const since = new Date(Date.now() - RF_LEARN_TIMEOUT_MS - 10_000).toISOString();
  const { data, error } = await admin
    .from('rf_learn_sessions')
    .select('status, created_at, claimed_at')
    .eq('gate_id', gateId)
    .in('status', ['pending', 'listening'])
    .gte('created_at', since);
  if (error) throw new Error(`learn session lookup failed: ${error.message}`);
  // Same windows as getRfLearnSession: a scan the device never claimed (offline, rebooting) stops
  // blocking as soon as the UI reports "did not respond", instead of for the whole 40 s.
  const now = Date.now();
  return (data ?? []).some((s) =>
    s.status === 'pending'
      ? now - new Date(s.created_at as string).getTime() <= RF_LEARN_CLAIM_WINDOW_MS
      : now - new Date((s.claimed_at ?? s.created_at) as string).getTime() <= RF_LEARN_TIMEOUT_MS + 10_000,
  );
}

/** Authoritative session state for the UI (broadcasts only hint that it changed). */
export async function getRfLearnSession(gateId: string, sessionId: string): Promise<RfLearnSession | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('rf_learn_sessions')
    .select('id, status, rf_bits, rf_protocol, rf_code_hint, created_at, claimed_at')
    .eq('id', sessionId)
    .eq('gate_id', gateId)
    .maybeSingle();
  if (error) throw new Error(`learn session lookup failed: ${error.message}`);
  if (!data) return null;

  const now = Date.now();
  let status = data.status as RfLearnStatus | 'expired';
  if (status === 'expired') status = 'no_response';
  // The device claims within a second when online; give it 12 s before calling it unreachable.
  if (status === 'pending' && now - new Date(data.created_at as string).getTime() > RF_LEARN_CLAIM_WINDOW_MS) status = 'no_response';
  // A device that rebooted mid-scan never reports: stop waiting a little after its window.
  if (status === 'listening' && now - new Date((data.claimed_at ?? data.created_at) as string).getTime() > RF_LEARN_TIMEOUT_MS + 10_000) {
    status = 'timeout';
  }
  return {
    id: data.id as string,
    status,
    rfBits: (data.rf_bits as number | null) ?? null,
    rfProtocol: (data.rf_protocol as number | null) ?? null,
    rfCodeHint: (data.rf_code_hint as string | null) ?? null,
  };
}
