import { createHmac, timingSafeEqual } from 'node:crypto';

/*
 * Developer Mode cookie: "<userId>.<expiresAtMs>.<hmac>". Signed with a server-only key and bound to
 * the user, so it cannot be forged, extended or reused by another account. Pure functions (no
 * Next.js imports) so they can be unit-tested; lib/dev-mode.ts wires them to cookies().
 */

export const DEV_COOKIE_NAME = 'msg_dev_mode';
export const DEV_COOKIE_TTL_MS = 7 * 24 * 3600_000;

const sign = (payload: string, key: string) => createHmac('sha256', key).update(`dev-mode:${payload}`).digest('base64url');

export function signDevCookie(userId: string, expiresAtMs: number, key: string): string {
  const payload = `${userId}.${expiresAtMs}`;
  return `${payload}.${sign(payload, key)}`;
}

export function verifyDevCookie(value: string | undefined, userId: string, key: string, now: number = Date.now()): boolean {
  if (!value || !key) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [uid, exp, sig] = parts;
  if (uid !== userId || !/^\d{13}$/.test(exp) || Number(exp) <= now) return false;
  const expected = Buffer.from(sign(`${uid}.${exp}`, key));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
