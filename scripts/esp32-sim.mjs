#!/usr/bin/env node
// MySmartGate — ESP32 hardware simulator. Speaks the same protocol as firmware/src/main.cpp, so the
// web app (dashboard and guest passes) gets real "Opened!" confirmations without any hardware.
//
//   node scripts/esp32-sim.mjs --pair 123-456 [--url http://localhost:3000]   pair, save .sim-nvs.json
//   node scripts/esp32-sim.mjs                                                 run (normal mode)
//   node scripts/esp32-sim.mjs --reset                                         forget the pairing
//
// .sim-nvs.json plays the ESP32's NVS. It holds the device secret: it is git-ignored and chmod 600.
// Needs Node 22+ (global fetch/WebSocket) and `npm install` in web/ (for @supabase/supabase-js).

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NVS_FILE = join(ROOT, '.sim-nvs.json');
const DEFAULT_API_BASE_URL = 'https://my-smart-gate.vercel.app';
const EVENT_MAX_AGE_S = 15;
const PRESENCE_KEY = 'device';

// RF settings printed with each simulated burst (same defaults as rf_config.example.h).
const RF = { code: 1234567, bits: 24, protocol: 1, pulseUs: 350, repeat: 12, mhz: 433.92 };

const ts = () => new Date().toISOString().slice(11, 23);
const log = (tag, msg) => console.log(`${ts()} [${tag}] ${msg}`);

const { values } = parseArgs({
  options: {
    pair: { type: 'string' },
    url: { type: 'string' },
    reset: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).join('\n'));
  process.exit(0);
}

if (values.reset) {
  rmSync(NVS_FILE, { force: true });
  log('nvs', 'cleared (like holding BOOT for 5 s)');
  process.exit(0);
}

if (values.pair !== undefined) await pair(values.pair, values.url ?? DEFAULT_API_BASE_URL);
else await run();

// ---------------------------------------------------------------------------------------------
// Setup mode: POST the 6-digit code to /api/device/pair, store the answer in "NVS"
// ---------------------------------------------------------------------------------------------

async function pair(rawCode, apiBaseUrl) {
  const code = rawCode.replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(code)) fail('The pairing code has 6 digits, like 123-456.');
  const base = apiBaseUrl.replace(/\/+$/, '');

  log('setup', `pairing with ${base} ...`);
  let res;
  try {
    res = await fetch(`${base}/api/device/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairing_code: code }),
    });
  } catch (e) {
    fail(`Could not reach ${base}: ${e.message}`);
  }
  if (res.status === 404) fail('The pairing code is wrong or expired. Generate a new one in the app.');
  if (res.status === 429) fail('Too many wrong codes. Wait 10 minutes and try again.');
  if (!res.ok) fail(`Server error (HTTP ${res.status}).`);

  const body = await res.json();
  const nvs = {
    api_base_url: base,
    gate_id: body.gate_id,
    device_secret: body.device_secret,
    supabase_url: body.supabase_url,
    supabase_anon_key: body.supabase_anon_key,
  };
  if (!nvs.gate_id || !nvs.device_secret || !nvs.supabase_url || !nvs.supabase_anon_key) fail('Incomplete server response.');

  writeFileSync(NVS_FILE, JSON.stringify(nvs, null, 2) + '\n', { mode: 0o600 });
  log('setup', `paired with gate ${nvs.gate_id}. Saved to .sim-nvs.json`);
  log('setup', 'start the device with: node scripts/esp32-sim.mjs');
}

// ---------------------------------------------------------------------------------------------
// Normal mode
// ---------------------------------------------------------------------------------------------

async function run() {
  if (!existsSync(NVS_FILE)) fail('Not paired. Run: node scripts/esp32-sim.mjs --pair <6-digit-code>');
  const nvs = JSON.parse(readFileSync(NVS_FILE, 'utf8'));
  const { createClient } = await loadSupabase();

  const supabase = createClient(nvs.supabase_url, nvs.supabase_anon_key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  log('boot', `MySmartGate simulator - gate ${nvs.gate_id}`);

  // 1. Boot check-in (gates.last_seen_at), once.
  const checkin = await supabase.rpc('device_boot_checkin', { p_gate_id: nvs.gate_id, p_device_secret: nvs.device_secret });
  if (checkin.error) {
    log('checkin', `rejected: ${checkin.error.message}`);
    if (checkin.error.code === '28000') fail('This device is no longer paired. Run --reset, then --pair with a new code.');
  } else {
    log('checkin', 'ok');
  }

  // 2. Presence: the dashboard shows "Online" while this process runs.
  const presence = supabase.channel(`gate-presence:${nvs.gate_id}`, { config: { presence: { key: PRESENCE_KEY } } });
  presence.subscribe(async (status) => {
    if (status === 'SUBSCRIBED') {
      await presence.track({ status: 'online', fw: 'sim', rf: true });
      log('rt', 'presence tracked: online');
    } else if (status !== 'CLOSED') {
      log('rt', `presence channel: ${status}`);
    }
  });

  // 3. open_request broadcasts -> freshness check -> claim -> "RF".
  const seen = new Set();
  let busy = Promise.resolve();
  const device = supabase.channel(`gate-device:${nvs.gate_id}`, { config: { broadcast: { self: false, ack: false } } });
  device
    .on('broadcast', { event: 'open_request' }, ({ payload }) => {
      busy = busy.then(() => handleOpenRequest(supabase, nvs, payload, seen)).catch((e) => log('open', `error: ${e.message}`));
    })
    .subscribe((status) => log('rt', `device channel: ${status}`));

  const stop = async () => {
    log('boot', 'shutting down');
    await supabase.removeAllChannels();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

async function handleOpenRequest(supabase, nvs, payload, seen) {
  const { event_id: eventId, gate_id: gateId, created_at: createdAt } = payload ?? {};
  if (!eventId || gateId !== nvs.gate_id || seen.has(eventId)) return;
  seen.add(eventId);
  if (seen.size > 64) seen.delete(seen.values().next().value);

  log('open', `request ${eventId} (created ${createdAt})`);
  const age = (Date.now() - new Date(createdAt).getTime()) / 1000;
  if (Number.isFinite(age) && age > EVENT_MAX_AGE_S) {
    log('open', `stale by ${age.toFixed(0)}s - ignoring`);
    return;
  }

  const { data, error } = await supabase.rpc('device_claim_event', {
    p_gate_id: nvs.gate_id,
    p_device_secret: nvs.device_secret,
    p_event_id: eventId,
  });
  if (error) {
    log('open', `claim failed: ${error.message}`);
    return;
  }
  log('open', `claim -> ${data}`);
  if (data === 'executed') {
    log(
      'rf',
      `>>> OPEN burst: CC1101 ${RF.mhz} MHz ASK/OOK, RCSwitch protocol ${RF.protocol}, ` +
        `code ${RF.code} (${RF.bits} bits), pulse ${RF.pulseUs} us x${RF.repeat}`,
    );
  }
}

// ---------------------------------------------------------------------------------------------

async function loadSupabase() {
  const require = createRequire(join(ROOT, 'web', 'package.json'));
  let entry;
  try {
    entry = require.resolve('@supabase/supabase-js');
  } catch {
    fail('Missing @supabase/supabase-js. Run `npm install` in web/ first.');
  }
  // Prefer the ESM build next to the CJS entry, fall back to the CJS one.
  const mjs = entry.replace(/main\/index\.js$/, 'module/index.js').replace(/index\.cjs$/, 'index.mjs');
  return import(pathToFileURL(existsSync(mjs) ? mjs : entry).href);
}

function fail(msg) {
  console.error(`${ts()} [error] ${msg}`);
  process.exit(1);
}
