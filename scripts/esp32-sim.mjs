#!/usr/bin/env node
// MySmartGate — ESP32 hardware simulator. Speaks the same protocol as firmware/src/main.cpp, so the
// web app (dashboard and guest passes) gets real "Opened!" confirmations without any hardware.
//
//   node scripts/esp32-sim.mjs --fresh [--url http://localhost:3000]   brand-new ESP32: wipe NVS, setup mode
//   node scripts/esp32-sim.mjs                                           run (setup mode first if not paired)
//   node scripts/esp32-sim.mjs --pair 123-456                            pair non-interactively, then exit
//   node scripts/esp32-sim.mjs --reset                                   forget everything (hold BOOT 5 s)
//
// Setup mode asks in the terminal for the 6-digit pairing code shown in the app, pairs through
// POST /api/device/pair and goes straight online. It answers `learn_rf_start` (the app's "Start Remote
// Scan") by "hearing" a remote press after 3 s. Like the real device it does not claim open requests
// until a remote was learned.
//
// .sim-nvs.json plays the ESP32's NVS. It holds the device secret: it is git-ignored and chmod 600.
// Needs Node 22+ (global fetch/WebSocket) and `npm install` in web/ (for @supabase/supabase-js).

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NVS_FILE = join(ROOT, '.sim-nvs.json');
const DEFAULT_API_BASE_URL = 'https://my-smart-gate.vercel.app';
const EVENT_MAX_AGE_S = 15;
const PRESENCE_KEY = 'device';

const RF_REPEAT = 12;
const RF_LEARN_DELAY_MS = 3000; // the simulated "press" on the remote
// What the virtual remote "sends": a typical fixed-code 24-bit remote (0x555555).
const SIM_REMOTE = { code: 5592405, bits: 24, protocol: 1, pulseUs: 350 };
const hasRf = (nvs) => Number(nvs.rf_code) > 0 && Number(nvs.rf_bits) > 0;
const codeHint = (code) => {
  const s = String(code);
  return s.length > 4 ? `…${s.slice(-4)}` : s;
};
const saveNvs = (nvs) => writeFileSync(NVS_FILE, JSON.stringify(nvs, null, 2) + '\n', { mode: 0o600 });

const ts = () => new Date().toISOString().slice(11, 23);
const log = (tag, msg) => console.log(`${ts()} [${tag}] ${msg}`);

const { values } = parseArgs({
  options: {
    pair: { type: 'string' },
    url: { type: 'string' },
    reset: { type: 'boolean' },
    fresh: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 17).join('\n'));
  process.exit(0);
}

if (values.reset) {
  rmSync(NVS_FILE, { force: true });
  log('nvs', 'cleared (like holding BOOT for 5 s)');
  process.exit(0);
}

const apiBaseUrl = values.url ?? DEFAULT_API_BASE_URL;
if (values.fresh) {
  rmSync(NVS_FILE, { force: true });
  log('boot', 'factory-fresh ESP32 (NVS empty)');
}
if (values.pair !== undefined) {
  await pair(values.pair, apiBaseUrl).catch((e) => fail(e.message));
} else {
  if (!existsSync(NVS_FILE)) await setupMode(apiBaseUrl);
  await run();
}

// Interactive setup mode: what the captive portal does on the real device.
async function setupMode(base) {
  console.log('');
  log('setup', `Powered on in Setup Mode (server ${base})`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const answer = await rl.question('\n  Enter the 6-digit pairing code from your iPhone: ');
      try {
        await pair(answer, base);
        return;
      } catch (e) {
        log('setup', `${e.message} Try again.`);
      }
    }
  } finally {
    rl.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Setup mode: POST the 6-digit code to /api/device/pair, store the answer in "NVS"
// ---------------------------------------------------------------------------------------------

async function pair(rawCode, apiBaseUrl) {
  const code = rawCode.replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(code)) throw new Error('The pairing code has 6 digits, like 123-456.');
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
    throw new Error(`Could not reach ${base}: ${e.message}.`);
  }
  if (res.status === 404) throw new Error('The pairing code is wrong or expired. Generate a new one in the app.');
  if (res.status === 429) throw new Error('Too many wrong codes. Wait 10 minutes and try again.');
  if (!res.ok) throw new Error(`Server error (HTTP ${res.status}).`);

  const body = await res.json();
  const nvs = {
    ...(existsSync(NVS_FILE) ? pick(JSON.parse(readFileSync(NVS_FILE, 'utf8')), ['rf_code', 'rf_bits', 'rf_protocol', 'rf_pulse_us']) : {}),
    api_base_url: base,
    gate_id: body.gate_id,
    device_secret: body.device_secret,
    supabase_url: body.supabase_url,
    supabase_anon_key: body.supabase_anon_key,
  };
  if (!nvs.gate_id || !nvs.device_secret || !nvs.supabase_url || !nvs.supabase_anon_key) throw new Error('Incomplete server response.');

  saveNvs(nvs);
  log('setup', `paired with gate ${nvs.gate_id}. Saved to .sim-nvs.json`);
  if (values.pair !== undefined) log('setup', 'start the device with: node scripts/esp32-sim.mjs');
}

// ---------------------------------------------------------------------------------------------
// Normal mode
// ---------------------------------------------------------------------------------------------

async function run() {
  const nvs = JSON.parse(readFileSync(NVS_FILE, 'utf8'));
  const { createClient } = await loadSupabase();

  const supabase = createClient(nvs.supabase_url, nvs.supabase_anon_key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  log('boot', `MySmartGate simulator - gate ${nvs.gate_id}`);

  // 1. Boot check-in (gates.last_seen_at), once.
  const checkin = await supabase.rpc('device_boot_checkin', {
    p_gate_id: nvs.gate_id,
    p_device_secret: nvs.device_secret,
    p_has_rf: hasRf(nvs),
    ...(hasRf(nvs) ? { p_rf_bits: nvs.rf_bits, p_rf_protocol: nvs.rf_protocol } : {}),
  });
  if (checkin.error) {
    log('checkin', `rejected: ${checkin.error.message}`);
    if (isRevoked(checkin)) await exitRevoked(supabase);
  } else {
    log('checkin', `ok (${hasRf(nvs) ? `remote ${codeHint(nvs.rf_code)} learned` : 'no remote learned yet - use "Learn remote" in the app'})`);
  }

  // 2. Presence: the dashboard shows "Online" while this process runs.
  const presence = supabase.channel(`gate-presence:${nvs.gate_id}`, { config: { presence: { key: PRESENCE_KEY } } });
  presence.subscribe(async (status) => {
    if (status === 'SUBSCRIBED') {
      await presence.track({ status: 'online', fw: 'sim', rf: hasRf(nvs) });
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
    .on('broadcast', { event: 'learn_rf_start' }, ({ payload }) => {
      busy = busy.then(() => handleLearnStart(supabase, device, nvs, payload)).catch((e) => log('learn', `error: ${e.message}`));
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
  if (!hasRf(nvs)) {
    log('open', 'no remote learned yet - not claiming (learn it from the app: Gate settings)');
    return;
  }
  const age = (Date.now() - new Date(createdAt).getTime()) / 1000;
  if (Number.isFinite(age) && age > EVENT_MAX_AGE_S) {
    log('open', `stale by ${age.toFixed(0)}s - ignoring`);
    return;
  }

  const claimRes = await supabase.rpc('device_claim_event', {
    p_gate_id: nvs.gate_id,
    p_device_secret: nvs.device_secret,
    p_event_id: eventId,
  });
  const { data, error } = claimRes;
  if (error) {
    log('open', `claim failed: ${error.message}`);
    if (isRevoked(claimRes)) await exitRevoked(supabase);
    return;
  }
  log('open', `claim -> ${data}`);
  if (data === 'executed') {
    log(
      'rf-tx',
      `>>> Transmitting 433MHz code ${nvs.rf_code} (${nvs.rf_bits}-bit, proto ${nvs.rf_protocol}) ` +
        `on FS1000A GPIO 26, pulse ${nvs.rf_pulse_us} us x${RF_REPEAT}`,
    );
  }
}

// learn_rf_start -> claim -> "listen" (2 s) -> NVS -> device_finish_rf_learn -> learn_rf_result
async function handleLearnStart(supabase, channel, nvs, payload) {
  const { session_id: sessionId, gate_id: gateId } = payload ?? {};
  if (!sessionId || gateId !== nvs.gate_id) return;

  const claim = await supabase.rpc('device_claim_rf_learn', {
    p_gate_id: nvs.gate_id,
    p_device_secret: nvs.device_secret,
    p_session_id: sessionId,
  });
  log('learn', `claim ${sessionId} -> ${claim.error ? claim.error.message : claim.data}`);
  if (isRevoked(claim)) await exitRevoked(supabase);
  if (claim.error || claim.data !== 'listening') return;

  log('rf-rx', 'Listening for 433MHz remote signal... (MX-RM-5V on GPIO 27, simulated press in 3 s)');
  await new Promise((r) => setTimeout(r, RF_LEARN_DELAY_MS));

  const cap = { ...SIM_REMOTE };
  Object.assign(nvs, { rf_code: cap.code, rf_bits: cap.bits, rf_protocol: cap.protocol, rf_pulse_us: cap.pulseUs });
  saveNvs(nvs);
  log('rf-rx', `Captured code ${cap.code} (${cap.bits}-bit, proto ${cap.protocol}, pulse ${cap.pulseUs} us) - saved to .sim-nvs.json`);

  const fin = await supabase.rpc('device_finish_rf_learn', {
    p_gate_id: nvs.gate_id,
    p_device_secret: nvs.device_secret,
    p_session_id: sessionId,
    p_status: 'captured',
    p_rf_bits: cap.bits,
    p_rf_protocol: cap.protocol,
    p_rf_code_hint: codeHint(cap.code),
  });
  log('learn', `reported -> ${fin.error ? fin.error.message : fin.data}`);

  // Confirm the stored remote to the server (gates.rf_learned_at = now()) once it is safely in NVS.
  const confirm = await supabase.rpc('device_confirm_rf_learned', {
    p_gate_id: nvs.gate_id,
    p_device_secret: nvs.device_secret,
  });
  log('learn', `confirm rf_learned -> ${confirm.error ? confirm.error.message : confirm.data}`);
  if (isRevoked(confirm)) await exitRevoked(supabase);

  // The full code never leaves the device: the public broadcast carries only a hint.
  await channel.send({
    type: 'broadcast',
    event: 'learn_rf_result',
    payload: { session_id: sessionId, gate_id: nvs.gate_id, status: 'captured', rf_code_hint: codeHint(cap.code), rf_bits: cap.bits, rf_protocol: cap.protocol },
  });
}

function pick(obj, keys) {
  return Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));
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

/** The gate was unpaired or deleted: the server no longer accepts this device's secret. */
function isRevoked(res) {
  return res?.error?.code === '28000' || res?.status === 401 || res?.status === 403;
}

async function exitRevoked(supabase) {
  log('device', 'Unpaired or gate deleted — exiting');
  console.log('          Pair again with: node scripts/esp32-sim.mjs --fresh');
  await supabase.removeAllChannels().catch(() => {});
  process.exit(0);
}

function fail(msg) {
  console.error(`${ts()} [error] ${msg}`);
  process.exit(1);
}
