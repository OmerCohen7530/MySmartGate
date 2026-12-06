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

// ---------------------------------------------------------------------------------------------
// Device pairing
// ---------------------------------------------------------------------------------------------

export const PAIRING_TTL_MINUTES = 10;

/** "123456" -> "123-456". */
export function formatPairingCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

/** Accepts "123-456", "123 456", "123456"; returns the 6 digits or null. */
export function normalizePairingCode(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const digits = String(raw).replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** "just now" / "5m ago" / "3h ago" / "2d ago" for last_seen_at. */
export function formatTimeAgo(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

/** "9:41" / "1:02:03" countdown from milliseconds. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// ---------------------------------------------------------------------------------------------
// Guest passes
// ---------------------------------------------------------------------------------------------

export const GUEST_PASS_PRESETS = [
  { id: '1h', label: '1 hour', hours: 1 },
  { id: '4h', label: '4 hours', hours: 4 },
  { id: '24h', label: '24 hours', hours: 24 },
  { id: '7d', label: '7 days', hours: 24 * 7 },
] as const;
export type GuestPassPreset = (typeof GUEST_PASS_PRESETS)[number]['id'];

/** A guest pass may last at most 30 days. */
export const GUEST_PASS_MAX_HOURS = 24 * 30;

/** Guest tokens are 32 random bytes, base64url (43 chars). */
export function isValidGuestToken(token: string | null | undefined): token is string {
  return !!token && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/** Trimmed label, 1–40 characters, or null. */
export function normalizeGuestLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const label = raw.replace(/\s+/g, ' ').trim();
  return label.length >= 1 && label.length <= 40 ? label : null;
}

// ---------------------------------------------------------------------------------------------
// Remote learning
// ---------------------------------------------------------------------------------------------

/** How long the device listens for the remote (firmware RF_LEARN_TIMEOUT_MS). */
export const RF_LEARN_TIMEOUT_MS = 30_000;

/**
 * Status the learn UI shows. Stored: pending | listening | captured | timeout | expired.
 * Derived: no_response (device never claimed the session), and timeout for a stuck listener.
 */
export type RfLearnStatus = 'pending' | 'listening' | 'captured' | 'timeout' | 'no_response';
