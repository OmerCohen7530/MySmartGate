import 'server-only';
import { createHash, randomBytes, randomInt } from 'node:crypto';

/** Lowercase hex SHA-256 — matches encode(sha256(convert_to(x, 'UTF8')), 'hex') in Postgres. */
export const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

/** Uniformly random 6-digit code, leading zeros kept. */
export const generatePairingCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

/** 32-byte device secret, 64 hex chars. */
export const generateDeviceSecret = () => randomBytes(32).toString('hex');

/** 32-byte URL-safe guest token (43 chars). */
export const generateGuestToken = () => randomBytes(32).toString('base64url');
