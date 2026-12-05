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

Most gate remotes are single physical fobs that can't be shared, revoked, or audited. MySmartGate puts a small ESP32 + CC1101 radio next to the gate's existing receiver and replays the remote's "open" signal on command from the cloud.

From the phone, a user taps **OPEN GATE**. The request goes through the backend, which checks the user's permissions and blocks repeat taps within 5 seconds. The device at the gate gets the request in real time over a WebSocket, sends the RF signal, and confirms back. The button shows **Opened!** within a fraction of a second.

### Highlights

- **Real-time, event-driven control.** No polling. Commands and confirmations flow over Supabase Realtime (Phoenix WebSockets), and the UI reflects the device's actual acknowledgement rather than an optimistic guess.
- **Live online/offline status at no database cost.** Device liveness uses in-memory Realtime **Presence** instead of heartbeat rows, so it adds no writes or storage to Postgres.
- **Secure by design.** The device can only *claim* a fresh, pending event through a `SECURITY DEFINER` RPC that verifies its secret. A forged message cannot open the gate. Service-role keys and device secrets never reach the browser.
- **Multi-user access control.** Owner / admin / member roles, add members by phone number, and shareable 48-hour **magic invite links** (one-tap WhatsApp share) that redeem automatically after sign-up.
- **Installable mobile PWA.** Dark, high-contrast, one-handed UI with large touch targets, designed to be used from a car. It handles right-to-left (Hebrew) user content.
- **Audit log.** The last 10 openings per gate (who, when, outcome), updated live when another member opens the gate.

---

## Engineering highlights

What this project demonstrates, end to end, from the database to the radio:

| Area | In this project |
|---|---|
| **System design & architecture** | Event-driven architecture across three tiers (mobile PWA, serverless backend, embedded device), with documented trade-offs ([design decisions](#key-design-decisions)) |
| **Distributed systems** | At-most-once command execution: server-side debounce, atomic claim in Postgres, stale-command rejection on a single clock (the database's), reconnect and re-join handling |
| **Real-time systems** | WebSockets (Phoenix protocol, implemented by hand on the ESP32), pub/sub Broadcast, Presence, Change Data Capture to the UI |
| **Security engineering** | Least privilege (the device holds only the public key + its own gate's secret), `SECURITY DEFINER` RPC, Row-Level Security, RBAC (owner / admin / member), input validation, one-time secret display, no secrets in git |
| **Full-stack web** | Next.js 16 App Router, React 19 Server Components & Server Actions, Partial Prerendering, TypeScript, Tailwind CSS, installable PWA |
| **Backend & data** | PostgreSQL schema design, PL/pgSQL triggers & functions, Supabase Auth with email confirmation |
| **Embedded systems** | C++ on ESP32: non-blocking event loop, Wi-Fi reconnect with exponential backoff, NTP, TLS, sub-GHz RF (CC1101, OOK) |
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
        RF[CC1101<br/>433 MHz]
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
| 5 | ESP32 → CC1101 | The device sends the RF burst **only after** a successful claim. |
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
<summary><b>Server-side authorization, independent of RLS</b></summary>

Server Actions are public HTTP endpoints, so every action re-checks the caller's role (`owner` / `admin` / `member`) in code before any privileged read or write. RLS remains the guard for everything the browser touches directly (Realtime subscriptions).
</details>

---

## Features

| Area | Details |
|---|---|
| **Authentication** | Email + password via Supabase Auth, an email-confirmation callback, and the session refreshed in Next.js `proxy.ts`. |
| **Identity** | Phone numbers normalized to **E.164** (`050-1234567` → `+972501234567`) and unique per account. |
| **Dashboard** | Gate selector for users with several gates, live Online/Offline badge, a large animated OPEN button with haptic feedback, and the audit log. |
| **Gate onboarding** | Create a gate and get the `GATE_ID` + `DEVICE_SECRET` **shown once**, with a ready-to-paste `secrets.h` snippet. |
| **Member management** | Add by phone, change roles, remove members. The owner can never be removed or downgraded. |
| **Invites** | 48-hour links with a chosen role, copy / WhatsApp share, automatic redemption after login or sign-up. Redeeming never lowers an existing member's role. |
| **Firmware** | Non-blocking loop, Wi-Fi reconnect with exponential backoff, Phoenix heartbeats with dead-connection detection, automatic channel re-join, NTP time sync, optional TLS certificate pinning. |

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16 (App Router, Cache Components, Partial Prerendering), React 19, TypeScript, Tailwind CSS 4, Lucide icons |
| Backend | Next.js Server Actions, Supabase (Postgres, Auth, Realtime), Row-Level Security, PL/pgSQL triggers & RPC |
| Realtime | Supabase Realtime: Broadcast (device commands), Presence (device status), Postgres Changes (UI feedback) |
| Firmware | ESP32 (Arduino framework, PlatformIO), CC1101 sub-GHz transceiver, `WebSockets`, `ArduinoJson`, `SmartRC-CC1101-Driver-Lib`, `rc-switch` |

---

## Data model

```mermaid
erDiagram
    profiles ||--o{ gate_members : "has"
    gates    ||--o{ gate_members : "has"
    gates    ||--o{ gate_invites : "has"
    gates    ||--o{ gate_events  : "logs"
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
        text device_secret
    }
    gate_members {
        uuid gate_id PK
        uuid user_id PK
        enum role "owner, admin, member"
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
        uuid triggered_by FK
        enum status "pending, executed, expired"
    }
```

The full schema is in [`web/supabase/schema.sql`](web/supabase/schema.sql), and the device functions are in [`web/supabase/migrations/001_device_rpc.sql`](web/supabase/migrations/001_device_rpc.sql).

---

## Repository structure

```
MySmartGate/
├── web/                         Next.js PWA + backend
│   ├── app/
│   │   ├── actions/             Server Actions (auth.ts, gates.ts)
│   │   ├── (auth)/              /login, /register
│   │   ├── gates/               /gates/new, /gates/[id]/settings
│   │   ├── invite/[token]/      Magic invite redemption
│   │   ├── auth/callback/       Email-confirmation handler
│   │   └── _components/         OPEN button, presence badge, UI kit
│   ├── lib/                     Supabase clients, data access, utilities
│   ├── proxy.ts                 Session refresh + route protection
│   └── supabase/                Schema and migrations
├── firmware/                    ESP32 + CC1101
│   ├── src/main.cpp             Wi-Fi, Realtime client, RPC claim, RF
│   └── include/                 config.h (wiring), secrets.example.h
├── .github/workflows/ci.yml     CI: web (type-check, lint, test, build) + firmware build
├── MySmartGate.code-workspace   VS Code multi-root workspace (web + firmware)
└── CLAUDE.md                    Project memory for the AI coding agent
```

---

## Getting started

### Prerequisites

- Node.js 20+
- A [Supabase](https://supabase.com) project
- For the hardware: an ESP32 dev board, a CC1101 433 MHz module and [PlatformIO](https://platformio.org)

### 1. Database

In the Supabase SQL Editor, run:
1. [`web/supabase/schema.sql`](web/supabase/schema.sql), then add your RLS policies.
2. [`web/supabase/migrations/001_device_rpc.sql`](web/supabase/migrations/001_device_rpc.sql) for the device trigger and RPC.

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

1. Sign in to the web app, open **New gate** and copy the one-time `GATE_ID` and `DEVICE_SECRET`.
2. Create your secrets file:
   ```bash
   cp firmware/include/secrets.example.h firmware/include/secrets.h
   ```
   Fill in Wi-Fi, the Supabase host, the anon key, the gate credentials and your remote's RF code. `secrets.h` is git-ignored.
3. Wire the CC1101 as documented in [`firmware/include/config.h`](firmware/include/config.h) (3.3 V only).
4. Build and flash:
   ```bash
   cd firmware
   pio run -t upload && pio device monitor
   ```

> **Note:** the firmware replays a **fixed-code** remote. Rolling-code (e.g. KeeLoq) receivers cannot be controlled by signal replay.

---

## Testing & CI

- **Unit tests** (`web/lib/utils.test.mts`) cover phone normalization to E.164, input validators (UUIDs, invite tokens), role checks and time formatting. They run on Node's built-in test runner with no extra dependencies.
- **GitHub Actions** ([`ci.yml`](.github/workflows/ci.yml)) runs on every push and pull request:
  - **web:** type-check → lint → unit tests → production build
  - **firmware:** a full PlatformIO build for the ESP32, using the credentials template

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
- `device_secret` is generated server-side, shown once at creation, and never selected again by the app.
- The device holds only the public anon key plus its own gate's secret, so it cannot read any table.
- Every Server Action validates input (UUIDs, tokens, E.164 phones) and the caller's role before acting.
- Commands are debounced on the server (5 s), rejected if stale (15 s, by the database clock), and claimed atomically, so a command executes **at most once**.

---

## Roadmap

- [ ] Web Push notifications when a gate is opened
- [ ] OTA firmware updates
- [ ] Scheduled / time-limited access for guests
- [ ] Optional dry-contact relay output for wired gate controllers

---

<div align="center">

Built by **Omer Cohen**

</div>
