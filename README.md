<div align="center">

<img src="web/public/icons/icon-192.png" alt="MySmartGate" width="96" height="96" />

# MySmartGate

**A cloud-connected gate controller: open your gate from your phone, share access with family in one tap, and see who opened it and when.**

End-to-end IoT system: a mobile-first PWA, a serverless Postgres backend with realtime messaging, and ESP32 firmware that drives a 433 MHz RF transmitter.

[![CI](https://github.com/OmerCohen7530/MySmartGate/actions/workflows/ci.yml/badge.svg)](https://github.com/OmerCohen7530/MySmartGate/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js_16-000000?logo=nextdotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS_4-06B6D4?logo=tailwindcss&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-3FCF8E?logo=supabase&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![ESP32](https://img.shields.io/badge/ESP32-E7352C?logo=espressif&logoColor=white)
![C++](https://img.shields.io/badge/C++-00599C?logo=cplusplus&logoColor=white)
![PlatformIO](https://img.shields.io/badge/PlatformIO-F5822A?logo=platformio&logoColor=white)

</div>

---

## Overview

Most gate remotes are single physical fobs that can't be shared, revoked, or audited. MySmartGate puts a small ESP32 with a 433 MHz transmitter and receiver next to the gate. It **learns** the existing remote's "open" signal once, then replays it on command from the cloud.

From the phone, a user taps **OPEN GATE**. The request goes through the backend, which checks the user's permissions and blocks repeat taps within 5 seconds. The device at the gate gets the request in real time over a WebSocket, sends the RF signal, and confirms back. The button shows **Opened!** within a fraction of a second.

### Highlights

- **Real-time, event-driven control.** No polling. Commands and confirmations flow over Supabase Realtime (Phoenix WebSockets), and the UI reflects the device's actual acknowledgement rather than an optimistic guess.
- **Live online/offline status at no database cost.** Device liveness uses in-memory Realtime **Presence** instead of heartbeat rows, so it adds no writes or storage to Postgres.
- **Secure by design.** The device can only *claim* a fresh, pending event through a `SECURITY DEFINER` RPC that verifies its secret. A forged message cannot open the gate. Service-role keys and device secrets never reach the browser.
- **Zero-secret device pairing.** No credentials are compiled into the firmware. The ESP32 opens a `MySmartGate-Setup` Wi-Fi with a captive portal; the owner enters home Wi-Fi and a **6-digit, 10-minute, single-use code** from the app, and the device receives its credentials and keeps them in NVS.
- **Multi-user access control.** Owner / admin / member roles with strict permissions (members open; admins manage; only the owner deletes), add members by phone number, and shareable 48-hour **magic invite links** (one-tap WhatsApp share) that redeem automatically after sign-up.
- **Personal gate nicknames.** Every member can give a gate a private name ("Mom's house") without changing it for anyone else.
- **Learn the remote from the app.** Tap *Start remote scan*, press the physical remote next to the controller, and watch an animated radar screen turn into a green checkmark with a *Test Open* button. No codes to sniff or type.
- **Time-window guest passes.** A labelled link ("Courier", "Technician") that opens the gate for 1 h – 7 days or until a custom time, **without an account**, revocable at any moment and shown in the audit log.
- **Installable mobile PWA.** Dark, high-contrast, one-handed UI with large touch targets, designed to be used from a car. It handles right-to-left (Hebrew) user content.
- **Audit log.** The last 10 openings per gate (who or which guest pass, when, outcome), updated live, plus a zero-overhead "last active" stamp written only on boot and on executed opens.
- **Hardware simulator.** `scripts/esp32-sim.mjs` pairs and behaves exactly like the device, for end-to-end testing without hardware.

---

## Engineering highlights

What this project demonstrates, end to end, from the database to the radio:

| Area | In this project |
|---|---|
| **System design & architecture** | Event-driven architecture across three tiers (mobile PWA, serverless backend, embedded device), with documented trade-offs ([design decisions](#key-design-decisions)) |
| **Distributed systems** | At-most-once command execution: server-side debounce, atomic claim in Postgres, stale-command rejection on a single clock (the database's), reconnect and re-join handling |
| **Real-time systems** | WebSockets (Phoenix protocol, implemented by hand on the ESP32), pub/sub Broadcast, Presence, Change Data Capture to the UI |
| **Security engineering** | Least privilege (the device holds only the public key + its own gate's secret), hashed device secrets and guest tokens (SHA-256, never stored in plaintext), single-use pairing codes with brute-force throttling, `SECURITY DEFINER` RPC, Row-Level Security, RBAC, no secrets in git |
| **Full-stack web** | Next.js 16 App Router, React 19 Server Components & Server Actions, Partial Prerendering, TypeScript, Tailwind CSS, installable PWA |
| **Backend & data** | PostgreSQL schema design, PL/pgSQL triggers & functions, Supabase Auth with email confirmation |
| **Embedded systems** | C++ on ESP32: captive-portal provisioning (SoftAP + DNS hijack), NVS credential storage, factory reset, non-blocking event loop, Wi-Fi reconnect with exponential backoff, NTP, TLS, 433 MHz OOK RF (FS1000A TX, MX-RM-5V RX, interrupt-driven code learning) |
| **Quality & DevOps** | Unit tests (Node test runner), GitHub Actions CI building both the web app and the firmware on every push |
| **AI-assisted engineering** | Built with an AI coding agent working against written specs and project memory ([details](#ai-assisted-development)) |

---

## Architecture

```mermaid
flowchart LR
    subgraph Phone["📱 PWA (Next.js)"]
        UI[OPEN GATE button<br/>Presence badge<br/>Audit log]
    end

    subgraph Cloud["☁️ Supabase"]
        SA[Next.js Server Actions<br/>auth · debounce · roles]
        DB[(Postgres<br/>gate_events)]
        TRG[[Trigger:<br/>broadcast open_request]]
        RPC[[RPC:<br/>device_claim_event]]
        RT{{Realtime<br/>Broadcast · Presence · CDC}}
    end

    subgraph Gate["🔌 At the gate"]
        ESP[ESP32 firmware]
        RF[FS1000A / MX-RM-5V<br/>433 MHz]
        RX[Existing gate receiver]
    end

    UI -- "1 · tap" --> SA
    SA -- "2 · INSERT pending" --> DB
    DB --> TRG -- "3 · open_request" --> RT
    RT -- "WSS" --> ESP
    ESP -- "4 · claim (secret, freshness)" --> RPC
    RPC -- "status = executed" --> DB
    ESP -- "5 · RF pulse" --> RF -.-> RX
    DB -- "6 · UPDATE (CDC)" --> RT -- "Opened!" --> UI
    ESP -. "Presence: device online" .-> RT
    RT -. "Online / Offline badge" .-> UI
```

### The open-gate flow

| Step | Where | What happens |
|---|---|---|
| 1 | PWA → Server Action | `triggerOpenGateAction` authenticates the user and checks gate membership. |
| 2 | Postgres | **5-second debounce**: rejects the request if any event exists for the gate in the last 5 s. Otherwise it inserts a `pending` event. |
| 3 | DB trigger → Realtime | A `SECURITY DEFINER` trigger broadcasts a minimal `open_request` to the topic `gate-device:<gateId>`. |
| 4 | ESP32 → RPC | The device calls `device_claim_event`, which checks the device secret, that the event is still pending, and that it is less than 15 s old by the **database clock**. It then marks the event `executed` in one atomic step. |
| 5 | ESP32 → FS1000A | The device sends the learned RF code **only after** a successful claim. |
| 6 | Realtime → PWA | The client, subscribed to `postgres_changes` on that event's id, flips to **Opened!**. If no confirmation arrives within 10 s, it shows *"Device did not confirm in time — check gate power/Wi-Fi"*. |

### Key design decisions

<details>
<summary><b>Why the device claims events through an RPC instead of reading the table</b></summary>

The ESP32 only holds the project's public anon key. Supabase applies Row-Level Security to `postgres_changes`, so letting the device read `gate_events` would mean granting `anon` read access to the whole table, including over the public REST API.

Instead, a database trigger pushes a tiny notice (event id + timestamp) to a per-gate broadcast topic, and the device claims the event through a `SECURITY DEFINER` function that checks its `device_secret`.

Two consequences:
- **A spoofed broadcast is harmless.** The claim fails, so no RF is sent.
- **Stale commands are rejected on the database clock.** A queued command can't open the gate minutes later after the device reconnects.
</details>

<details>
<summary><b>Why Presence instead of heartbeats</b></summary>

Writing a heartbeat row every N seconds per device costs database writes, storage and cleanup jobs, and still lags by up to N seconds.

Realtime Presence is held in memory on the WebSocket server:
- The device "tracks" itself under the key `device` on `gate-presence:<gateId>`.
- When its socket drops, every dashboard subscribed to that channel gets a `leave` event almost immediately.
</details>

<details>
<summary><b>Pairing with a 6-digit code instead of copying secrets</b></summary>

The device secret is created at pairing time, sent once to the device over HTTPS, and stored in the database only as a SHA-256 hash. Nobody ever copies or sees it.

- The owner generates a code in the app. Only its hash is stored, with a 10-minute expiry.
- `POST /api/device/pair` swaps the code for a fresh secret in one atomic `UPDATE … WHERE pairing_code_hash = … AND pairing_expires_at > now()`, so a code works exactly once.
- Wrong codes are throttled per client and globally inside the database function, so the 10⁶ code space cannot be brute-forced within a code's lifetime.
- Pairing a replacement device overwrites the hash, so the old device is cut off immediately.
</details>

<details>
<summary><b>Learning the remote without putting the code in the cloud</b></summary>

A fixed RF code is a credential: anyone who has it can open the gate by replaying it. So the code is captured, stored and replayed **only on the device** (NVS).

- The app starts a scan by inserting an `rf_learn_sessions` row. A trigger broadcasts `learn_rf_start`, and the device must **claim** the session through an RPC (device secret + fresh + pending) before it listens. A forged broadcast cannot put it into learning mode.
- The receiver takes the first code it decodes twice in a row (≥ 12 bits), so a stray frame from another 433 MHz device is ignored.
- The database and the public broadcast get only bits, protocol and a hint (`…4567`). The UI reads the result from the database, not from the broadcast.
</details>

<details>
<summary><b>Guest passes without accounts</b></summary>

A guest link carries a 256-bit random token. The database stores only its SHA-256 hash. Every open request re-validates the pass on the server (not revoked, not expired) and goes through the same debounce and device claim as a member's.

Guests are anonymous, so they cannot subscribe to `gate_events` under RLS. The guest button polls a server action scoped to its own event instead.
</details>

<details>
<summary><b>Server-side authorization, independent of RLS</b></summary>

Server Actions are public HTTP endpoints, so every action re-checks the caller's role (`owner` / `admin` / `member`) in code before any privileged read or write. RLS remains the guard for everything the browser touches directly (Realtime subscriptions).
</details>

---

## Features

| Area | Details |
|---|---|
| **Authentication** | Email + password via Supabase Auth, an email-confirmation callback, and the session refreshed in Next.js `proxy.ts`. |
| **Identity** | Phone numbers normalized to **E.164** (`050-1234567` → `+972501234567`) and unique per account. |
| **Dashboard** | Gate selector for users with several gates, live Online/Offline badge, a large animated OPEN button with haptic feedback, and the audit log. A state machine driven strictly by Realtime Presence: *not set up* (setup card for managers, "ask the owner" for members) → *offline* (muted "tap to try anyway" button, remote learning disabled) → *online without a remote* (learn banner) → *ready* (just the green OPEN button). |
| **Gate lifecycle** | Per-user nickname for everyone; managers rename the gate globally, re-learn the remote and **unpair** the controller (keeps members and history); the owner can **delete** the gate from a Danger Zone by typing its exact name (cascades to members, invites, passes and activity). |
| **Gate onboarding** | Create a gate with just a name, then pair (or replace) the ESP32 from the settings with a 6-digit code and a live countdown. No secrets to copy. |
| **Guest passes** | Label + duration (1 h, 4 h, 24 h, 7 days or a custom date-time), copy / WhatsApp share, list of active passes with **Revoke**, and a public `/guest/<token>` page with the OPEN button. |
| **Device activity** | "Last active 5m ago" / "Not paired yet" on the dashboard, from `gates.last_seen_at` (written on boot and on executed opens only). |
| **Member management** | Add by phone, change roles, remove members (owner / admin only). The owner can never be removed or downgraded. |
| **Invites** | 48-hour links with a chosen role, copy / WhatsApp share, automatic redemption after login or sign-up. Redeeming never lowers an existing member's role. |
| **Firmware** | Captive-portal setup with Wi-Fi scan, credentials in NVS, hold BOOT 5 s to factory-reset, non-blocking loop, Wi-Fi reconnect with exponential backoff, Phoenix heartbeats with dead-connection detection, automatic channel re-join, NTP time sync, optional TLS certificate pinning. |

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16 (App Router, Cache Components, Partial Prerendering), React 19, TypeScript, Tailwind CSS 4, Lucide icons |
| Backend | Next.js Server Actions, Supabase (Postgres, Auth, Realtime), Row-Level Security, PL/pgSQL triggers & RPC |
| Realtime | Supabase Realtime: Broadcast (device commands), Presence (device status), Postgres Changes (UI feedback) |
| Firmware | ESP32 (Arduino framework, PlatformIO), FS1000A + MX-RM-5V 433 MHz modules, `WebSockets`, `ArduinoJson`, `rc-switch` |

---

## Data model

```mermaid
erDiagram
    profiles ||--o{ gate_members : "has"
    gates    ||--o{ gate_members : "has"
    gates    ||--o{ gate_invites : "has"
    gates    ||--o{ gate_events  : "logs"
    gates    ||--o{ guest_passes : "has"
    guest_passes |o--o{ gate_events : "opens"
    profiles ||--o{ gate_events  : "triggers"

    profiles {
        uuid id PK
        text email
        text full_name
        text phone "E.164, unique"
    }
    gates {
        uuid id PK
        text name
        uuid owner_id FK
        text device_secret_hash "SHA-256"
        text pairing_code_hash "10 min, single use"
        timestamptz last_seen_at
        timestamptz rf_learned_at
        bool is_simulated
    }
    gate_members {
        uuid gate_id PK
        uuid user_id PK
        enum role "owner, admin, member"
        text custom_name "per-user nickname"
    }
    gate_invites {
        uuid id PK
        text token
        enum role
        timestamptz expires_at "48h"
    }
    gate_events {
        uuid id PK
        uuid gate_id FK
        uuid triggered_by FK "null for guests"
        uuid guest_pass_id FK
        text actor_label
        enum status "pending, executed, expired"
    }
    guest_passes {
        uuid id PK
        uuid gate_id FK
        text label
        text token_hash "SHA-256"
        timestamptz expires_at
        timestamptz revoked_at
    }
```

The full schema is in [`web/supabase/schema.sql`](web/supabase/schema.sql), and every change since is a numbered migration in [`web/supabase/migrations/`](web/supabase/migrations/). Every foreign key to `gates` is `ON DELETE CASCADE`.

---

## Repository structure

```
MySmartGate/
├── web/                         Next.js PWA + backend
│   ├── app/
│   │   ├── actions/             Server Actions (auth.ts, gates.ts, guest.ts)
│   │   ├── api/device/pair/     Pairing endpoint called by the ESP32
│   │   ├── (auth)/              /login, /register
│   │   ├── gates/               /gates/new, /gates/[id]/settings
│   │   ├── invite/[token]/      Magic invite redemption
│   │   ├── guest/[token]/       Public guest-pass page
│   │   ├── auth/callback/       Email-confirmation handler
│   │   └── _components/         OPEN button, presence badge, UI kit
│   ├── lib/                     Supabase clients, data access, utilities
│   ├── proxy.ts                 Session refresh + route protection
│   └── supabase/                Schema and migrations
├── firmware/                    ESP32 + FS1000A / MX-RM-5V
│   ├── src/main.cpp             Wi-Fi, Realtime client, boot check-in, RPC claim, RF
│   ├── src/setup_portal.cpp     SoftAP + captive portal + pairing
│   ├── src/device_store.cpp     Credentials in NVS
│   ├── src/rf.cpp               433 MHz TX + remote learning (RCSwitch)
│   └── include/config.h         Wiring and timing
├── scripts/esp32-sim.mjs        Hardware simulator (pairs + opens like the real device)
├── .github/workflows/ci.yml     CI: web (type-check, lint, test, build) + firmware build
├── MySmartGate.code-workspace   VS Code multi-root workspace (web + firmware)
└── CLAUDE.md                    Project memory for the AI coding agent
```

---

## Getting started

### Prerequisites

- Node.js 20+
- A [Supabase](https://supabase.com) project
- For the hardware: an ESP32 dev board (30-pin), an FS1000A 433 MHz transmitter, an MX-RM-5V receiver, two resistors (1 kΩ + 2 kΩ) and [PlatformIO](https://platformio.org)

### 1. Database

1. In the Supabase SQL Editor, run [`web/supabase/schema.sql`](web/supabase/schema.sql).
2. Apply the migrations in order with the Supabase CLI (from `web/`, linked to your project):
   ```bash
   supabase db push --remote
   ```
   | Migration | Adds |
   |---|---|
   | `001_device_rpc.sql` | Device broadcast trigger and the `device_claim_event` RPC |
   | `002_pairing_and_guest_passes.sql` | Hashed secrets, 6-digit pairing, device activity, guest passes |
   | `003_rf_learning.sql` | Over-the-air remote learning sessions and RPCs |
   | `004_developer_mode_and_sim_gates.sql` | Simulated gates and the Developer Mode PIN throttle |
   | `005_fix_rls_recursion.sql` | Membership RLS through `SECURITY DEFINER` helpers |
   | `006_gate_lifecycle_and_permissions.sql` | Per-user nicknames, `device_confirm_rf_learned`, strict browser privileges |

Then:
- Enable Realtime on `gate_events`.
- Under **Auth → URL Configuration**, add `<your-site>/auth/callback` to the redirect URLs.

### 2. Web app

```bash
cd web
npm install
```

Create `web/.env.local`:

```env
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key>
SUPABASE_SERVICE_ROLE_KEY=<service role key>   # server-only, never exposed to the client
```

```bash
npm run dev      # http://localhost:3000
npm test         # unit tests (Node's built-in test runner)
npm run lint     # ESLint
npm run build    # production build (type-check + prerender)
```

### 3. Firmware

1. Wire the radio modules (see [`CLAUDE.md`](CLAUDE.md#firmware-firmware) for the full table):
   - FS1000A: VCC → VIN, GND → GND, DATA → **GPIO 26 (D26)**, a 17.3 cm wire antenna.
   - MX-RM-5V: VCC → VIN, GND → GND, DATA → **GPIO 27 through a 1 kΩ / 2 kΩ divider** (the receiver outputs 5 V).
2. Build and flash:
   ```bash
   cd firmware
   pio run -t upload && pio device monitor
   ```
3. In the app: **Gate settings → Pair ESP32 device → Generate 6-digit pairing code**.
4. On your phone, join the `MySmartGate-Setup` Wi-Fi. In the page that opens, enter your Wi-Fi, the code and the server URL. You can also learn the remote right there, or skip it. The device pairs, saves everything in NVS and reboots online.
5. If you skipped the remote: **Gate settings → Remote control → Start remote scan**, then press the remote's open button near the controller within 30 seconds.

Hold **BOOT** for 5 seconds at any time to wipe the device and start setup again.

### 4. No hardware? Use the simulator

```bash
node scripts/esp32-sim.mjs --fresh   # brand-new virtual ESP32: asks for the 6-digit code from the app,
                                     # then goes online (check-in, presence, remote learning, opens)
```

Add `--url http://localhost:3000` to pair against a local dev server. If the gate is unpaired or deleted, the simulator logs `Unpaired or gate deleted — exiting` on its next server call and exits cleanly. In the app, unlock **Developer Mode** on the *New gate* screen (PIN from `DEV_MODE_PIN`) to create gates marked `SIM` for the simulator.

> **Note:** the firmware replays a **fixed-code** remote. Rolling-code (e.g. KeeLoq) receivers cannot be controlled by signal replay.

---

## Testing & CI

- **Unit tests** (`web/lib/utils.test.mts`) cover phone normalization to E.164, input validators (UUIDs, invite and guest tokens, pairing codes), role checks and time formatting. They run on Node's built-in test runner with no extra dependencies.
- **GitHub Actions** ([`ci.yml`](.github/workflows/ci.yml)) runs on every push and pull request:
  - **web:** type-check → lint → unit tests → production build
  - **firmware:** a full PlatformIO build for the ESP32

---

## AI-assisted development

This project was built using an **agentic, AI-assisted workflow** with Claude Code. I acted as the architect and reviewer; the coding agent wrote most of the implementation against my specs.

- **Spec-driven:** I wrote the requirements as explicit architectural constraints: open-only gate model, 5-second server debounce, Presence instead of heartbeat rows, secret handling, roles.
- **Project memory:** [`CLAUDE.md`](CLAUDE.md) records the architecture, schema, channel names and conventions, so every agent session starts with the same context and follows the same rules.
- **Human in the loop:** I reviewed the design decisions, including the move from `postgres_changes` to a broadcast plus `SECURITY DEFINER` claim RPC for the device, after a security review of RLS with the anon key.
- **Verification over trust:** generated code is gated by type-checking, linting, unit tests and CI builds of both the web app and the firmware.

---

## Security

- `SUPABASE_SERVICE_ROLE_KEY` is used only in server code (`import 'server-only'`) and is never sent to the browser.
- Device secrets are created at pairing and delivered only to the device. The database keeps a SHA-256 hash, and no one ever sees the plaintext.
- Pairing codes are 6 digits, single-use, valid for 10 minutes, stored as hashes, and throttled against brute force.
- Guest tokens are 256-bit random values stored as hashes. Passes can be revoked instantly, and guest pages send `no-referrer` and `noindex`.
- The device holds only the public anon key plus its own gate's secret, so it cannot read any table.
- Every Server Action validates input (UUIDs, tokens, E.164 phones) and the caller's role before acting.
- The browser can write almost nothing directly: column privileges allow only a member's own `custom_name` and, for owners/admins, the gate name. Opening, membership, roles, invites and device state change only through Server Actions, and invite tokens are readable only by the gate's managers.
- Commands are debounced on the server (5 s), rejected if stale (15 s, by the database clock), and claimed atomically, so a command executes **at most once**.

---

## Roadmap

- [ ] Web Push notifications when a gate is opened
- [ ] OTA firmware updates
- [ ] Recurring guest schedules (e.g. weekdays 8:00–10:00)
- [ ] Verified TLS (certificate bundle) on the device by default
- [ ] Optional dry-contact relay output for wired gate controllers

---

<div align="center">

Built by **Omer Cohen**

</div>
