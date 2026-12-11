-- ============================================================================
-- CampusShare — Product Image 100 KB Limit, 2BU USN Validation & Admin ID Access (011)
-- ============================================================================

-- 1. Enforce 100 KB (102,400 bytes) backend limit on product images in item-images bucket
UPDATE storage.buckets
SET file_size_limit = 102400,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'item-images';

-- 2. Keep id-cards private and ensure only authorized admins or the owning student can read
UPDATE storage.buckets
SET public = FALSE
WHERE id = 'id-cards';

DROP POLICY IF EXISTS "id_cards_select_admin_or_own" ON storage.objects;
CREATE POLICY "id_cards_select_admin_or_own" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'id-cards'
    AND (
      public.is_admin()
      OR (storage.foldername(name))[1] = auth.uid()::TEXT
    )
  );

-- 3. Update check_registration_available() to normalize USN and report format validity
CREATE OR REPLACE FUNCTION public.check_registration_available(p_email TEXT, p_usn TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email_taken BOOLEAN;
  v_usn_taken BOOLEAN;
  v_usn TEXT := UPPER(TRIM(COALESCE(p_usn, '')));
  v_usn_valid BOOLEAN := (v_usn ~ '^2BU[0-9]{2}[A-Z]{2,4}[0-9]{3}$');
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.users WHERE LOWER(email) = LOWER(TRIM(p_email))) INTO v_email_taken;
  SELECT EXISTS (SELECT 1 FROM public.users WHERE UPPER(usn) = v_usn) INTO v_usn_taken;
  RETURN jsonb_build_object(
    'email_taken', v_email_taken,
    'usn_taken', v_usn_taken,
    'usn_valid', v_usn_valid
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_registration_available(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_registration_available(TEXT, TEXT) TO anon, authenticated, service_role;

-- 4. Enforce 2BU college USN format in handle_new_auth_user() on student registration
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
  v_upi TEXT := NULLIF(LOWER(TRIM(COALESCE(meta->>'upi_id', ''))), '');
  v_id_path TEXT := NULLIF(TRIM(COALESCE(meta->>'id_card_path', '')), '');
  v_app_user_id BIGINT;
BEGIN
  IF v_upi IS NOT NULL AND v_upi !~ '^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$' THEN
    v_upi := NULL;
  END IF;

  IF v_usn <> '' AND v_full_name <> '' THEN
    IF v_usn !~ '^2BU[0-9]{2}[A-Z]{2,4}[0-9]{3}$' THEN
      RAISE EXCEPTION 'Invalid USN. Your USN must start with 2BU and match the college format (e.g. 2BU23CS001).';
    END IF;

    INSERT INTO public.users (
      auth_user_id, full_name, usn, email, mobile, department, semester,
      upi_id, role, verification_status, is_blocked
    )
    VALUES (
      NEW.id,
      v_full_name,
      v_usn,
      LOWER(NEW.email),
      v_mobile,
      v_dept,
      v_sem,
      v_upi,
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

REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
