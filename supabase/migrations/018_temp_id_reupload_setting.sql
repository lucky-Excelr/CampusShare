-- ============================================================================
-- CampusShare — Temporary College ID Re-Upload Admin Toggle & Profile Sync (018)
-- ============================================================================

-- 1. Lightweight admin settings table for temporary feature flags
CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY,
  value_bool BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.app_settings (key, value_bool)
VALUES ('temp_id_reupload_enabled', TRUE)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "app_settings_select_auth" ON public.app_settings;
CREATE POLICY "app_settings_select_auth" ON public.app_settings
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "app_settings_admin_write" ON public.app_settings;
CREATE POLICY "app_settings_admin_write" ON public.app_settings
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

GRANT SELECT ON public.app_settings TO authenticated;

-- 2. Return current student's ID verification state + admin toggle flag
CREATE OR REPLACE FUNCTION public.get_my_id_verification_state()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid BIGINT := public.current_app_user_id();
  v_enabled BOOLEAN := TRUE;
  v_user RECORD;
  v_sv RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT COALESCE(value_bool, TRUE) INTO v_enabled
  FROM public.app_settings
  WHERE key = 'temp_id_reupload_enabled'
  LIMIT 1;

  SELECT id, verification_status INTO v_user
  FROM public.users
  WHERE id = v_uid
  LIMIT 1;

  SELECT id, id_card_path, review_status, admin_notes, created_at, reviewed_at
  INTO v_sv
  FROM public.student_verifications
  WHERE user_id = v_uid
  ORDER BY id DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'reupload_enabled', COALESCE(v_enabled, TRUE),
    'verification_status', COALESCE(v_user.verification_status, 'Pending'),
    'id_card_path', v_sv.id_card_path,
    'review_status', COALESCE(v_sv.review_status, v_user.verification_status, 'Pending'),
    'admin_notes', v_sv.admin_notes,
    'submitted_at', v_sv.created_at,
    'reviewed_at', v_sv.reviewed_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_id_verification_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_id_verification_state() TO authenticated, service_role;

-- 3. Admin RPC to enable/disable the temporary College ID re-upload option
CREATE OR REPLACE FUNCTION public.admin_set_id_reupload_enabled(p_enabled BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  INSERT INTO public.app_settings (key, value_bool, updated_at)
  VALUES ('temp_id_reupload_enabled', COALESCE(p_enabled, FALSE), NOW())
  ON CONFLICT (key) DO UPDATE SET
    value_bool = EXCLUDED.value_bool,
    updated_at = NOW();

  RETURN jsonb_build_object(
    'reupload_enabled', COALESCE(p_enabled, FALSE),
    'message', CASE
      WHEN COALESCE(p_enabled, FALSE) THEN 'Temporary College ID re-upload enabled.'
      ELSE 'Temporary College ID re-upload disabled.'
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_id_reupload_enabled(BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_id_reupload_enabled(BOOLEAN) TO authenticated, service_role;

-- 4. Update submit_student_id_card() to honor temp_id_reupload_enabled and allow
--    students to upload/replace their ID card when enabled, setting status to Pending
CREATE OR REPLACE FUNCTION public.submit_student_id_card(p_id_card_path TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_user RECORD;
  v_clean_path TEXT := TRIM(COALESCE(p_id_card_path, ''));
  v_existing_id BIGINT;
  v_enabled BOOLEAN := TRUE;
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT COALESCE(value_bool, TRUE) INTO v_enabled
  FROM public.app_settings
  WHERE key = 'temp_id_reupload_enabled'
  LIMIT 1;

  IF NOT COALESCE(v_enabled, TRUE) THEN
    RAISE EXCEPTION 'College ID re-upload is currently closed.';
  END IF;

  IF v_clean_path NOT LIKE ('id-cards/' || v_auth_uid::TEXT || '/%') THEN
    RAISE EXCEPTION 'Invalid ID card storage path.';
  END IF;

  SELECT id, role, verification_status, is_blocked
  INTO v_user
  FROM public.users
  WHERE auth_user_id = v_auth_uid
  LIMIT 1;

  IF v_user.id IS NULL OR v_user.is_blocked THEN
    RAISE EXCEPTION 'Active student profile not found.';
  END IF;

  IF v_user.role <> 'student' THEN
    RAISE EXCEPTION 'Only student accounts require ID verification.';
  END IF;

  SELECT id INTO v_existing_id
  FROM public.student_verifications
  WHERE user_id = v_user.id
  ORDER BY id DESC
  LIMIT 1;

  IF v_existing_id IS NULL THEN
    INSERT INTO public.student_verifications (user_id, id_card_path, review_status, created_at)
    VALUES (v_user.id, v_clean_path, 'Pending', NOW());
  ELSE
    UPDATE public.student_verifications
    SET id_card_path = v_clean_path,
        review_status = 'Pending',
        admin_notes = NULL,
        reviewed_by = NULL,
        reviewed_at = NULL,
        created_at = NOW()
    WHERE id = v_existing_id;
  END IF;

  PERFORM set_config('app.bypass_user_protection', 'true', TRUE);

  UPDATE public.users
  SET verification_status = 'Pending'
  WHERE id = v_user.id;

  RETURN jsonb_build_object('message', 'Your College ID has been submitted for verification.');
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_id_card(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_id_card(TEXT) TO authenticated, service_role;
