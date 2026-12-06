import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { generateDeviceSecret, sha256Hex } from '@/lib/crypto';
import { normalizePairingCode } from '@/lib/utils';

/**
 * POST /api/device/pair  { "pairing_code": "123-456" }
 *
 * Called by the ESP32 setup portal (and scripts/esp32-sim.mjs). Swaps a valid, unexpired 6-digit
 * code for a fresh device secret, once. The DB keeps only the secret's SHA-256; the plaintext is in
 * this response and then only in the device's NVS. Wrong codes are throttled inside device_pair().
 *
 * Response 200: { gate_id, device_secret, supabase_url, supabase_anon_key }
 * The anon key is public by design (it is in every browser bundle); the device secret is not.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: 'invalid_json' });
  }
  const code = normalizePairingCode((body as { pairing_code?: unknown } | null)?.pairing_code);
  if (!code) return json(400, { error: 'invalid_code_format' });

  const client =
    request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const deviceSecret = generateDeviceSecret();

  const admin = createAdminClient();
  const { data, error } = await admin.rpc('device_pair', {
    p_code_hash: sha256Hex(code),
    p_secret_hash: sha256Hex(deviceSecret),
    p_client: client,
  });
  if (error) {
    console.error('[pair] device_pair failed:', error.code, error.message);
    return json(500, { error: 'server_error' });
  }

  const result = data as { status: 'paired'; gate_id: string } | { status: 'invalid' | 'rate_limited' };
  if (result.status === 'rate_limited') return json(429, { error: 'too_many_attempts' });
  if (result.status !== 'paired') return json(404, { error: 'invalid_or_expired_code' });

  return json(200, {
    gate_id: result.gate_id,
    device_secret: deviceSecret,
    supabase_url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    supabase_anon_key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
}

function json(status: number, body: object) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
