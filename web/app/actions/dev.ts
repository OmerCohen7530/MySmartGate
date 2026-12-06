'use server';

import { createHash, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getSessionUser } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { DEV_COOKIE_NAME, DEV_COOKIE_TTL_MS, signDevCookie } from '@/lib/dev-cookie';
import { devCookieKey } from '@/lib/dev-mode';
import type { ActionResult } from './gates';

/*
 * Developer Mode unlock. The PIN lives only in the server environment (DEV_MODE_PIN, in .env.local and
 * the Vercel project), is compared in constant time here, and is never part of a client bundle.
 * Five wrong PINs per user lock the form for 15 minutes.
 */

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

const digest = (v: string) => createHash('sha256').update(v, 'utf8').digest();

export async function unlockDevModeAction(rawPin: string): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return { ok: false, error: 'Your session has expired. Sign in again.' };

  const expected = process.env.DEV_MODE_PIN;
  if (!expected) return { ok: false, error: 'Developer Mode is not configured on this server.' };

  const admin = createAdminClient();
  const since = new Date(Date.now() - LOCK_MINUTES * 60_000).toISOString();
  const { count } = await admin
    .from('dev_mode_unlock_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .eq('success', false)
    .gte('created_at', since);
  if ((count ?? 0) >= MAX_FAILURES) {
    return { ok: false, error: `Too many wrong PINs. Try again in ${LOCK_MINUTES} minutes.` };
  }

  const pin = String(rawPin ?? '').replace(/\D/g, '');
  const ok = pin.length > 0 && timingSafeEqual(digest(pin), digest(expected));
  await admin.from('dev_mode_unlock_attempts').insert({ user_id: user.id, success: ok });
  if (!ok) return { ok: false, error: 'Wrong PIN.' };

  const expiresAt = Date.now() + DEV_COOKIE_TTL_MS;
  (await cookies()).set(DEV_COOKIE_NAME, signDevCookie(user.id, expiresAt, devCookieKey()), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: new Date(expiresAt),
  });
  revalidatePath('/gates/new');
  return { ok: true };
}

export async function lockDevModeAction(): Promise<ActionResult> {
  (await cookies()).delete(DEV_COOKIE_NAME);
  revalidatePath('/gates/new');
  return { ok: true };
}
