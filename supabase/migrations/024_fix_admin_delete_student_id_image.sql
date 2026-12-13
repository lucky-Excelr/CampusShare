-- ============================================================================
-- CampusShare — Fix admin_delete_student_id_image & reupload_required status (024)
-- ============================================================================

-- 1. Allow 'reupload_required' in users.verification_status and student_verifications.review_status
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_verification_status_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_verification_status_check
  CHECK (verification_status IN ('Pending', 'Verified', 'Rejected', 'reupload_required'));

ALTER TABLE public.student_verifications DROP CONSTRAINT IF EXISTS student_verifications_review_status_check;
ALTER TABLE public.student_verifications
  ADD CONSTRAINT student_verifications_review_status_check
  CHECK (review_status IN ('Pending', 'Verified', 'Rejected', 'reupload_required'));

-- 2. Drop any previous overload before creating exact (p_reason, p_user_id) signature
DROP FUNCTION IF EXISTS public.admin_delete_student_id_image(BIGINT, TEXT);
DROP FUNCTION IF EXISTS public.admin_delete_student_id_image(TEXT, BIGINT);

-- 3. Create public.admin_delete_student_id_image(p_reason, p_user_id)
CREATE OR REPLACE FUNCTION public.admin_delete_student_id_image(
  p_reason TEXT,
  p_user_id BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id BIGINT := public.current_app_user_id();
  v_reason TEXT := LEFT(TRIM(COALESCE(p_reason, '')), 500);
  v_prev_status TEXT;
  v_sv RECORD;
  v_old_path TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  IF p_user_id IS NULL OR p_user_id <= 0 THEN
    RAISE EXCEPTION 'Valid student user ID is required.';
  END IF;

  IF LENGTH(v_reason) < 3 THEN
    RAISE EXCEPTION 'Please provide a deletion reason (at least 3 characters).';
  END IF;

  SELECT verification_status INTO v_prev_status
  FROM public.users
  WHERE id = p_user_id AND role = 'student'
  LIMIT 1;

  IF v_prev_status IS NULL THEN
    RAISE EXCEPTION 'Student account not found.';
  END IF;

  SELECT id, id_card_path, review_status
  INTO v_sv
  FROM public.student_verifications
  WHERE user_id = p_user_id
  ORDER BY id DESC
  LIMIT 1;

  IF v_sv.id IS NULL THEN
    RAISE EXCEPTION 'Student verification record not found.';
  END IF;

  v_old_path := NULLIF(TRIM(COALESCE(v_sv.id_card_path, '')), '');

  PERFORM set_config('app.bypass_user_protection', 'true', TRUE);

  UPDATE public.users
  SET verification_status = 'reupload_required'
  WHERE id = p_user_id AND role = 'student';

  UPDATE public.student_verifications
  SET id_card_path = NULL,
      review_status = 'reupload_required',
      admin_notes = v_reason,
      reviewed_by = v_admin_id,
      reviewed_at = NOW()
  WHERE user_id = p_user_id;

  IF to_regclass('public.verification_audit_logs') IS NOT NULL THEN
    INSERT INTO public.verification_audit_logs (
      student_user_id, admin_user_id, action, reason, previous_status, new_status
    )
    VALUES (
      p_user_id, v_admin_id, 'Image Deleted', v_reason, v_prev_status, 'reupload_required'
    );
  END IF;

  PERFORM public._create_notification(
    p_user_id,
    'verification_deleted',
    'College ID Image Deleted — Re-Upload Required',
    'Your College ID image was deleted. Reason: ' || v_reason,
    'profile.html'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'user_id', p_user_id,
    'verification_status', 'reupload_required',
    'old_id_card_path', v_old_path,
    'message', 'College ID image deleted and student notified to re-upload.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_student_id_image(TEXT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_student_id_image(TEXT, BIGINT) TO authenticated, service_role;

-- 4. Update admin_verify_student() so Re-Upload Requested sets 'reupload_required'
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
  v_prev_status TEXT;
  v_db_status TEXT;
  v_audit_action TEXT;
  v_notif_title TEXT;
  v_notif_body TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;
  IF p_action NOT IN ('Verified', 'Rejected', 'Re-Upload Requested') THEN
    RAISE EXCEPTION 'Invalid verification action.';
  END IF;

  SELECT verification_status INTO v_prev_status
  FROM public.users
  WHERE id = p_user_id AND role = 'student'
  LIMIT 1;

  IF v_prev_status IS NULL THEN
    RAISE EXCEPTION 'Student account not found.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.student_verifications
    WHERE user_id = p_user_id
      AND NULLIF(TRIM(COALESCE(id_card_path, '')), '') IS NOT NULL
  ) INTO v_has_id;

  IF p_action = 'Verified' AND NOT v_has_id THEN
    RAISE EXCEPTION 'Cannot approve student without an uploaded ID card.';
  END IF;

  v_db_status := CASE
    WHEN p_action = 'Verified' THEN 'Verified'
    WHEN p_action = 'Re-Upload Requested' THEN 'reupload_required'
    ELSE 'Rejected'
  END;
  v_audit_action := CASE
    WHEN p_action = 'Verified' THEN 'Approved'
    WHEN p_action = 'Re-Upload Requested' THEN 'Re-Upload Requested'
    ELSE 'Rejected'
  END;

  PERFORM set_config('app.bypass_user_protection', 'true', TRUE);

  UPDATE public.users
  SET verification_status = v_db_status
  WHERE id = p_user_id AND role = 'student';

  IF EXISTS (SELECT 1 FROM public.student_verifications WHERE user_id = p_user_id) THEN
    UPDATE public.student_verifications
    SET review_status = v_db_status,
        admin_notes = v_notes,
        reviewed_by = v_admin_id,
        reviewed_at = NOW()
    WHERE user_id = p_user_id;
  ELSE
    INSERT INTO public.student_verifications (user_id, id_card_path, review_status, admin_notes, reviewed_by, reviewed_at)
    VALUES (p_user_id, NULL, v_db_status, v_notes, v_admin_id, NOW());
  END IF;

  IF to_regclass('public.verification_audit_logs') IS NOT NULL THEN
    INSERT INTO public.verification_audit_logs (
      student_user_id, admin_user_id, action, reason, previous_status, new_status
    )
    VALUES (
      p_user_id, v_admin_id, v_audit_action, v_notes, v_prev_status, v_db_status
    );
  END IF;

  IF p_action = 'Verified' THEN
    v_notif_title := 'College ID Verified';
    v_notif_body := 'Your College ID was verified! You can now list items, book rentals, and respond to requests.';
  ELSE
    v_notif_title := 'College ID Re-Upload Required';
    v_notif_body := 'Your College ID verification requires a new upload. Reason: ' || COALESCE(v_notes, 'Please upload a valid College ID from your Profile.');
  END IF;

  PERFORM public._create_notification(
    p_user_id,
    'verification_' || LOWER(v_db_status),
    v_notif_title,
    v_notif_body,
    'profile.html'
  );

  RETURN jsonb_build_object('status', v_db_status, 'message', 'Student marked as ' || v_audit_action || '.');
END;
$$;

-- 5. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
