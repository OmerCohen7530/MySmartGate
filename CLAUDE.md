# MySmartGate — project memory

Cloud IoT gate controller. A phone (PWA) asks the cloud to open a gate; an ESP32 with a 433 MHz FS1000A transmitter (+ MX-RM-5V receiver for learning the remote) at the gate
receives the request over Supabase Realtime and sends one 433 MHz RF "open" pulse.

```
web/        Next.js 16 App Router + TypeScript + Tailwind v4 + Supabase (auth, Postgres, Realtime)
firmware/   ESP32 + FS1000A TX + MX-RM-5V RX, RCSwitch (PlatformIO, Arduino framework)
```

## Build / run

```bash
cd web && npm run dev        # local dev
cd web && npm run build      # must pass before every commit (type-check + lint + prerender)
cd firmware && pio run -t upload && pio device monitor
node scripts/esp32-sim.mjs --pair <code> && node scripts/esp32-sim.mjs   # simulated device
```

Next.js 16.5 with `cacheComponents: true` and `partialPrefetching: true` (see `web/next.config.ts`).
Read `web/node_modules/next/dist/docs/` before using a Next API — it differs from older versions:
- `middleware.ts` is now `proxy.ts` (`web/proxy.ts` refreshes the Supabase session cookie).
- Any read of `cookies()`, `params` or `searchParams` must sit inside a `<Suspense>` boundary
  (build error otherwise). Pattern used everywhere: the page is a static shell, and an async child
  component inside `<Suspense>` does the request-time work.

## Database migrations & production deploys (project skills)

- `.claude/skills/supabase-migrate` — any change under `web/supabase/migrations/` or to tables, columns,
  RLS, triggers or RPCs: new numbered idempotent file → `supabase db push --remote` from `web/` (CLI 3.x:
  `--remote` targets the live project, `--yes` for hosted changes) → verify on the live DB.
- `.claude/skills/deploy-prod` — shipping web changes: checks (typegen + tsc, lint, test, build) →
  pending migrations first → `git push origin main` (Vercel Git integration, Root Directory `web`,
  deploys production on every push) → `vercel inspect --wait` until Ready → smoke test the live URL.
- Order is always **database first, then code**: a push to `main` is a production deploy.
- CLIs: `supabase` (Homebrew) linked to `bjzypgpsuqpvcftvhgfp` (`web/supabase/.temp/`), `vercel` (npm -g)
  linked to `my-smart-gate` (`web/.vercel/`). Both git-ignored. Expired login → the user runs
  `supabase login` / `vercel login` in their own terminal.

## Product rules (do not break)

1. **Open-only.** The gate only gets a momentary OPEN pulse; it closes on its own timer. No close/stop,
   no open/closed state.
2. **Event-driven trigger.** `triggerOpenGateAction` inserts a `gate_events` row with `status='pending'`.
   **5 s server-side debounce**: if the gate has any event in the last 5 s, the action refuses.
3. **Execution feedback.** The client subscribes to `postgres_changes` on `gate_events` filtered by
   `id=eq.<eventId>`; UI goes Ready → Sending… → Opened! (on `status='executed'`) → Ready after 3 s,
   with a 10 s timeout warning.
4. **Presence, not heartbeats.** Device online/offline is Supabase Realtime **Presence** on channel
   `gate-presence:<gateId>`. The device tracks itself with presence key `device`. Never write
   heartbeat rows to Postgres.
5. **Secrets.** `SUPABASE_SERVICE_ROLE_KEY`, device secrets, pairing codes and guest tokens never reach
   logs, and are stored only as SHA-256 hashes (`gates.device_secret_hash`, `gates.pairing_code_hash`,
   `guest_passes.token_hash`). The plaintext device secret exists only in the `/api/device/pair` response
   and the device's NVS. A pairing code is shown once to the owner/admin who generated it; a guest link
   once to its creator.
6. **Zero-secret pairing.** `/gates/new` asks only for a name. Settings → "Pair ESP32 device" generates a
   6-digit code (10 min, single use). The ESP32 portal POSTs it to `/api/device/pair`, which calls the
   `device_pair` RPC (service role only, atomic swap, brute-force throttled via `device_pair_attempts`).
   Pairing again replaces the hash, so the previous device stops working.
7. **Activity without heartbeats.** `gates.last_seen_at` is written only by `device_boot_checkin` (once per
   boot) and by a successful `device_claim_event`. Live online/offline stays on Presence.
8. **Guest passes.** `guest_passes` (label, token hash, expires_at, revoked_at), managed by owner/admin.
   `/guest/<token>` is public (not guarded by `proxy.ts`). Guest openings insert `gate_events` with
   `triggered_by` NULL, `guest_pass_id` and `actor_label`, through the same 5 s debounce
   (`insertOpenEvent` in `lib/gates.ts`). Guests can't use `postgres_changes` (RLS), so the guest button
   polls `guestEventStatusAction`.

## Roles, gate lifecycle and the dashboard

- `member`: open, see activity, set **its own** nickname. `admin`/`owner`: + rename the gate (global name), pair /
  unpair the controller, learn the remote, members, invites, guest passes. `owner` only: delete the gate (Settings →
  Danger Zone, type the exact global name; every FK to `gates` is ON DELETE CASCADE). Enforced in server actions
  (`app/actions/gates.ts`) and route guards (setup page redirects members).
- Display name everywhere = `coalesce(gate_members.custom_name, gates.name)` (`listUserGates`, `getGateNames`).
- Unpair (`unpairControllerAction`) clears the secret, pairing code, `last_seen_at` and `rf_*`; members and history stay.
  A running device notices on its next RPC (28000); the simulator then exits with `Unpaired or gate deleted — exiting`.
- Dashboard (`app/_components/gate-controls.tsx`), online/offline strictly from Presence (`GatePresenceProvider`, one
  subscription shared by the badge and the controls): never connected (`last_seen_at` null) → setup card / "ask the
  owner"; offline → muted OPEN ("tap to try anyway") + disabled learn; online without remote → learn banner; online
  with remote → just the OPEN button.

## Developer Mode & simulated gates

- `/gates/new` has a **Developer Mode** switch. Turning it on asks for a PIN checked only in
  `unlockDevModeAction` (`app/actions/dev.ts`) against the server env `DEV_MODE_PIN` (in `web/.env.local`
  and the Vercel project env; never in code or client bundles). 5 wrong PINs per user → 15 min lock
  (`dev_mode_unlock_attempts`). Success sets the httpOnly cookie `msg_dev_mode` =
  `<userId>.<expiresMs>.<HMAC-SHA256>` (7 days, key = service-role key, `lib/dev-cookie.ts`).
- Unlocked → "Create Simulated Gate" (`gates.is_simulated = true`, `SIM` badge). Simulated gates use the
  exact same pairing / learning / opening flow, driven by `node scripts/esp32-sim.mjs --fresh`.
- After creating any gate the app goes to `/gates/[id]/setup`: Pair controller → Learn remote → Done.
  The stepper polls `getGateSetupStatusAction` every 2 s and advances by itself.

## Realtime channels

| Topic                    | Who joins             | What                                                          |
|--------------------------|-----------------------|---------------------------------------------------------------|
| `gate-presence:<gateId>` | device + dashboards   | Presence. Device tracks key `device` with `{status:"online"}`. Dashboards only listen. |
| `gate-device:<gateId>`   | device (+ settings UI while learning) | Broadcast `open_request` `{event_id, gate_id, created_at}` (DB trigger on pending `gate_events`); `learn_rf_start` `{session_id, gate_id, timeout_ms}` (DB trigger on `rf_learn_sessions` insert); `learn_rf_result` `{session_id, gate_id, status, rf_code_hint, rf_bits, rf_protocol}` sent by the device. The UI treats `learn_rf_result` only as a nudge and reads the result from the DB. |
| postgres_changes `gate_events` | dashboards (authenticated) | `id=eq.<eventId>` for the button; `gate_id=eq.<gateId>` to refresh the audit log. |

Why the device does not use `postgres_changes`: it connects with the public anon key, and Realtime
applies RLS to `postgres_changes`. Letting `anon` read `gate_events` would leak every gate's events
through the REST API too. Instead a `SECURITY DEFINER` trigger broadcasts a minimal notice, and the
device **claims** the event through the `device_claim_event` RPC (checks `device_secret`, `pending`
and freshness < 15 s on DB time, sets `executed`/`expired` atomically) **before** pulsing RF. A forged
broadcast cannot open the gate because the claim fails. See `web/supabase/migrations/001_device_rpc.sql`.

## Database (Supabase, eu-central-1) — `web/supabase/schema.sql`

- `profiles(id → auth.users, email, full_name, phone E.164 unique, created_at)`
- `gates(id, name, owner_id, device_secret (legacy, NULL), device_secret_hash, pairing_code_hash, pairing_expires_at, last_seen_at, created_at)`
- `gate_members(gate_id, user_id, role gate_role 'owner'|'admin'|'member', custom_name (per-user nickname, 1–60), added_at)` PK (gate_id, user_id)
- `gate_invites(id, gate_id, token, role, created_by, expires_at default now()+48h, created_at)`
- `gate_events(id, gate_id, triggered_by (NULL for guests), guest_pass_id, actor_label, status event_status 'pending'|'executed'|'expired', created_at, executed_at)`
- `guest_passes(id, gate_id, created_by, label, token_hash unique, expires_at, revoked_at, created_at)` — RLS on, no policies
- `device_pair_attempts(id, client, success, created_at)` — RLS on, no policies (pairing throttle)
- RLS membership checks go through `public.is_gate_member(gate_id)` / `public.is_gate_manager(gate_id)`
  (SECURITY DEFINER, migration 005). Never write a policy on `gate_members` that selects from
  `gate_members` directly: it recurses (42P17) and silently breaks every browser read and
  postgres_changes feed that depends on it.
- Live on the remote DB (not in `schema.sql`): the remaining RLS policies, trigger `on_gate_created` (adds the
  creator as `owner` in `gate_members`), `supabase_realtime` publication on `gate_events`.
- Migrations (applied with the Supabase CLI, tracked in `supabase_migrations`; see the skills above):
  `001_device_rpc.sql` (claim RPC +
  broadcast trigger), `002_pairing_and_guest_passes.sql` (hashed secrets, pairing, `device_boot_checkin`,
  `last_seen_at`, guest passes), `003_rf_learning.sql` (`rf_learn_sessions`, learn RPCs, `gates.rf_*`,
  `device_boot_checkin(..., p_has_rf, p_rf_bits, p_rf_protocol)`), `004_developer_mode_and_sim_gates.sql`
  (`gates.is_simulated`, `dev_mode_unlock_attempts`), `005_fix_rls_recursion.sql` (membership RLS via
  SECURITY DEFINER helpers), `006_gate_lifecycle_and_permissions.sql` (`gate_members.custom_name`,
  `device_confirm_rf_learned`, browser may only UPDATE its own `custom_name` and (managers) `gates.name`; no browser
  inserts on `gate_events`/`gate_members`; invite tokens readable only by managers). Run a migration **before** deploying
  web code that depends on it.

## Data access conventions (`web/`)

- `lib/supabase/server.ts` — SSR client with the user's cookies. Used for auth (`getUser`, sign-in/up/out)
  and for creating a gate (so `on_gate_created` sees `auth.uid()`).
- `lib/supabase/admin.ts` — service role, server-only (`import 'server-only'`). Used after the code has
  **explicitly** checked the caller's membership/role (`lib/gates.ts`). We do not rely on the exact
  remote RLS policies for server-side reads/writes; RLS still guards everything the browser does.
- `lib/supabase/client.ts` — browser client, only for Realtime (presence + `gate_events` changes).
  Needs an RLS SELECT policy on `gate_events` for members (assumed live).
- `lib/crypto.ts` (server-only): `sha256Hex` (matches Postgres `encode(sha256(convert_to(x,'UTF8')),'hex')`),
  code/secret/token generators.
- Server actions: `app/actions/auth.ts`, `app/actions/gates.ts`, `app/actions/guest.ts` (token-authenticated,
  no session). Route handler: `app/api/device/pair/route.ts` (excluded from the proxy matcher). They return `{ ok, error }` objects
  with user-facing messages or `redirect()`.
- Roles: only `owner`/`admin` manage members and invites. `owner` can never be removed or changed.
  Invites are reusable until they expire (48 h) and never downgrade an existing member.
- Phones: always store E.164 via `normalizePhone()` in `lib/utils.ts` (`050-1234567` → `+972501234567`).

## Firmware (`firmware/`)

- No credentials compiled in. NVS namespace `mysmartgate` (`src/device_store.cpp`): `wifi_ssid`, `wifi_pass`,
  `api_base_url` (default `https://my-smart-gate.vercel.app`), `gate_id`, `device_secret`, `supabase_url`,
  `supabase_key` (the anon key; NVS keys max 15 chars).
  Learned remote: `rf_code`, `rf_bits`, `rf_proto`, `rf_pulse` (`DeviceConfig::hasRf()`; `rfCode == 0` = none).
  Nothing secret is compiled in; pins/timing in `include/config.h`.
- Radio (`src/rf.cpp`, RCSwitch for both directions): TX on GPIO 26 (D26), RX on GPIO 27 (D27) (interrupt, enabled only
  while learning). Wiring on the 30-pin ESP32 "32D" dev board:

  | Module | Pin | ESP32 |
  |---|---|---|
  | FS1000A (TX) | VCC | VIN (5 V, more range) |
  | | GND | GND |
  | | DATA | GPIO 26 (D26, top pin row, so it stays reachable on a breadboard) |
  | | ANT | 17.3 cm wire (¼ λ at 433.92 MHz) |
  | MX-RM-5V (RX) | VCC | VIN (5 V) |
  | | GND | GND |
  | | DATA (either of the two middle pins) | GPIO 27 **through a divider**: DATA–1 kΩ–GPIO 27–2 kΩ–GND |
  | Board | BOOT button | GPIO 0 (hold 5 s = factory reset) |

  The MX-RM-5V outputs 5 V logic; ESP32 GPIOs are 3.3 V only, so never wire its DATA straight to GPIO 27.
- Remote learning, two ways: (a) setup portal "Learn remote" (optional, saved to NVS with the form);
  (b) from the app after pairing: `learn_rf_start` → `device_claim_rf_learn` RPC (must say `listening`) →
  RX up to 30 s → first code decoded twice in a row with ≥ 12 bits → `DeviceStore::saveRf` →
  `device_finish_rf_learn` (`captured`/`timeout`) → broadcast `learn_rf_result`. The full code never leaves
  the device: DB and broadcasts get only bits, protocol and a hint (`…4567`).
- A paired device without a learned remote still goes online, but does not claim open requests (the app
  shows a "Teach the controller your remote" banner from `gates.rf_learned_at`, which boot check-ins
  keep in sync via `p_has_rf`).
- Setup mode (`src/setup_portal.cpp`): no credentials in NVS, or no Wi-Fi within 20 s of boot → open AP
  `MySmartGate-Setup`, DNS `*` → 192.168.4.1, form (Wi-Fi with scan list, 6-digit code, server URL) →
  join Wi-Fi → `POST <server>/api/device/pair` → save NVS → reboot. A paired device can change only its
  Wi-Fi (empty code). Idle portal on a provisioned device reboots after 5 min to retry Wi-Fi.
- Holding BOOT 5 s at any time clears NVS and reboots into setup mode.
- Serial bench console (115200, both modes): `rftest` (edges on GPIO 27 with pull-down + TX→RX loopback of a
  fixed test code), `rftx <code> [bits] [proto] [us]` (send a code, e.g. to "press" a remote during learning),
  `rfsniff [s]`, `status`. Opening the port from macOS resets the board (DTR/RTS), so open it before a test.
- The portal lists scanned networks as tap-to-select buttons (iOS' captive sheet ignores `<datalist>`) and
  pre-fills the code from `http://192.168.4.1/?code=123456` (the app's "Open setup page" link).
- Normal mode: non-blocking loop, Wi-Fi backoff, `device_boot_checkin` once per boot, Realtime WSS (Phoenix
  vsn 1.0.0) with 25 s heartbeat, joins both topics above, re-joins on reconnect.
- Open flow: broadcast `open_request` → local freshness check (if NTP synced) → `device_claim_event` RPC
  → on `"executed"` send the learned fixed code on the FS1000A (RCSwitch, 12 repeats). The blue on-board LED (D2,
  GPIO 2) then stays lit for 2 s, so you can see the controller transmitted.
- Rolling-code remotes cannot be replayed; this design assumes a fixed-code receiver.
- `scripts/esp32-sim.mjs` mirrors the device protocol. `--fresh` (or no `.sim-nvs.json`) → setup mode:
  prompts in the terminal for the 6-digit code → `/api/device/pair` → `.sim-nvs.json` (git-ignored) →
  online (check-in, presence, both channels). Answers `learn_rf_start` after 3 s with code 5592405
  (24-bit, protocol 1, 350 µs) and logs `[rf-tx]` on every claimed open. Keep it in step with the firmware.
