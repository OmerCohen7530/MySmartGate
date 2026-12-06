import 'server-only';
import { cookies } from 'next/headers';
import { DEV_COOKIE_NAME, verifyDevCookie } from '@/lib/dev-cookie';

/** HMAC key for the Developer Mode cookie: server-only, never sent to the browser. */
export const devCookieKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

/** Is Developer Mode unlocked for this user? (valid signed cookie bound to their id) */
export async function isDevModeUnlocked(userId: string): Promise<boolean> {
  const value = (await cookies()).get(DEV_COOKIE_NAME)?.value;
  return verifyDevCookie(value, userId, devCookieKey());
}
