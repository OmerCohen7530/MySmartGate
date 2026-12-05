/**
 * Shared helpers safe for both server and client code.
 */

export class PhoneFormatError extends Error {
  constructor(message = 'Invalid phone number') {
    super(message);
    this.name = 'PhoneFormatError';
  }
}

const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normalize a phone number to E.164.
 *
 *   "050-1234567"      -> "+972501234567"
 *   "0501234567"       -> "+972501234567"
 *   "972501234567"     -> "+972501234567"
 *   "+972 50 123 4567" -> "+972501234567"
 *   "00447911123456"   -> "+447911123456"
 *   "+1 (415) 555-0100"-> "+14155550100"
 *
 * Throws PhoneFormatError when the input cannot be a valid E.164 number.
 */
export function normalizePhone(rawPhone: string): string {
  let p = (rawPhone ?? '').trim().replace(/[\s\-().]/g, '');
  if (!p) throw new PhoneFormatError('Phone number is required');

  if (p.startsWith('00')) {
    p = `+${p.slice(2)}`;
  } else if (!p.startsWith('+')) {
    if (p.startsWith('972')) {
      p = `+${p}`;
    } else if (p.startsWith('0')) {
      // Israeli national format: 05X-XXXXXXX (mobile) or 0X-XXXXXXX (landline).
      p = `+972${p.slice(1)}`;
    } else {
      throw new PhoneFormatError('Use a local Israeli number (05X…) or an international one (+…)');
    }
  }

  // Israeli numbers written as +9720… (trunk zero kept by mistake).
  if (p.startsWith('+9720')) p = `+972${p.slice(5)}`;

  if (!/^\+\d+$/.test(p) || !E164.test(p)) {
    throw new PhoneFormatError('Invalid phone number');
  }
  if (p.startsWith('+972') && !/^\+972\d{8,9}$/.test(p)) {
    throw new PhoneFormatError('Invalid Israeli phone number');
  }
  return p;
}

/** Like normalizePhone, but returns null instead of throwing. */
export function tryNormalizePhone(rawPhone: string): string | null {
  try {
    return normalizePhone(rawPhone);
  } catch {
    return null;
  }
}

/** "+972501234567" -> "050-123-4567" for display; other countries are returned as-is. */
export function formatPhoneForDisplay(e164: string): string {
  const m = /^\+972(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `0${m[1]}-${m[2]}-${m[3]}` : e164;
}

export const APP_TIME_ZONE = 'Asia/Jerusalem';

/** "Dec 5, 14:03" in Israel time — used by server components, so no hydration mismatch. */
export function formatDateTime(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

/** "in 47 hours" / "in 12 minutes" for invite expiry. */
export function formatTimeUntil(iso: string, now: number = Date.now()): string {
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return 'expired';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  return `in ${Math.round(minutes / 60)} h`;
}

/** Tiny className joiner (no dependency). */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Invite tokens are DB-generated hex; accept a conservative charset only. */
export function isValidInviteToken(token: string | null | undefined): token is string {
  return !!token && /^[A-Za-z0-9_-]{16,128}$/.test(token);
}

export function isUuid(v: string | null | undefined): v is string {
  return !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

export type GateRole = 'owner' | 'admin' | 'member';
export type EventStatus = 'pending' | 'executed' | 'expired';

export const canManage = (role: GateRole | null | undefined) => role === 'owner' || role === 'admin';

export const DEBOUNCE_SECONDS = 5;
export const INVITE_TTL_HOURS = 48;

export const presenceTopic = (gateId: string) => `gate-presence:${gateId}`;
/** Presence key the ESP32 tracks itself under. */
export const DEVICE_PRESENCE_KEY = 'device';
