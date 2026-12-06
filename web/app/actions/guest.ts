'use server';

import { createAdminClient } from '@/lib/supabase/admin';
import { getGuestPassByToken, insertOpenEvent } from '@/lib/gates';
import { isUuid, isValidGuestToken, type EventStatus } from '@/lib/utils';
import type { ActionResult } from './gates';

/*
 * Guest passes need no account. Each action re-validates the token from scratch (hash lookup,
 * not revoked, not expired) — the page that rendered the button proves nothing.
 */

const INVALID = { ok: false as const, error: 'This guest pass is no longer valid.' };

export async function guestOpenGateAction(token: string): Promise<ActionResult<{ eventId: string }>> {
  if (!isValidGuestToken(token)) return INVALID;
  const pass = await getGuestPassByToken(token);
  if (!pass.ok) return INVALID;
  return insertOpenEvent(pass.gateId, { guestPassId: pass.id, label: pass.label });
}

/**
 * Status of an event this pass created. Guests are anonymous, so they cannot use the
 * postgres_changes feed (RLS); the guest button polls this instead.
 */
export async function guestEventStatusAction(
  token: string,
  eventId: string,
): Promise<ActionResult<{ status: EventStatus }>> {
  if (!isValidGuestToken(token) || !isUuid(eventId)) return INVALID;
  const pass = await getGuestPassByToken(token);
  if (!pass.ok) return INVALID;

  const admin = createAdminClient();
  const { data } = await admin
    .from('gate_events')
    .select('status')
    .eq('id', eventId)
    .eq('guest_pass_id', pass.id)
    .maybeSingle();
  if (!data) return { ok: false, error: 'Unknown request.' };
  return { ok: true, status: data.status as EventStatus };
}
