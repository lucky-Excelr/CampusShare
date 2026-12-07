-- ============================================================================
-- CampusShare — Security & RLS Performance Hardening (008)
-- ============================================================================

-- 1. Revoke unnecessary EXECUTE on trigger functions from PUBLIC, anon, authenticated
--    (Postgres triggers invoke them directly; they should not be callable via REST RPC).
REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_user_privileged_fields() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;

-- 2. Restrict RLS helper functions to authenticated and service_role
REVOKE ALL ON FUNCTION public.current_app_user_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_app_user_id() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_verified_student() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_verified_student() TO authenticated, service_role;

-- 3. Restrict authenticated-only read RPCs from anon
REVOKE ALL ON FUNCTION public.get_user_profile(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_profile(BIGINT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_item_details(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_item_details(BIGINT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_request_details(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_request_details(BIGINT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_categories_with_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_categories_with_counts() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_required_requests(TEXT, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_required_requests(TEXT, TEXT, BOOLEAN, INTEGER) TO authenticated, service_role;

-- 4. Fix auth_rls_initplan on public.users update policy
DROP POLICY IF EXISTS "users_update_self_or_admin" ON public.users;
CREATE POLICY "users_update_self_or_admin" ON public.users
  FOR UPDATE TO authenticated
  USING (auth_user_id = (SELECT auth.uid()) OR public.is_admin())
  WITH CHECK (auth_user_id = (SELECT auth.uid()) OR public.is_admin());

-- 5. Fix multiple_permissive_policies on public.categories SELECT
DROP POLICY IF EXISTS "categories_admin_all" ON public.categories;
DROP POLICY IF EXISTS "categories_admin_insert" ON public.categories;
CREATE POLICY "categories_admin_insert" ON public.categories
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "categories_admin_update" ON public.categories;
CREATE POLICY "categories_admin_update" ON public.categories
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "categories_admin_delete" ON public.categories;
CREATE POLICY "categories_admin_delete" ON public.categories
  FOR DELETE TO authenticated
  USING (public.is_admin());
