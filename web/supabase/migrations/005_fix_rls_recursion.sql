-- MySmartGate — fix infinite recursion in the membership RLS policies. Idempotent.
--
-- The policies on gate_members looked up gate_members themselves, so Postgres raised
-- "infinite recursion detected in policy for relation gate_members" (42P17) for every RLS-checked read
-- of gate_members — and of gate_events, gates and gate_invites, whose policies go through it. The
-- browser therefore never received postgres_changes for gate_events (no "Opened!", no live audit log).
-- Server code was unaffected (service role bypasses RLS).
--
-- Fix: membership checks in SECURITY DEFINER functions, which read gate_members without RLS.

BEGIN;

CREATE OR REPLACE FUNCTION public.is_gate_member(p_gate_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.gate_members
    WHERE gate_id = p_gate_id AND user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_gate_manager(p_gate_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.gate_members
    WHERE gate_id = p_gate_id AND user_id = auth.uid() AND role IN ('owner', 'admin')
  );
$$;

REVOKE ALL ON FUNCTION public.is_gate_member(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_gate_manager(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_gate_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_gate_manager(uuid) TO authenticated;

-- gate_members
DROP POLICY IF EXISTS "Members can view gate members" ON public.gate_members;
CREATE POLICY "Members can view gate members" ON public.gate_members
  FOR SELECT TO authenticated
  USING (public.is_gate_member(gate_id));

DROP POLICY IF EXISTS "Owners and admins can manage members" ON public.gate_members;
CREATE POLICY "Owners and admins can manage members" ON public.gate_members
  FOR ALL TO authenticated
  USING (public.is_gate_manager(gate_id))
  WITH CHECK (public.is_gate_manager(gate_id));

-- gate_events (read by the dashboard's postgres_changes subscriptions)
DROP POLICY IF EXISTS "Members can view gate events" ON public.gate_events;
CREATE POLICY "Members can view gate events" ON public.gate_events
  FOR SELECT TO authenticated
  USING (public.is_gate_member(gate_id));

-- gates
DROP POLICY IF EXISTS "Members can view their gates" ON public.gates;
CREATE POLICY "Members can view their gates" ON public.gates
  FOR SELECT TO authenticated
  USING (public.is_gate_member(id));

-- gate_invites
DROP POLICY IF EXISTS "Admins can view and create invites" ON public.gate_invites;
CREATE POLICY "Admins can view and create invites" ON public.gate_invites
  FOR ALL TO authenticated
  USING (public.is_gate_manager(gate_id))
  WITH CHECK (public.is_gate_manager(gate_id));

COMMIT;
