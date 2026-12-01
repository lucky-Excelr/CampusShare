-- ============================================================================
-- CampusShare — Fix Student ID Verification Visibility & Upload Flow (006)
-- ============================================================================

-- 1. Include all student accounts in admin_list_verifications (even if
--    student_verifications row is missing due to an interrupted upload).
CREATE OR REPLACE FUNCTION public.admin_list_verifications(p_status TEXT DEFAULT 'Pending')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT
      sv.id,
      u.id AS user_id,
      sv.id_card_path,
      COALESCE(sv.review_status, u.verification_status) AS review_status,
      sv.admin_notes,
      sv.reviewed_by,
      sv.reviewed_at,
      COALESCE(sv.created_at, u.created_at) AS created_at,
      u.full_name,
      u.usn,
      u.email,
      u.mobile,
      u.department,
      u.semester,
      u.verification_status
    FROM public.users u
    LEFT JOIN LATERAL (
      SELECT s.*
      FROM public.student_verifications s
      WHERE s.user_id = u.id
      ORDER BY s.id DESC
      LIMIT 1
    ) sv ON TRUE
    WHERE u.role = 'student'
      AND (p_status = 'All' OR COALESCE(sv.review_status, u.verification_status) = p_status)
    ORDER BY COALESCE(sv.created_at, u.created_at) DESC
  ) t;

  RETURN jsonb_build_object('verifications', v_rows);
END;
$$;

-- 2. Prevent approving a student who has no uploaded ID card yet.
CREATE OR REPLACE FUNCTION public.admin_verify_student(
  p_user_id BIGINT,
  p_action TEXT,
  p_admin_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id BIGINT := public.current_app_user_id();
  v_notes TEXT := NULLIF(LEFT(TRIM(COALESCE(p_admin_notes, '')), 500), '');
  v_has_id BOOLEAN;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;
  IF p_action NOT IN ('Verified', 'Rejected') THEN
    RAISE EXCEPTION 'Invalid verification action.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.student_verifications
    WHERE user_id = p_user_id
      AND NULLIF(TRIM(COALESCE(id_card_path, '')), '') IS NOT NULL
  ) INTO v_has_id;

  IF p_action = 'Verified' AND NOT v_has_id THEN
    RAISE EXCEPTION 'Cannot approve student without an uploaded ID card.';
  END IF;

  PERFORM set_config('app.bypass_user_protection', 'true', TRUE);

  UPDATE public.users
  SET verification_status = p_action
  WHERE id = p_user_id AND role = 'student';

  UPDATE public.student_verifications
  SET review_status = p_action,
      admin_notes = v_notes,
      reviewed_by = v_admin_id,
      reviewed_at = NOW()
  WHERE user_id = p_user_id;

  PERFORM public._create_notification(
    p_user_id,
    'verification_' || LOWER(p_action),
    'Account ' || p_action,
    CASE WHEN p_action = 'Verified'
      THEN 'Your student ID was verified! You can now list items, book rentals, and respond to requests.'
      ELSE 'Your student verification was rejected. ' || COALESCE(v_notes, 'Please upload a valid college ID card from My Profile.')
    END,
    'profile.html'
  );

  RETURN jsonb_build_object('message', 'Student marked as ' || p_action || '.');
END;
$$;

-- 3. Allow logged-in Pending/Rejected students to submit or re-upload their ID card
--    without creating duplicate student_verifications rows.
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
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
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

  IF v_user.verification_status = 'Verified' THEN
    RAISE EXCEPTION 'Your account is already verified.';
  END IF;

  SELECT id INTO v_existing_id
  FROM public.student_verifications
  WHERE user_id = v_user.id
  ORDER BY id DESC
  LIMIT 1;

  IF v_existing_id IS NULL THEN
    INSERT INTO public.student_verifications (user_id, id_card_path, review_status)
    VALUES (v_user.id, v_clean_path, 'Pending');
  ELSE
    UPDATE public.student_verifications
    SET id_card_path = v_clean_path,
        review_status = 'Pending',
        admin_notes = NULL,
        reviewed_by = NULL,
        reviewed_at = NULL
    WHERE id = v_existing_id;
  END IF;

  PERFORM set_config('app.bypass_user_protection', 'true', TRUE);

  UPDATE public.users
  SET verification_status = 'Pending'
  WHERE id = v_user.id;

  RETURN jsonb_build_object('message', 'ID card submitted for admin verification.');
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_id_card(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_student_id_card(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.submit_student_id_card(TEXT) TO authenticated, service_role;
