-- ============================================================================
-- CampusShare — Least-Privilege Table & Sequence Grants (005_table_grants.sql)
-- ============================================================================
-- Restores required SQL-level table and sequence privileges for `anon`,
-- `authenticated`, and `service_role` while preserving all RLS policies and
-- PII column restrictions (`email`, `mobile` on `public.users`).
--
-- Fixes `permission denied for table handover_records` when Storage RLS
-- (`cond_storage_select_authenticated` on `storage.objects`) is evaluated
-- during `createSignedUrl` on private buckets such as `id-cards`.
-- ============================================================================

-- 1. Public catalog browse for anon (matches `categories_select_all`)
GRANT SELECT ON public.categories TO anon;

-- 2. Authenticated role: least-privilege grants matching RLS policies in 002_rls_and_storage.sql
GRANT UPDATE ON public.users TO authenticated;
REVOKE SELECT ON public.users FROM anon, authenticated;
GRANT SELECT (
  id, auth_user_id, full_name, usn, department, semester,
  role, verification_status, is_blocked, rating_avg, rating_count,
  created_at, updated_at
) ON public.users TO authenticated;

GRANT SELECT, INSERT, UPDATE ON public.student_verifications TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.categories TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.items TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.item_images TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.item_availability TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.required_item_requests TO authenticated;
GRANT SELECT, INSERT ON public.request_offers TO authenticated;

-- Read-only direct table access (writes go through atomic SECURITY DEFINER RPCs)
GRANT SELECT ON public.bookings TO authenticated;
GRANT SELECT ON public.payments TO authenticated;
GRANT SELECT ON public.handover_records TO authenticated;
GRANT SELECT ON public.condition_photos TO authenticated;
GRANT SELECT ON public.reviews TO authenticated;

GRANT SELECT, INSERT, UPDATE ON public.messages TO authenticated;
GRANT SELECT, UPDATE ON public.notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.reports TO authenticated;

-- Sequences for client-side INSERTs
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- 3. Service role full table/sequence access
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
