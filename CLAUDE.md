# MySmartGate — project memory

Cloud IoT gate controller. A phone (PWA) asks the cloud to open a gate; an ESP32 + CC1101 at the gate
receives the request over Supabase Realtime and sends one 433 MHz RF "open" pulse.

```
web/        Next.js 16 App Router + TypeScript + Tailwind v4 + Supabase (auth, Postgres, Realtime)
firmware/   ESP32 + CC1101 (PlatformIO, Arduino framework)
```

## Build / run

```bash
cd web && npm run dev        # local dev
cd web && npm run build      # must pass before every commit (type-check + lint + prerender)
cd firmware && pio run -t upload && pio device monitor
```

Next.js 16.5 with `cacheComponents: true` and `partialPrefetching: true` (see `web/next.config.ts`).
Read `web/node_modules/next/dist/docs/` before using a Next API — it differs from older versions:
- `middleware.ts` is now `proxy.ts` (`web/proxy.ts` refreshes the Supabase session cookie).
- Any read of `cookies()`, `params` or `searchParams` must sit inside a `<Suspense>` boundary
  (build error otherwise). Pattern used everywhere: the page is a static shell, and an async child
  component inside `<Suspense>` does the request-time work.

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
5. **Secrets.** `SUPABASE_SERVICE_ROLE_KEY` and `gates.device_secret` never reach client components or
   logs. The only exception: `/gates/new` shows `device_secret` once, right after creation.

## Realtime channels

| Topic                    | Who joins             | What                                                          |
|--------------------------|-----------------------|---------------------------------------------------------------|
| `gate-presence:<gateId>` | device + dashboards   | Presence. Device tracks key `device` with `{status:"online"}`. Dashboards only listen. |
| `gate-device:<gateId>`   | device                | Broadcast `open_request` `{event_id, gate_id, created_at}` sent by a DB trigger on every pending insert. |
| postgres_changes `gate_events` | dashboards (authenticated) | `id=eq.<eventId>` for the button; `gate_id=eq.<gateId>` to refresh the audit log. |

Why the device does not use `postgres_changes`: it connects with the public anon key, and Realtime
applies RLS to `postgres_changes`. Letting `anon` read `gate_events` would leak every gate's events
through the REST API too. Instead a `SECURITY DEFINER` trigger broadcasts a minimal notice, and the
device **claims** the event through the `device_claim_event` RPC (checks `device_secret`, `pending`
and freshness < 15 s on DB time, sets `executed`/`expired` atomically) **before** pulsing RF. A forged
broadcast cannot open the gate because the claim fails. See `web/supabase/migrations/001_device_rpc.sql`.

## Database (Supabase, eu-central-1) — `web/supabase/schema.sql`

- `profiles(id → auth.users, email, full_name, phone E.164 unique, created_at)`
- `gates(id, name, owner_id, device_secret, created_at)`
- `gate_members(gate_id, user_id, role gate_role 'owner'|'admin'|'member', added_at)` PK (gate_id, user_id)
- `gate_invites(id, gate_id, token, role, created_by, expires_at default now()+48h, created_at)`
- `gate_events(id, gate_id, triggered_by, status event_status 'pending'|'executed'|'expired', created_at, executed_at)`
- Live on the remote DB (not in `schema.sql`): RLS policies, trigger `on_gate_created` (adds the
  creator as `owner` in `gate_members`), `supabase_realtime` publication on `gate_events`.
- `migrations/001_device_rpc.sql` must be run once in the Supabase SQL editor (device RPC + broadcast trigger).

## Data access conventions (`web/`)

- `lib/supabase/server.ts` — SSR client with the user's cookies. Used for auth (`getUser`, sign-in/up/out)
  and for creating a gate (so `on_gate_created` sees `auth.uid()`).
- `lib/supabase/admin.ts` — service role, server-only (`import 'server-only'`). Used after the code has
  **explicitly** checked the caller's membership/role (`lib/gates.ts`). We do not rely on the exact
  remote RLS policies for server-side reads/writes; RLS still guards everything the browser does.
- `lib/supabase/client.ts` — browser client, only for Realtime (presence + `gate_events` changes).
  Needs an RLS SELECT policy on `gate_events` for members (assumed live).
- Server actions: `app/actions/auth.ts`, `app/actions/gates.ts`. They return `{ ok, error }` objects
  with user-facing messages or `redirect()`.
- Roles: only `owner`/`admin` manage members and invites. `owner` can never be removed or changed.
  Invites are reusable until they expire (48 h) and never downgrade an existing member.
- Phones: always store E.164 via `normalizePhone()` in `lib/utils.ts` (`050-1234567` → `+972501234567`).

## Firmware (`firmware/`)

- Credentials live in `firmware/include/secrets.h` (git-ignored); template is `secrets.example.h`.
- Non-blocking loop: Wi-Fi reconnect with backoff, Realtime WSS (Phoenix vsn 1.0.0) with 25 s heartbeat,
  joins both topics above, re-joins on reconnect.
- Open flow: broadcast `open_request` → local freshness check (if NTP synced) → `device_claim_event` RPC
  → on `"executed"` pulse the CC1101 with the configured fixed code (RCSwitch over GDO0).
- Rolling-code remotes cannot be replayed; this design assumes a fixed-code receiver.
