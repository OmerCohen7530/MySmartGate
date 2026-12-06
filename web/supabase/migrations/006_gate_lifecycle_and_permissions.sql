-- MySmartGate — gate lifecycle, per-user nicknames and strict browser permissions. Idempotent.
--
-- Roles (enforced in server actions, which use the service role after an explicit role check, and
-- backed by RLS / column privileges for anything the browser can reach directly):
--   member : open the gate, see its activity, set its own nickname (gate_members.custom_name).
--   admin  : + rename the gate, pair / unpair the controller, learn the remote, members, guest passes.
--   owner  : + delete the gate.
-- Every foreign key to gates(id) is ON DELETE CASCADE (gate_members, gate_events, gate_invites,
-- guest_passes, rf_learn_sessions), so deleting a gate removes all access, passes and history.

BEGIN;

-- 1. Columns -----------------------------------------------------------------------------------
ALTER TABLE public.gates ADD COLUMN IF NOT EXISTS rf_learned_at timestamptz;  -- added in 003; kept for safety
ALTER TABLE public.gate_members ADD COLUMN IF NOT EXISTS custom_name text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gate_members_custom_name_len') THEN
    ALTER TABLE public.gate_members
      ADD CONSTRAINT gate_members_custom_name_len CHECK (custom_name IS NULL OR char_length(custom_name) BETWEEN 1 AND 60);
  END IF;
END;
$$;

-- 2. Device confirms a learned remote ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.device_confirm_rf_learned(p_gate_id uuid, p_device_secret text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.device_secret_ok(p_gate_id, p_device_secret) THEN
    RAISE EXCEPTION 'invalid device credentials' USING ERRCODE = '28000';
  END IF;
  UPDATE public.gates SET rf_learned_at = now(), last_seen_at = now() WHERE id = p_gate_id;
  RETURN 'ok';
END;
$$;
REVOKE ALL ON FUNCTION public.device_confirm_rf_learned(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.device_confirm_rf_learned(uuid, text) TO anon, authenticated;

-- 3. gate_members: the browser may only edit its own nickname ---------------------------------
-- (Membership and roles change only through server actions.)
DROP POLICY IF EXISTS "Owners and admins can manage members" ON public.gate_members;
DROP POLICY IF EXISTS "Members can update their own nickname" ON public.gate_members;
CREATE POLICY "Members can update their own nickname" ON public.gate_members
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
REVOKE INSERT, UPDATE, DELETE ON public.gate_members FROM anon, authenticated;
GRANT UPDATE (custom_name) ON public.gate_members TO authenticated;  -- never role / gate_id / user_id

-- 4. gates: owners and admins may rename; nothing else is writable from the browser -------------
DROP POLICY IF EXISTS "Owners can update their gates" ON public.gates;
DROP POLICY IF EXISTS "Managers can rename their gates" ON public.gates;
CREATE POLICY "Managers can rename their gates" ON public.gates
  FOR UPDATE TO authenticated
  USING (public.is_gate_manager(id))
  WITH CHECK (public.is_gate_manager(id));
REVOKE UPDATE ON public.gates FROM anon, authenticated;
GRANT UPDATE (name) ON public.gates TO authenticated;
-- "Owners can delete their gates" (auth.uid() = owner_id) and the INSERT policy stay as they are.

-- 5. gate_events: opening only through the server (5 s debounce lives there) -------------------
DROP POLICY IF EXISTS "Members can trigger open event" ON public.gate_events;
REVOKE INSERT, UPDATE, DELETE ON public.gate_events FROM anon, authenticated;

-- 6. gate_invites: tokens are bearer credentials, readable only by the gate's managers ---------
-- The old policy let any signed-in user list every invite token of every gate.
DROP POLICY IF EXISTS "Authenticated users can read invite by token" ON public.gate_invites;

COMMIT;
