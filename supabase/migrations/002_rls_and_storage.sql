-- ============================================================================
-- CampusShare — Row Level Security, Triggers, and Storage Policies (002_rls_and_storage.sql)
-- ============================================================================

-- Helper functions (SECURITY DEFINER so RLS policies never recurse)
CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE auth_user_id = auth.uid()
      AND role = 'admin'
      AND is_blocked = FALSE
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE auth_user_id = auth.uid()
      AND is_blocked = FALSE
  );
$$;

CREATE OR REPLACE FUNCTION public.is_verified_student()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE auth_user_id = auth.uid()
      AND is_blocked = FALSE
      AND (role = 'admin' OR verification_status = 'Verified')
  );
$$;

-- Prevent students from escalating privileges or altering verification/block/rating fields
CREATE OR REPLACE FUNCTION public.protect_user_privileged_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_setting('app.bypass_user_protection', true) = 'true' THEN
    RETURN NEW;
  END IF;

  IF NOT public.is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
       OR NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
       OR NEW.rating_avg IS DISTINCT FROM OLD.rating_avg
       OR NEW.rating_count IS DISTINCT FROM OLD.rating_count
       OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
       OR NEW.usn IS DISTINCT FROM OLD.usn
       OR NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'Students cannot modify role, verification status, block status, or ratings.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_user_fields ON public.users;
CREATE TRIGGER trg_protect_user_fields
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.protect_user_privileged_fields();

-- Automatically create a public.users profile when a student signs up via Supabase Auth
-- (Always enforces role = 'student', verification_status = 'Pending', is_blocked = FALSE)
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
  -- Only auto-provision student rows when student metadata is supplied during signup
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

    IF v_app_user_id IS NOT NULL AND v_id_path IS NOT NULL THEN
      INSERT INTO public.student_verifications (user_id, id_card_path, review_status)
      VALUES (v_app_user_id, v_id_path, 'Pending');
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- ============================================================================
-- Enable RLS on ALL 16 tables
-- ============================================================================
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.required_item_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.handover_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.condition_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

-- Protect PII columns (email, mobile) from direct client queries on public.users
-- Authenticated users & admins retrieve authorized email/mobile via SECURITY DEFINER RPCs.
REVOKE SELECT (email, mobile) ON public.users FROM anon, authenticated;

-- 1. USERS policies
DROP POLICY IF EXISTS "users_select_authenticated" ON public.users;
CREATE POLICY "users_select_authenticated" ON public.users
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "users_update_self_or_admin" ON public.users;
CREATE POLICY "users_update_self_or_admin" ON public.users
  FOR UPDATE TO authenticated
  USING (auth_user_id = auth.uid() OR public.is_admin())
  WITH CHECK (auth_user_id = auth.uid() OR public.is_admin());

-- 2. STUDENT_VERIFICATIONS policies (strictly private to student owner and admin)
DROP POLICY IF EXISTS "sv_select_own_or_admin" ON public.student_verifications;
CREATE POLICY "sv_select_own_or_admin" ON public.student_verifications
  FOR SELECT TO authenticated
  USING (user_id = public.current_app_user_id() OR public.is_admin());

DROP POLICY IF EXISTS "sv_insert_own" ON public.student_verifications;
CREATE POLICY "sv_insert_own" ON public.student_verifications
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS "sv_update_admin" ON public.student_verifications;
CREATE POLICY "sv_update_admin" ON public.student_verifications
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 3. CATEGORIES policies
DROP POLICY IF EXISTS "categories_select_all" ON public.categories;
CREATE POLICY "categories_select_all" ON public.categories
  FOR SELECT TO authenticated, anon
  USING (TRUE);

DROP POLICY IF EXISTS "categories_admin_all" ON public.categories;
CREATE POLICY "categories_admin_all" ON public.categories
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4. ITEMS policies
DROP POLICY IF EXISTS "items_select_visible" ON public.items;
CREATE POLICY "items_select_visible" ON public.items
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR owner_id = public.current_app_user_id()
    OR status <> 'Removed'
  );

DROP POLICY IF EXISTS "items_insert_verified" ON public.items;
CREATE POLICY "items_insert_verified" ON public.items
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_verified_student()
    AND owner_id = public.current_app_user_id()
  );

DROP POLICY IF EXISTS "items_update_owner_or_admin" ON public.items;
CREATE POLICY "items_update_owner_or_admin" ON public.items
  FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR (public.is_verified_student() AND owner_id = public.current_app_user_id())
  )
  WITH CHECK (
    public.is_admin()
    OR (public.is_verified_student() AND owner_id = public.current_app_user_id())
  );

-- 5. ITEM_IMAGES policies
DROP POLICY IF EXISTS "item_images_select" ON public.item_images;
CREATE POLICY "item_images_select" ON public.item_images
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "item_images_insert_owner" ON public.item_images;
CREATE POLICY "item_images_insert_owner" ON public.item_images
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_verified_student()
    AND EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = item_id AND i.owner_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS "item_images_delete_owner_or_admin" ON public.item_images;
CREATE POLICY "item_images_delete_owner_or_admin" ON public.item_images
  FOR DELETE TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = item_id AND i.owner_id = public.current_app_user_id()
    )
  );

-- 6. ITEM_AVAILABILITY policies
DROP POLICY IF EXISTS "item_avail_select" ON public.item_availability;
CREATE POLICY "item_avail_select" ON public.item_availability
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "item_avail_insert_owner" ON public.item_availability;
CREATE POLICY "item_avail_insert_owner" ON public.item_availability
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_verified_student()
    AND EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = item_id AND i.owner_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS "item_avail_delete_owner" ON public.item_availability;
CREATE POLICY "item_avail_delete_owner" ON public.item_availability
  FOR DELETE TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = item_id AND i.owner_id = public.current_app_user_id()
    )
  );

-- 7. REQUIRED_ITEM_REQUESTS policies
DROP POLICY IF EXISTS "requests_select" ON public.required_item_requests;
CREATE POLICY "requests_select" ON public.required_item_requests
  FOR SELECT TO authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "requests_insert_verified" ON public.required_item_requests;
CREATE POLICY "requests_insert_verified" ON public.required_item_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_verified_student()
    AND requester_id = public.current_app_user_id()
  );

DROP POLICY IF EXISTS "requests_update_own_or_admin" ON public.required_item_requests;
CREATE POLICY "requests_update_own_or_admin" ON public.required_item_requests
  FOR UPDATE TO authenticated
  USING (requester_id = public.current_app_user_id() OR public.is_admin())
  WITH CHECK (requester_id = public.current_app_user_id() OR public.is_admin());

DROP POLICY IF EXISTS "requests_delete_own_or_admin" ON public.required_item_requests;
CREATE POLICY "requests_delete_own_or_admin" ON public.required_item_requests
  FOR DELETE TO authenticated
  USING (requester_id = public.current_app_user_id() OR public.is_admin());

-- 8. REQUEST_OFFERS policies
DROP POLICY IF EXISTS "offers_select_relevant" ON public.request_offers;
CREATE POLICY "offers_select_relevant" ON public.request_offers
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR owner_id = public.current_app_user_id()
    OR EXISTS (
      SELECT 1 FROM public.required_item_requests r
      WHERE r.id = request_id AND r.requester_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS "offers_insert_verified" ON public.request_offers;
CREATE POLICY "offers_insert_verified" ON public.request_offers
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_verified_student()
    AND owner_id = public.current_app_user_id()
  );

-- 9. BOOKINGS policies (writes go through atomic RPCs)
DROP POLICY IF EXISTS "bookings_select_parties_or_slots" ON public.bookings;
CREATE POLICY "bookings_select_parties_or_slots" ON public.bookings
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR borrower_id = public.current_app_user_id()
    OR owner_id = public.current_app_user_id()
  );

-- 10. PAYMENTS policies (writes go through atomic RPCs)
DROP POLICY IF EXISTS "payments_select_parties_or_admin" ON public.payments;
CREATE POLICY "payments_select_parties_or_admin" ON public.payments
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR payer_id = public.current_app_user_id()
    OR EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_id AND b.owner_id = public.current_app_user_id()
    )
  );

-- 11. HANDOVER_RECORDS policies (OTPs accessed securely via get_booking_details & handover RPCs)
DROP POLICY IF EXISTS "handover_select_admin" ON public.handover_records;
CREATE POLICY "handover_select_admin" ON public.handover_records
  FOR SELECT TO authenticated
  USING (public.is_admin());

-- 12. CONDITION_PHOTOS policies
DROP POLICY IF EXISTS "cond_photos_select_parties" ON public.condition_photos;
CREATE POLICY "cond_photos_select_parties" ON public.condition_photos
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.handover_records h
      JOIN public.bookings b ON b.id = h.booking_id
      WHERE h.id = handover_id
        AND (b.borrower_id = public.current_app_user_id() OR b.owner_id = public.current_app_user_id())
    )
  );

-- 13. MESSAGES policies
DROP POLICY IF EXISTS "messages_select_parties" ON public.messages;
CREATE POLICY "messages_select_parties" ON public.messages
  FOR SELECT TO authenticated
  USING (
    sender_id = public.current_app_user_id()
    OR receiver_id = public.current_app_user_id()
  );

DROP POLICY IF EXISTS "messages_insert_sender" ON public.messages;
CREATE POLICY "messages_insert_sender" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_user()
    AND sender_id = public.current_app_user_id()
    AND receiver_id <> public.current_app_user_id()
  );

DROP POLICY IF EXISTS "messages_update_read_receiver" ON public.messages;
CREATE POLICY "messages_update_read_receiver" ON public.messages
  FOR UPDATE TO authenticated
  USING (receiver_id = public.current_app_user_id())
  WITH CHECK (receiver_id = public.current_app_user_id());

-- 14. NOTIFICATIONS policies
DROP POLICY IF EXISTS "notifications_select_own" ON public.notifications;
CREATE POLICY "notifications_select_own" ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS "notifications_update_own" ON public.notifications;
CREATE POLICY "notifications_update_own" ON public.notifications
  FOR UPDATE TO authenticated
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- 15. REVIEWS policies
DROP POLICY IF EXISTS "reviews_select_all" ON public.reviews;
CREATE POLICY "reviews_select_all" ON public.reviews
  FOR SELECT TO authenticated
  USING (TRUE);

-- 16. REPORTS policies
DROP POLICY IF EXISTS "reports_select_own_or_admin" ON public.reports;
CREATE POLICY "reports_select_own_or_admin" ON public.reports
  FOR SELECT TO authenticated
  USING (reporter_id = public.current_app_user_id() OR public.is_admin());

DROP POLICY IF EXISTS "reports_insert_active" ON public.reports;
CREATE POLICY "reports_insert_active" ON public.reports
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_user()
    AND reporter_id = public.current_app_user_id()
  );

DROP POLICY IF EXISTS "reports_update_admin" ON public.reports;
CREATE POLICY "reports_update_admin" ON public.reports
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ============================================================================
-- Supabase Storage Buckets & Policies
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('id-cards', 'id-cards', FALSE, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('condition-photos', 'condition-photos', FALSE, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('item-images', 'item-images', TRUE, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('request-images', 'request-images', TRUE, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Private bucket: id-cards (NEVER public; only owner can upload to own folder, only admin or owner can read)
DROP POLICY IF EXISTS "id_cards_insert_own" ON storage.objects;
CREATE POLICY "id_cards_insert_own" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'id-cards'
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS "id_cards_insert_pending_anon" ON storage.objects;
CREATE POLICY "id_cards_insert_pending_anon" ON storage.objects
  FOR INSERT TO anon
  WITH CHECK (
    bucket_id = 'id-cards'
    AND (storage.foldername(name))[1] = 'pending'
  );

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

-- Private bucket: condition-photos
DROP POLICY IF EXISTS "cond_storage_insert_verified" ON storage.objects;
CREATE POLICY "cond_storage_insert_verified" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'condition-photos'
    AND public.is_verified_student()
  );

DROP POLICY IF EXISTS "cond_storage_select_authenticated" ON storage.objects;
CREATE POLICY "cond_storage_select_authenticated" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'condition-photos'
    AND (
      public.is_admin()
      OR (storage.foldername(name))[1] = auth.uid()::TEXT
      OR EXISTS (
        SELECT 1 FROM public.condition_photos cp
        JOIN public.handover_records hr ON hr.id = cp.handover_id
        JOIN public.bookings b ON b.id = hr.booking_id
        WHERE cp.photo_path = 'condition-photos/' || name
          AND (b.borrower_id = public.current_app_user_id() OR b.owner_id = public.current_app_user_id())
      )
    )
  );

-- Public-read buckets: item-images & request-images
DROP POLICY IF EXISTS "public_items_read" ON storage.objects;
CREATE POLICY "public_items_read" ON storage.objects
  FOR SELECT TO public
  USING (bucket_id IN ('item-images', 'request-images'));

DROP POLICY IF EXISTS "verified_items_upload" ON storage.objects;
CREATE POLICY "verified_items_upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id IN ('item-images', 'request-images')
    AND public.is_verified_student()
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

DROP POLICY IF EXISTS "owner_items_delete" ON storage.objects;
CREATE POLICY "owner_items_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id IN ('item-images', 'request-images')
    AND (
      public.is_admin()
      OR (storage.foldername(name))[1] = auth.uid()::TEXT
    )
  );

