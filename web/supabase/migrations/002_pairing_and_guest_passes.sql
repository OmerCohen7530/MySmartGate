-- MySmartGate — 6-digit device pairing, device activity, time-window guest passes.
-- Run once in the Supabase SQL editor, after 001_device_rpc.sql. Idempotent: safe to run again.
--
-- 1. Pairing. The app never shows a device secret any more. An owner/admin generates a 6-digit code
--    (10 min, single use); the ESP32 sends it to POST /api/device/pair, which calls device_pair() with
--    the service-role key. device_pair() swaps the code for a fresh secret, of which the DB keeps only
--    the SHA-256 hash (gates.device_secret_hash). Existing plaintext secrets are migrated to hashes, so
--    already-flashed devices keep working.
-- 2. Activity. gates.last_seen_at is set on boot (device_boot_checkin) and on every successful claim.
--    No periodic heartbeat rows: live online/offline stays on Realtime Presence.
-- 3. Guest passes. A labelled link that can open one gate until it expires or is revoked, without an
--    account. Only the token's SHA-256 hash is stored. Guest openings are gate_events rows with
--    triggered_by NULL, guest_pass_id and actor_label (the pass label, shown in the audit log).

BEGIN;

-- ---------------------------------------------------------------------------------------------
-- 1. gates: hashed device secret, pairing code, last seen
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.gates
  ADD COLUMN IF NOT EXISTS device_secret_hash text,
  ADD COLUMN IF NOT EXISTS pairing_code_hash  text,
  ADD COLUMN IF NOT EXISTS pairing_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_seen_at       timestamptz;

-- Plaintext secrets -> hashes. The plaintext column stays (nullable, no default) but is emptied.
ALTER TABLE public.gates ALTER COLUMN device_secret DROP DEFAULT;
ALTER TABLE public.gates ALTER COLUMN device_secret DROP NOT NULL;
UPDATE public.gates
SET device_secret_hash = encode(sha256(convert_to(device_secret, 'UTF8')), 'hex'),
    device_secret      = NULL
WHERE device_secret IS NOT NULL;

-- Two gates can never hold the same live code.
CREATE UNIQUE INDEX IF NOT EXISTS gates_pairing_code_hash_key
  ON public.gates (pairing_code_hash)
  WHERE pairing_code_hash IS NOT NULL;

-- Shared check for the device RPCs: does this secret belong to this gate?
CREATE OR REPLACE FUNCTION public.device_secret_ok(p_gate_id uuid, p_device_secret text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.gates
    WHERE id = p_gate_id
      AND device_secret_hash IS NOT NULL
      AND p_device_secret IS NOT NULL
      AND device_secret_hash = encode(sha256(convert_to(p_device_secret, 'UTF8')), 'hex')
  );
$$;
REVOKE ALL ON FUNCTION public.device_secret_ok(uuid, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Device RPCs (called by the ESP32 with the anon key)
-- ---------------------------------------------------------------------------------------------

-- Claim an event (pending -> executed, or -> expired when stale). Same contract as in 001, now
-- checking the hashed secret and stamping gates.last_seen_at on success.
CREATE OR REPLACE FUNCTION public.device_claim_event(
  p_gate_id       uuid,
  p_device_secret text,
  p_event_id      uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status  public.event_status;
  v_created timestamptz;
BEGIN
  IF NOT public.device_secret_ok(p_gate_id, p_device_secret) THEN
    RAISE EXCEPTION 'invalid device credentials' USING ERRCODE = '28000';
  END IF;

  SELECT status, created_at INTO v_status, v_created
  FROM public.gate_events
  WHERE id = p_event_id AND gate_id = p_gate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_status <> 'pending' THEN
    RETURN 'already_' || v_status::text;
  END IF;

  IF v_created < now() - interval '15 seconds' THEN
    UPDATE public.gate_events SET status = 'expired' WHERE id = p_event_id;
    RETURN 'expired';
  END IF;

  UPDATE public.gate_events
  SET status = 'executed', executed_at = now()
  WHERE id = p_event_id;

  UPDATE public.gates SET last_seen_at = now() WHERE id = p_gate_id;
  RETURN 'executed';
END;
$$;
REVOKE ALL ON FUNCTION public.device_claim_event(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_claim_event(uuid, text, uuid) TO anon, authenticated;

-- Called once per boot. Zero periodic traffic.
CREATE OR REPLACE FUNCTION public.device_boot_checkin(p_gate_id uuid, p_device_secret text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.device_secret_ok(p_gate_id, p_device_secret) THEN
    RAISE EXCEPTION 'invalid device credentials' USING ERRCODE = '28000';
  END IF;
  UPDATE public.gates SET last_seen_at = now() WHERE id = p_gate_id;
  RETURN 'ok';
END;
$$;
REVOKE ALL ON FUNCTION public.device_boot_checkin(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_boot_checkin(uuid, text) TO anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Pairing (called only by POST /api/device/pair with the service-role key)
-- ---------------------------------------------------------------------------------------------

-- Every pairing attempt, for brute-force throttling of the 6-digit space.
CREATE TABLE IF NOT EXISTS public.device_pair_attempts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client     text        NOT NULL,
  success    boolean     NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS device_pair_attempts_created_idx ON public.device_pair_attempts (created_at);
ALTER TABLE public.device_pair_attempts ENABLE ROW LEVEL SECURITY;  -- no policies: service role only

-- Swap a valid code for a new secret hash, atomically and once.
-- Returns {"status":"paired","gate_id":...} | {"status":"invalid"} | {"status":"rate_limited"}.
CREATE OR REPLACE FUNCTION public.device_pair(p_code_hash text, p_secret_hash text, p_client text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_gate_id uuid;
BEGIN
  DELETE FROM public.device_pair_attempts WHERE created_at < now() - interval '1 day';

  -- 10 wrong codes per client, or 300 overall, per 10 minutes.
  IF (SELECT count(*) FROM public.device_pair_attempts
      WHERE NOT success AND client = p_client AND created_at > now() - interval '10 minutes') >= 10
     OR (SELECT count(*) FROM public.device_pair_attempts
      WHERE NOT success AND created_at > now() - interval '10 minutes') >= 300 THEN
    RETURN jsonb_build_object('status', 'rate_limited');
  END IF;

  UPDATE public.gates
  SET device_secret_hash = p_secret_hash,
      device_secret      = NULL,
      pairing_code_hash  = NULL,
      pairing_expires_at = NULL,
      last_seen_at       = now()
  WHERE pairing_code_hash = p_code_hash
    AND pairing_expires_at > now()
  RETURNING id INTO v_gate_id;

  INSERT INTO public.device_pair_attempts (client, success) VALUES (left(p_client, 64), v_gate_id IS NOT NULL);

  IF v_gate_id IS NULL THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;
  RETURN jsonb_build_object('status', 'paired', 'gate_id', v_gate_id);
END;
$$;
REVOKE ALL ON FUNCTION public.device_pair(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.device_pair(text, text, text) TO service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. Guest passes
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.guest_passes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id    uuid NOT NULL REFERENCES public.gates(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  label      text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guest_passes_gate_idx ON public.guest_passes (gate_id, expires_at);
-- No policies: the browser never reads passes. Server actions use the service role after a role check.
ALTER TABLE public.guest_passes ENABLE ROW LEVEL SECURITY;

-- gate_events: a guest opening has no user, but always a label.
ALTER TABLE public.gate_events ALTER COLUMN triggered_by DROP NOT NULL;
ALTER TABLE public.gate_events
  ADD COLUMN IF NOT EXISTS guest_pass_id uuid REFERENCES public.guest_passes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS actor_label   text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gate_events_actor_check') THEN
    ALTER TABLE public.gate_events
      ADD CONSTRAINT gate_events_actor_check CHECK (triggered_by IS NOT NULL OR actor_label IS NOT NULL);
  END IF;
END;
$$;

COMMIT;
