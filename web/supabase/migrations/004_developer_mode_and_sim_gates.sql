-- MySmartGate — Developer Mode + simulated gates (virtual ESP32, scripts/esp32-sim.mjs).
-- Applied with the Supabase CLI (see .claude/skills/supabase-migrate). Idempotent.
--
-- 1. gates.is_simulated flags gates created in Developer Mode for the CLI simulator. They go through the
--    exact same pairing / remote learning / opening flow as real hardware; the flag only labels them.
-- 2. dev_mode_unlock_attempts throttles PIN guesses for Developer Mode (server actions, service role).

BEGIN;

ALTER TABLE public.gates
  ADD COLUMN IF NOT EXISTS is_simulated boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.dev_mode_unlock_attempts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  success    boolean     NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dev_mode_unlock_attempts_user_idx
  ON public.dev_mode_unlock_attempts (user_id, created_at DESC);
ALTER TABLE public.dev_mode_unlock_attempts ENABLE ROW LEVEL SECURITY;  -- no policies: service role only

COMMIT;
