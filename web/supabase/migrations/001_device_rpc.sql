-- MySmartGate — device-side access (run once in the Supabase SQL editor).
--
-- The ESP32 only holds the public anon key + its gate's device_secret. It must not get read access
-- to gate_events through RLS (anon can call the REST API too). Instead:
--   1. A trigger broadcasts a minimal "open_request" notice on topic gate-device:<gate_id>.
--   2. The device claims the event through device_claim_event(), which checks the device secret,
--      the event status and its freshness on DB time, and marks it executed/expired atomically.
--      The device pulses RF only when the claim returns 'executed', so a forged broadcast does nothing.
-- Idempotent: safe to run again.

-- 1. Broadcast every new pending event to the gate's device topic -----------------------------
CREATE OR REPLACE FUNCTION public.broadcast_gate_open_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM realtime.send(
    jsonb_build_object(
      'event_id',   NEW.id,
      'gate_id',    NEW.gate_id,
      'created_at', NEW.created_at
    ),
    'open_request',                       -- broadcast event name
    'gate-device:' || NEW.gate_id::text,  -- topic
    false                                 -- public channel: the device joins with the anon key
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_gate_event_pending ON public.gate_events;
CREATE TRIGGER on_gate_event_pending
  AFTER INSERT ON public.gate_events
  FOR EACH ROW
  WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION public.broadcast_gate_open_request();

-- 2. Device claims an event (pending -> executed, or -> expired when stale) ------------------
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
  IF NOT EXISTS (
    SELECT 1 FROM public.gates
    WHERE id = p_gate_id AND device_secret = p_device_secret
  ) THEN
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
  RETURN 'executed';
END;
$$;

REVOKE ALL ON FUNCTION public.device_claim_event(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_claim_event(uuid, text, uuid) TO anon, authenticated;

-- The trigger function is not meant to be called directly.
REVOKE ALL ON FUNCTION public.broadcast_gate_open_request() FROM PUBLIC, anon, authenticated;
