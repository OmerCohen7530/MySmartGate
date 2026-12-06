-- MySmartGate — learn the gate remote over the air (FS1000A TX + MX-RM-5V RX on the ESP32).
-- Run once in the Supabase SQL editor, after 002_pairing_and_guest_passes.sql. Idempotent.
--
-- Flow (same pattern as open requests: broadcast notice + authenticated device claim):
--   1. An owner/admin starts a scan: the server inserts an rf_learn_sessions row (status 'pending').
--   2. A trigger broadcasts `learn_rf_start` {session_id, gate_id, timeout_ms} on gate-device:<gate_id>.
--   3. The device claims the session (device_claim_rf_learn: secret + fresh + pending -> 'listening')
--      before it listens, so a forged broadcast cannot put it into learning mode.
--   4. It reports the outcome with device_finish_rf_learn ('captured' / 'timeout') and broadcasts
--      `learn_rf_result`. The full RF code stays on the device (NVS): the database and the public
--      broadcast only get bits, protocol and a short hint (last 4 digits).
--   5. gates.rf_learned_at / rf_bits / rf_protocol tell the app whether the device has a remote.
--      Boot check-ins keep it in sync (e.g. after a factory reset).

BEGIN;

ALTER TABLE public.gates
  ADD COLUMN IF NOT EXISTS rf_learned_at timestamptz,
  ADD COLUMN IF NOT EXISTS rf_bits       integer,
  ADD COLUMN IF NOT EXISTS rf_protocol   integer;

CREATE TABLE IF NOT EXISTS public.rf_learn_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id      uuid NOT NULL REFERENCES public.gates(id) ON DELETE CASCADE,
  created_by   uuid NOT NULL REFERENCES auth.users(id),
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'listening', 'captured', 'timeout', 'expired')),
  rf_bits      integer,
  rf_protocol  integer,
  rf_code_hint text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at   timestamptz,
  finished_at  timestamptz
);
CREATE INDEX IF NOT EXISTS rf_learn_sessions_gate_idx ON public.rf_learn_sessions (gate_id, created_at DESC);
ALTER TABLE public.rf_learn_sessions ENABLE ROW LEVEL SECURITY;  -- no policies: server actions only

-- 1. Broadcast new sessions to the device ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.broadcast_rf_learn_start()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM realtime.send(
    jsonb_build_object('session_id', NEW.id, 'gate_id', NEW.gate_id, 'timeout_ms', 30000),
    'learn_rf_start',
    'gate-device:' || NEW.gate_id::text,
    false
  );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.broadcast_rf_learn_start() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_rf_learn_session_created ON public.rf_learn_sessions;
CREATE TRIGGER on_rf_learn_session_created
  AFTER INSERT ON public.rf_learn_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.broadcast_rf_learn_start();

-- 2. Device claims a session before listening ------------------------------------------------
-- Returns 'listening' | 'not_found' | 'already_<status>' | 'expired'.
CREATE OR REPLACE FUNCTION public.device_claim_rf_learn(p_gate_id uuid, p_device_secret text, p_session_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status  text;
  v_created timestamptz;
BEGIN
  IF NOT public.device_secret_ok(p_gate_id, p_device_secret) THEN
    RAISE EXCEPTION 'invalid device credentials' USING ERRCODE = '28000';
  END IF;

  SELECT status, created_at INTO v_status, v_created
  FROM public.rf_learn_sessions
  WHERE id = p_session_id AND gate_id = p_gate_id
  FOR UPDATE;

  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_status <> 'pending' THEN RETURN 'already_' || v_status; END IF;
  IF v_created < now() - interval '15 seconds' THEN
    UPDATE public.rf_learn_sessions SET status = 'expired', finished_at = now() WHERE id = p_session_id;
    RETURN 'expired';
  END IF;

  UPDATE public.rf_learn_sessions SET status = 'listening', claimed_at = now() WHERE id = p_session_id;
  UPDATE public.gates SET last_seen_at = now() WHERE id = p_gate_id;
  RETURN 'listening';
END;
$$;
REVOKE ALL ON FUNCTION public.device_claim_rf_learn(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_claim_rf_learn(uuid, text, uuid) TO anon, authenticated;

-- 3. Device reports the outcome -------------------------------------------------------------
-- p_status: 'captured' (with bits/protocol/hint) or 'timeout'. Returns 'ok' or 'not_listening'.
CREATE OR REPLACE FUNCTION public.device_finish_rf_learn(
  p_gate_id       uuid,
  p_device_secret text,
  p_session_id    uuid,
  p_status        text,
  p_rf_bits       integer DEFAULT NULL,
  p_rf_protocol   integer DEFAULT NULL,
  p_rf_code_hint  text    DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.device_secret_ok(p_gate_id, p_device_secret) THEN
    RAISE EXCEPTION 'invalid device credentials' USING ERRCODE = '28000';
  END IF;
  IF p_status NOT IN ('captured', 'timeout') THEN
    RAISE EXCEPTION 'invalid status %', p_status USING ERRCODE = '22023';
  END IF;

  UPDATE public.rf_learn_sessions
  SET status       = p_status,
      rf_bits      = CASE WHEN p_status = 'captured' THEN p_rf_bits END,
      rf_protocol  = CASE WHEN p_status = 'captured' THEN p_rf_protocol END,
      rf_code_hint = CASE WHEN p_status = 'captured' THEN left(p_rf_code_hint, 8) END,
      finished_at  = now()
  WHERE id = p_session_id AND gate_id = p_gate_id AND status = 'listening';
  IF NOT FOUND THEN RETURN 'not_listening'; END IF;

  IF p_status = 'captured' THEN
    UPDATE public.gates
    SET rf_learned_at = now(), rf_bits = p_rf_bits, rf_protocol = p_rf_protocol, last_seen_at = now()
    WHERE id = p_gate_id;
  END IF;
  RETURN 'ok';
END;
$$;
REVOKE ALL ON FUNCTION public.device_finish_rf_learn(uuid, text, uuid, text, integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_finish_rf_learn(uuid, text, uuid, text, integer, integer, text) TO anon, authenticated;

-- 4. Boot check-in also reports whether the device holds a remote code ----------------------
DROP FUNCTION IF EXISTS public.device_boot_checkin(uuid, text);
CREATE OR REPLACE FUNCTION public.device_boot_checkin(
  p_gate_id       uuid,
  p_device_secret text,
  p_has_rf        boolean DEFAULT NULL,
  p_rf_bits       integer DEFAULT NULL,
  p_rf_protocol   integer DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.device_secret_ok(p_gate_id, p_device_secret) THEN
    RAISE EXCEPTION 'invalid device credentials' USING ERRCODE = '28000';
  END IF;
  UPDATE public.gates
  SET last_seen_at  = now(),
      rf_learned_at = CASE
                        WHEN p_has_rf IS NULL THEN rf_learned_at
                        WHEN p_has_rf THEN coalesce(rf_learned_at, now())
                        ELSE NULL
                      END,
      rf_bits       = CASE WHEN p_has_rf IS NULL THEN rf_bits WHEN p_has_rf THEN p_rf_bits END,
      rf_protocol   = CASE WHEN p_has_rf IS NULL THEN rf_protocol WHEN p_has_rf THEN p_rf_protocol END
  WHERE id = p_gate_id;
  RETURN 'ok';
END;
$$;
REVOKE ALL ON FUNCTION public.device_boot_checkin(uuid, text, boolean, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_boot_checkin(uuid, text, boolean, integer, integer) TO anon, authenticated;

COMMIT;
