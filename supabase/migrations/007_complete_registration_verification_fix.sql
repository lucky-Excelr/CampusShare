-- ============================================================================
-- CampusShare — Complete Registration & Student Verification Fix (007)
-- ============================================================================
-- Safe, idempotent migration preserving all existing users, verifications,
-- and RLS protections.
-- ============================================================================

-- 1. Harden handle_new_auth_user() trigger function
--    Security purpose: Runs as SECURITY DEFINER (owner: postgres, fixed search_path)
--    so profile & verification creation on auth.users INSERT never requires an
--    unrestricted client INSERT policy on public.users or public.student_verifications.
--    Always enforces role = 'student', verification_status = 'Pending', is_blocked = FALSE.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  meta JSONB := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb);
  v_usn TEXT := UPPER(TRIM(COALESCE(meta->>'usn', '')));
  v_full_name TEXT := TRIM(COALESCE(meta->>'full_name', ''));
  v_mobile TEXT := TRIM(COALESCE(meta->>'mobile', ''));
  v_dept TEXT := TRIM(COALESCE(meta->>'department', ''));
  v_sem SMALLINT := LEAST(10, GREATEST(1, COALESCE((meta->>'semester')::SMALLINT, 1)));
  v_id_path TEXT := NULLIF(TRIM(COALESCE(meta->>'id_card_path', '')), '');
  v_app_user_id BIGINT;
BEGIN
  IF v_usn <> '' AND v_full_name <> '' THEN
    INSERT INTO public.users (
      auth_user_id, full_name, usn, email, mobile, department, semester,
      role, verification_status, is_blocked
    )
    VALUES (
      NEW.id,
      v_full_name,
      v_usn,
      LOWER(NEW.email),
      v_mobile,
      v_dept,
      v_sem,
      'student',
      'Pending',
      FALSE
    )
    ON CONFLICT (auth_user_id) DO NOTHING
    RETURNING id INTO v_app_user_id;

    IF v_app_user_id IS NULL THEN
      SELECT id INTO v_app_user_id
      FROM public.users
      WHERE auth_user_id = NEW.id
      LIMIT 1;
    END IF;

    IF v_app_user_id IS NOT NULL
       AND v_id_path IS NOT NULL
       AND v_id_path LIKE 'id-cards/%' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.student_verifications WHERE user_id = v_app_user_id
      ) THEN
        INSERT INTO public.student_verifications (user_id, id_card_path, review_status)
        VALUES (v_app_user_id, v_id_path, 'Pending');
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Harden attach_student_verification() fallback RPC
--    Security purpose: Validates storage path prefix, enforces ownership when
--    authenticated, limits unauthenticated attachment to a 15-minute signup window,
--    and prevents duplicate student_verifications rows.
CREATE OR REPLACE FUNCTION public.attach_student_verification(
  p_auth_user_id UUID,
  p_id_card_path TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_app_user_id BIGINT;
  v_created_at TIMESTAMPTZ;
  v_clean_path TEXT := NULLIF(TRIM(COALESCE(p_id_card_path, '')), '');
BEGIN
  IF v_clean_path IS NULL OR v_clean_path NOT LIKE 'id-cards/%' THEN
    RAISE EXCEPTION 'Invalid ID card storage path.';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() <> p_auth_user_id THEN
    RAISE EXCEPTION 'Unauthorized verification submission.';
  END IF;

  SELECT u.id, au.created_at
  INTO v_app_user_id, v_created_at
  FROM public.users u
  JOIN auth.users au ON au.id = u.auth_user_id
  WHERE u.auth_user_id = p_auth_user_id
  LIMIT 1;

  IF v_app_user_id IS NULL THEN
    RAISE EXCEPTION 'Student profile not found.';
  END IF;

  IF auth.uid() IS NULL AND v_created_at < NOW() - INTERVAL '15 minutes' THEN
    RAISE EXCEPTION 'Verification upload window expired. Please log in to continue.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.student_verifications WHERE user_id = v_app_user_id
  ) THEN
    INSERT INTO public.student_verifications (user_id, id_card_path, review_status)
    VALUES (v_app_user_id, v_clean_path, 'Pending');
  END IF;
END;
$$;

-- 3. Explicit least-privilege EXECUTE grants for registration RPCs
REVOKE ALL ON FUNCTION public.attach_student_verification(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.attach_student_verification(UUID, TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.check_registration_available(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_registration_available(TEXT, TEXT) TO anon, authenticated, service_role;
