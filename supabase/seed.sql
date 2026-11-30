-- ============================================================================
-- CampusShare — Initial Categories Seed (supabase/seed.sql)
-- Run after migrations 001_schema.sql, 002_rls_and_storage.sql, 003_functions.sql
-- ============================================================================

INSERT INTO public.categories (id, name, parent_id, icon, sort_order) VALUES
  (1, 'Academic Equipment', NULL, 'book-open', 1),
  (2, 'Electronics and Technology', NULL, 'cpu', 2),
  (3, 'Tools and Hardware', NULL, 'wrench', 3),
  (4, 'Daily-use Items', NULL, 'lamp', 4),
  (5, 'Other', NULL, 'box', 5),
  (6, 'Books & Reference', 1, 'book', 11),
  (7, 'Drawing Tools & Calculators', 1, 'compass', 12),
  (8, 'Microcontrollers & Kits', 2, 'cpu', 21),
  (9, 'Cameras & Projectors', 2, 'camera', 22),
  (10, 'Lab & Measuring Tools', 3, 'activity', 31),
  (11, 'Hostel Essentials', 4, 'home', 41)
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('public.categories', 'id'), COALESCE((SELECT MAX(id) FROM public.categories), 1));

-- ============================================================================
-- Promoting Your Admin Account
-- 1. Create the admin user in Supabase Dashboard -> Authentication -> Users
--    (e.g. admin@campus.edu with a strong password, Auto Confirm User = true).
-- 2. Run the SQL snippet below replacing <ADMIN_AUTH_UUID> with the user's UUID:
--
-- INSERT INTO public.users (
--   auth_user_id, full_name, usn, email, mobile, department, semester,
--   role, verification_status, is_blocked
-- )
-- VALUES (
--   '<ADMIN_AUTH_UUID>', 'Campus Admin', 'ADMIN001', 'admin@campus.edu',
--   '9999999999', 'Administration', 1, 'admin', 'Verified', FALSE
-- )
-- ON CONFLICT (email) DO UPDATE SET
--   auth_user_id = EXCLUDED.auth_user_id,
--   role = 'admin',
--   verification_status = 'Verified',
--   is_blocked = FALSE;
-- ============================================================================

