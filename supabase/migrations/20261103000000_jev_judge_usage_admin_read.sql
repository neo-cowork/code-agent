-- Jev hosted judge usage: admin-only read access (N-JEV-NEO-KEY-FU2).
-- The admin console reads public.jev_judge_daily_usage (security_invoker view) with the
-- anon key + login cookie, so the underlying tables need admin SELECT policies; without
-- them the console would silently get empty rows. SELECT only — no INSERT/UPDATE/DELETE
-- policy, writes stay server-role only, ordinary users still read nothing.

DROP POLICY IF EXISTS "Admins read jev judge user usage" ON public.jev_judge_user_usage;
CREATE POLICY "Admins read jev judge user usage" ON public.jev_judge_user_usage
  FOR SELECT USING (public.is_code_agent_admin());

DROP POLICY IF EXISTS "Admins read jev judge global usage" ON public.jev_judge_global_usage;
CREATE POLICY "Admins read jev judge global usage" ON public.jev_judge_global_usage
  FOR SELECT USING (public.is_code_agent_admin());
