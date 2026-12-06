CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.gates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  owner_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_secret TEXT,                 -- legacy plaintext, emptied by migration 002
  device_secret_hash TEXT,            -- SHA-256 hex of the secret the paired device holds
  pairing_code_hash TEXT,             -- SHA-256 hex of the live 6-digit pairing code (unique when set)
  pairing_expires_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,           -- device boot check-in / last executed open
  rf_learned_at TIMESTAMPTZ,          -- device holds a learned remote (the code itself stays on the device)
  rf_bits INTEGER,
  rf_protocol INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TYPE public.gate_role AS ENUM ('owner', 'admin', 'member');

CREATE TABLE public.gate_members (
  gate_id UUID NOT NULL REFERENCES public.gates(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role public.gate_role NOT NULL DEFAULT 'member',
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (gate_id, user_id)
);

CREATE TABLE public.gate_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id UUID NOT NULL REFERENCES public.gates(id) ON DELETE CASCADE,
  token TEXT UNIQUE NOT NULL DEFAULT encode(gen_random_bytes(16), 'hex'),
  role public.gate_role NOT NULL DEFAULT 'member',
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '48 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TYPE public.event_status AS ENUM ('pending', 'executed', 'expired');

CREATE TABLE public.guest_passes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id UUID NOT NULL REFERENCES public.gates(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,    -- SHA-256 hex of the URL token
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.gate_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id UUID NOT NULL REFERENCES public.gates(id) ON DELETE CASCADE,
  triggered_by UUID REFERENCES public.profiles(id) ON DELETE CASCADE,  -- NULL for guest openings
  guest_pass_id UUID REFERENCES public.guest_passes(id) ON DELETE SET NULL,
  actor_label TEXT,                   -- guest pass label shown in the audit log
  status public.event_status NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  executed_at TIMESTAMPTZ
);

CREATE TABLE public.rf_learn_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id UUID NOT NULL REFERENCES public.gates(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES auth.users(id),
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | listening | captured | timeout | expired
  rf_bits INTEGER,
  rf_protocol INTEGER,
  rf_code_hint TEXT,                  -- e.g. "…4567", never the full code
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

-- Device RPCs, the broadcast triggers, pairing (device_pair + device_pair_attempts) and the
-- constraints/indexes above live in migrations/001_device_rpc.sql, 002_pairing_and_guest_passes.sql and 003_rf_learning.sql.
