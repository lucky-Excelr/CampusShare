-- ============================================================================
-- CampusShare — Server-Side Transactional RPC Functions (003_functions.sql)
-- Replaces PHP API endpoints with secure, atomic PostgreSQL functions.
-- ============================================================================

-- Internal helper: insert a notification cleanly
CREATE OR REPLACE FUNCTION public._create_notification(
  p_user_id BIGINT,
  p_type TEXT,
  p_title TEXT,
  p_message TEXT,
  p_link_url TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.notifications (user_id, type, title, message, link_url)
  VALUES (p_user_id, p_type, LEFT(p_title, 120), LEFT(p_message, 350), p_link_url);
END;
$$;

-- Internal helper: calculate rental pricing identically to original PHP logic
CREATE OR REPLACE FUNCTION public._calc_rental_amounts(
  p_price_hour NUMERIC,
  p_price_day NUMERIC,
  p_deposit NUMERIC,
  p_extra NUMERIC,
  p_start TIMESTAMPTZ,
  p_end TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_hours NUMERIC;
  v_billable INT;
  v_rent NUMERIC(10,2);
  v_label TEXT;
  v_dep NUMERIC(10,2) := ROUND(COALESCE(p_deposit, 0), 2);
  v_ext NUMERIC(10,2) := ROUND(COALESCE(p_extra, 0), 2);
BEGIN
  IF p_end <= p_start THEN
    RAISE EXCEPTION 'Return time must be after pickup time.';
  END IF;

  v_hours := EXTRACT(EPOCH FROM (p_end - p_start)) / 3600.0;

  IF v_hours < 24 AND p_price_hour IS NOT NULL AND p_price_hour > 0 THEN
    v_billable := CEIL(v_hours)::INT;
    v_rent := ROUND(v_billable * p_price_hour, 2);
    v_label := v_billable || ' hr' || CASE WHEN v_billable > 1 THEN 's' ELSE '' END;
  ELSE
    v_billable := GREATEST(1, CEIL(v_hours / 24.0)::INT);
    v_rent := ROUND(v_billable * p_price_day, 2);
    v_label := v_billable || ' day' || CASE WHEN v_billable > 1 THEN 's' ELSE '' END;
  END IF;

  RETURN jsonb_build_object(
    'duration_label', v_label,
    'rent_amount', v_rent,
    'deposit_amount', v_dep,
    'extra_charges', v_ext,
    'total_amount', ROUND(v_rent + v_dep + v_ext, 2)
  );
END;
$$;

-- 1. Check registration availability (USN & Email) before auth.signUp
CREATE OR REPLACE FUNCTION public.check_registration_available(p_email TEXT, p_usn TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email_taken BOOLEAN;
  v_usn_taken BOOLEAN;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.users WHERE LOWER(email) = LOWER(TRIM(p_email))) INTO v_email_taken;
  SELECT EXISTS (SELECT 1 FROM public.users WHERE UPPER(usn) = UPPER(TRIM(p_usn))) INTO v_usn_taken;
  RETURN jsonb_build_object('email_taken', v_email_taken, 'usn_taken', v_usn_taken);
END;
$$;

-- 2. Attach student ID verification record right after registration
CREATE OR REPLACE FUNCTION public.attach_student_verification(p_auth_user_id UUID, p_id_card_path TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_app_user_id BIGINT;
  v_created_at TIMESTAMPTZ;
BEGIN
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

  IF NOT EXISTS (SELECT 1 FROM public.student_verifications WHERE user_id = v_app_user_id) THEN
    INSERT INTO public.student_verifications (user_id, id_card_path, review_status)
    VALUES (v_app_user_id, p_id_card_path, 'Pending');
  END IF;
END;
$$;

-- 3. Current session user data (replaces backend/auth/me.php)
CREATE OR REPLACE FUNCTION public.get_my_session_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user JSONB;
  v_uid BIGINT;
  v_admin_notes TEXT;
  v_unread_notif INT;
  v_unread_msg INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT id INTO v_uid FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT admin_notes INTO v_admin_notes
  FROM public.student_verifications
  WHERE user_id = v_uid
  ORDER BY id DESC
  LIMIT 1;

  SELECT to_jsonb(u) || jsonb_build_object('admin_notes', v_admin_notes)
  INTO v_user
  FROM (
    SELECT id, auth_user_id, full_name, usn, email, mobile, department, semester,
           role, verification_status, is_blocked, rating_avg, rating_count, created_at
    FROM public.users WHERE id = v_uid
  ) u;

  SELECT COUNT(*)::INT INTO v_unread_notif
  FROM public.notifications WHERE user_id = v_uid AND is_read = FALSE;

  SELECT COUNT(*)::INT INTO v_unread_msg
  FROM public.messages WHERE receiver_id = v_uid AND is_read = FALSE;

  RETURN jsonb_build_object(
    'user', v_user,
    'unread_notifications', v_unread_notif,
    'unread_messages', v_unread_msg
  );
END;
$$;

-- 4. Profile viewer (protects email/mobile when viewing another student)
CREATE OR REPLACE FUNCTION public.get_user_profile(p_target_user_id BIGINT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me BIGINT := public.current_app_user_id();
  v_target BIGINT := COALESCE(p_target_user_id, v_me);
  v_is_self BOOLEAN;
  v_profile JSONB;
  v_listings JSONB;
  v_reviews JSONB;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  v_is_self := (v_target = v_me);

  IF v_is_self THEN
    SELECT to_jsonb(u) INTO v_profile
    FROM (
      SELECT id, full_name, usn, email, mobile, department, semester, role,
             verification_status, rating_avg, rating_count, created_at
      FROM public.users WHERE id = v_target
    ) u;
  ELSE
    SELECT to_jsonb(u) INTO v_profile
    FROM (
      SELECT id, full_name, usn, department, semester, role,
             verification_status, rating_avg, rating_count, created_at
      FROM public.users WHERE id = v_target
    ) u;
  END IF;

  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'User not found.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_listings
  FROM (
    SELECT i.*, c.name AS category_name,
           (SELECT image_path FROM public.item_images img WHERE img.item_id = i.id ORDER BY img.is_primary DESC, img.id ASC LIMIT 1) AS primary_image
    FROM public.items i
    JOIN public.categories c ON c.id = i.category_id
    WHERE i.owner_id = v_target AND i.status = 'Available'
    ORDER BY i.created_at DESC
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_reviews
  FROM (
    SELECT r.*, u.full_name AS reviewer_name, i.name AS item_name
    FROM public.reviews r
    JOIN public.users u ON u.id = r.reviewer_id
    JOIN public.items i ON i.id = r.item_id
    WHERE r.reviewee_id = v_target
    ORDER BY r.created_at DESC
    LIMIT 20
  ) t;

  RETURN jsonb_build_object(
    'profile', v_profile,
    'is_self', v_is_self,
    'listings', v_listings,
    'reviews', v_reviews
  );
END;
$$;

-- 5. Item details (returns booked_slots without leaking borrower identities)
CREATE OR REPLACE FUNCTION public.get_item_details(p_item_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me BIGINT := public.current_app_user_id();
  v_item JSONB;
  v_owner_id BIGINT;
  v_images JSONB;
  v_avail JSONB;
  v_booked JSONB;
  v_reviews JSONB;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  SELECT i.owner_id,
         to_jsonb(i) || jsonb_build_object(
           'category_name', c.name,
           'owner_name', u.full_name,
           'owner_department', u.department,
           'owner_semester', u.semester,
           'owner_verified', u.verification_status,
           'owner_rating', u.rating_avg,
           'owner_rating_count', u.rating_count
         )
  INTO v_owner_id, v_item
  FROM public.items i
  JOIN public.categories c ON c.id = i.category_id
  JOIN public.users u ON u.id = i.owner_id
  WHERE i.id = p_item_id AND i.status <> 'Removed'
  LIMIT 1;

  IF v_item IS NULL THEN
    RAISE EXCEPTION 'Item not found.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_images
  FROM (
    SELECT id, image_path, is_primary
    FROM public.item_images WHERE item_id = p_item_id ORDER BY is_primary DESC, id ASC
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_avail
  FROM (
    SELECT id, available_from, available_to, notes
    FROM public.item_availability WHERE item_id = p_item_id ORDER BY available_from ASC
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_booked
  FROM (
    SELECT start_time, end_time, status
    FROM public.bookings
    WHERE item_id = p_item_id
      AND status IN ('Confirmed', 'Active', 'Extension Requested')
      AND end_time >= NOW()
    ORDER BY start_time ASC
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_reviews
  FROM (
    SELECT r.*, u.full_name AS reviewer_name
    FROM public.reviews r
    JOIN public.users u ON u.id = r.reviewer_id
    WHERE r.item_id = p_item_id
    ORDER BY r.created_at DESC
    LIMIT 20
  ) t;

  RETURN jsonb_build_object(
    'item', v_item,
    'images', v_images,
    'availability', v_avail,
    'booked_slots', v_booked,
    'reviews', v_reviews,
    'is_owner', (v_owner_id = v_me)
  );
END;
$$;

-- 6. Create booking with overlap protection & server-side pricing
CREATE OR REPLACE FUNCTION public.create_booking(
  p_item_id BIGINT,
  p_start_time TIMESTAMPTZ,
  p_end_time TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_item public.items%ROWTYPE;
  v_calc JSONB;
  v_booking_id BIGINT;
BEGIN
  SELECT * INTO v_me FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
  IF v_me.id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;
  IF v_me.is_blocked THEN
    RAISE EXCEPTION 'Your account has been blocked by the administrator.';
  END IF;
  IF v_me.role <> 'admin' AND v_me.verification_status <> 'Verified' THEN
    RAISE EXCEPTION 'Only verified students can book items. Please wait for admin verification.';
  END IF;

  IF p_end_time <= p_start_time THEN
    RAISE EXCEPTION 'Return time must be after pickup time.';
  END IF;
  IF p_start_time < NOW() - INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'Pickup time cannot be in the past.';
  END IF;

  SELECT * INTO v_item FROM public.items WHERE id = p_item_id AND status = 'Available' FOR UPDATE;
  IF v_item.id IS NULL THEN
    RAISE EXCEPTION 'This item is currently unavailable.';
  END IF;
  IF v_item.owner_id = v_me.id THEN
    RAISE EXCEPTION 'You cannot book your own item.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = p_item_id
      AND status IN ('Confirmed', 'Active', 'Extension Requested')
      AND start_time < p_end_time
      AND end_time > p_start_time
  ) THEN
    RAISE EXCEPTION 'This item is already booked for those dates. Try another time.';
  END IF;

  v_calc := public._calc_rental_amounts(
    v_item.price_per_hour, v_item.price_per_day, v_item.deposit_amount, v_item.extra_charges,
    p_start_time, p_end_time
  );

  INSERT INTO public.bookings (
    item_id, borrower_id, owner_id, start_time, end_time,
    rent_amount, deposit_amount, extra_charges, total_amount, status
  )
  VALUES (
    p_item_id, v_me.id, v_item.owner_id, p_start_time, p_end_time,
    (v_calc->>'rent_amount')::NUMERIC,
    (v_calc->>'deposit_amount')::NUMERIC,
    (v_calc->>'extra_charges')::NUMERIC,
    (v_calc->>'total_amount')::NUMERIC,
    'Requested'
  )
  RETURNING id INTO v_booking_id;

  PERFORM public._create_notification(
    v_item.owner_id,
    'booking_request',
    'New Booking Request',
    v_me.full_name || ' requested to rent "' || v_item.name || '" (' || (v_calc->>'duration_label') || ').',
    'booking-details.html?id=' || v_booking_id
  );

  RETURN jsonb_build_object('booking_id', v_booking_id, 'amounts', v_calc);
END;
$$;

-- 7. Owner responds to booking or extension request
CREATE OR REPLACE FUNCTION public.respond_booking(p_booking_id BIGINT, p_action TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
  v_new_status TEXT;
  v_extra NUMERIC(10,2);
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can perform this action.';
  END IF;

  IF p_action NOT IN ('approve', 'reject', 'approve_extension', 'reject_extension') THEN
    RAISE EXCEPTION 'Invalid booking action.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;
  IF v_b.owner_id <> v_me_id THEN
    RAISE EXCEPTION 'Only the item owner can respond to this booking.';
  END IF;

  IF p_action IN ('approve', 'reject') THEN
    IF v_b.status <> 'Requested' THEN
      RAISE EXCEPTION 'Only Requested bookings can be approved or rejected.';
    END IF;
    v_new_status := CASE WHEN p_action = 'approve' THEN 'Approved' ELSE 'Rejected' END;
    UPDATE public.bookings SET status = v_new_status WHERE id = p_booking_id;

    PERFORM public._create_notification(
      v_b.borrower_id,
      'booking_' || LOWER(v_new_status),
      'Booking ' || v_new_status,
      CASE WHEN p_action = 'approve'
        THEN 'Your booking for "' || v_item_name || '" was approved! Complete payment to confirm.'
        ELSE 'Your booking request for "' || v_item_name || '" was declined by the owner.'
      END,
      CASE WHEN p_action = 'approve'
        THEN 'checkout.html?booking_id=' || p_booking_id
        ELSE 'booking-details.html?id=' || p_booking_id
      END
    );

    RETURN jsonb_build_object('status', v_new_status, 'message', 'Booking ' || LOWER(v_new_status) || '.');
  END IF;

  IF v_b.status <> 'Extension Requested' OR v_b.requested_end_time IS NULL THEN
    RAISE EXCEPTION 'No pending extension request on this booking.';
  END IF;

  IF p_action = 'approve_extension' THEN
    v_extra := COALESCE(v_b.extension_rent, 0);
    UPDATE public.bookings
    SET status = 'Active',
        end_time = v_b.requested_end_time,
        rent_amount = rent_amount + v_extra,
        total_amount = total_amount + v_extra,
        requested_end_time = NULL,
        extension_rent = NULL
    WHERE id = p_booking_id;

    PERFORM public._create_notification(
      v_b.borrower_id,
      'extension_approved',
      'Extension Approved',
      'Your return time extension for "' || v_item_name || '" was approved.',
      'booking-details.html?id=' || p_booking_id
    );
    RETURN jsonb_build_object('status', 'Active', 'message', 'Extension approved.');
  ELSE
    UPDATE public.bookings
    SET status = 'Active', requested_end_time = NULL, extension_rent = NULL
    WHERE id = p_booking_id;

    PERFORM public._create_notification(
      v_b.borrower_id,
      'extension_rejected',
      'Extension Declined',
      'Your extension request for "' || v_item_name || '" was declined. Please return on the original schedule.',
      'booking-details.html?id=' || p_booking_id
    );
    RETURN jsonb_build_object('status', 'Active', 'message', 'Extension declined.');
  END IF;
END;
$$;

-- 8. Borrower requests booking extension
CREATE OR REPLACE FUNCTION public.extend_booking(p_booking_id BIGINT, p_new_end_time TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_b public.bookings%ROWTYPE;
  v_item public.items%ROWTYPE;
  v_calc JSONB;
  v_extra NUMERIC(10,2);
BEGIN
  SELECT * INTO v_me FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
  IF v_me.id IS NULL OR NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can request extensions.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  IF v_b.borrower_id <> v_me.id THEN
    RAISE EXCEPTION 'Only the borrower can request an extension.';
  END IF;
  IF v_b.status <> 'Active' THEN
    RAISE EXCEPTION 'Extensions can only be requested for Active rentals.';
  END IF;
  IF p_new_end_time <= v_b.end_time THEN
    RAISE EXCEPTION 'New return time must be after the current return time.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = v_b.item_id
      AND id <> p_booking_id
      AND status IN ('Confirmed', 'Active', 'Extension Requested')
      AND start_time < p_new_end_time
      AND end_time > v_b.end_time
  ) THEN
    RAISE EXCEPTION 'Cannot extend: another confirmed booking overlaps with those dates.';
  END IF;

  SELECT * INTO v_item FROM public.items WHERE id = v_b.item_id;
  v_calc := public._calc_rental_amounts(v_item.price_per_hour, v_item.price_per_day, 0, 0, v_b.end_time, p_new_end_time);
  v_extra := (v_calc->>'rent_amount')::NUMERIC;

  UPDATE public.bookings
  SET status = 'Extension Requested',
      requested_end_time = p_new_end_time,
      extension_rent = v_extra
  WHERE id = p_booking_id;

  PERFORM public._create_notification(
    v_b.owner_id,
    'extension_requested',
    'Extension Requested',
    v_me.full_name || ' requested to extend "' || v_item.name || '".',
    'booking-details.html?id=' || p_booking_id
  );

  RETURN jsonb_build_object('extension_rent', v_extra, 'message', 'Extension request sent to owner.');
END;
$$;

-- 9. Cancel booking + automatic simulated refund if Paid
CREATE OR REPLACE FUNCTION public.cancel_booking(p_booking_id BIGINT, p_reason TEXT DEFAULT 'Cancelled by user')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
  v_pay RECORD;
  v_other_id BIGINT;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can cancel bookings.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;
  IF v_b.borrower_id <> v_me_id AND v_b.owner_id <> v_me_id AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'You are not allowed to cancel this booking.';
  END IF;
  IF v_b.status NOT IN ('Requested', 'Approved', 'Confirmed') THEN
    RAISE EXCEPTION 'Bookings cannot be cancelled after pickup handover has started.';
  END IF;

  UPDATE public.bookings
  SET status = 'Cancelled',
      cancellation_reason = LEFT(COALESCE(NULLIF(TRIM(p_reason), ''), 'Cancelled by user'), 300)
  WHERE id = p_booking_id;

  SELECT id, amount INTO v_pay
  FROM public.payments
  WHERE booking_id = p_booking_id AND status = 'Paid'
  LIMIT 1;

  IF v_pay.id IS NOT NULL THEN
    UPDATE public.payments
    SET status = 'Refunded',
        refund_amount = v_pay.amount,
        refund_ref = 'REF_' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 10))
    WHERE id = v_pay.id;
  END IF;

  v_other_id := CASE WHEN v_b.borrower_id = v_me_id THEN v_b.owner_id ELSE v_b.borrower_id END;
  PERFORM public._create_notification(
    v_other_id,
    'booking_cancelled',
    'Booking Cancelled',
    'Booking #' || p_booking_id || ' for "' || v_item_name || '" was cancelled.',
    'booking-details.html?id=' || p_booking_id
  );

  RETURN jsonb_build_object('message', 'Booking cancelled successfully.');
END;
$$;

-- 10. Initialize simulated checkout
CREATE OR REPLACE FUNCTION public.init_checkout(p_booking_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_tx_ref TEXT;
  v_payment_id BIGINT;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can pay for bookings.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id LIMIT 1;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  IF v_b.borrower_id <> v_me_id THEN
    RAISE EXCEPTION 'Only the borrower can pay for this booking.';
  END IF;
  IF v_b.status <> 'Approved' THEN
    RAISE EXCEPTION 'This booking is not ready for payment (status: %).', v_b.status;
  END IF;

  v_tx_ref := 'TXN_' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 12));

  INSERT INTO public.payments (
    booking_id, payer_id, amount, rent_component, deposit_component,
    extra_component, payment_mode, transaction_ref, status
  )
  VALUES (
    p_booking_id, v_me_id, v_b.total_amount, v_b.rent_amount, v_b.deposit_amount,
    v_b.extra_charges, 'simulated', v_tx_ref, 'Pending'
  )
  RETURNING id INTO v_payment_id;

  RETURN jsonb_build_object(
    'payment_id', v_payment_id,
    'transaction_ref', v_tx_ref,
    'payment_mode', 'simulated',
    'is_simulated', TRUE,
    'breakdown', jsonb_build_object(
      'rent_amount', v_b.rent_amount,
      'deposit_amount', v_b.deposit_amount,
      'extra_charges', v_b.extra_charges,
      'total_amount', v_b.total_amount
    )
  );
END;
$$;

-- 11. Verify payment server-side & confirm booking
CREATE OR REPLACE FUNCTION public.verify_payment(p_payment_id BIGINT, p_simulate_result TEXT DEFAULT 'success')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_p public.payments%ROWTYPE;
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
BEGIN
  SELECT * INTO v_me FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
  IF v_me.id IS NULL OR NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Unauthorized payment verification.';
  END IF;

  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;
  IF v_p.payer_id <> v_me.id THEN
    RAISE EXCEPTION 'Unauthorized payment verification.';
  END IF;
  IF v_p.status = 'Paid' THEN
    RETURN jsonb_build_object('booking_id', v_p.booking_id, 'transaction_ref', v_p.transaction_ref, 'message', 'Payment already verified.');
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = v_p.booking_id FOR UPDATE;
  IF v_b.id IS NULL OR v_b.status <> 'Approved' THEN
    RAISE EXCEPTION 'Booking is no longer in Approved state.';
  END IF;
  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;

  IF v_p.payment_mode = 'simulated' AND p_simulate_result = 'fail' THEN
    UPDATE public.payments SET status = 'Failed' WHERE id = p_payment_id;
    RETURN jsonb_build_object(
      'failed', TRUE,
      'message', 'Payment failed. No money was charged and booking remains unconfirmed. Please try again.'
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = v_b.item_id
      AND id <> v_b.id
      AND status IN ('Confirmed', 'Active', 'Extension Requested')
      AND start_time < v_b.end_time
      AND end_time > v_b.start_time
  ) THEN
    UPDATE public.payments SET status = 'Failed' WHERE id = p_payment_id;
    RETURN jsonb_build_object(
      'failed', TRUE,
      'conflict', TRUE,
      'message', 'Another student just confirmed this item for overlapping dates.'
    );
  END IF;

  UPDATE public.payments SET status = 'Paid' WHERE id = p_payment_id;
  UPDATE public.bookings SET status = 'Confirmed' WHERE id = v_b.id;
  UPDATE public.items SET rental_count = rental_count + 1 WHERE id = v_b.item_id;

  PERFORM public._create_notification(
    v_b.owner_id,
    'payment_success',
    'Booking Confirmed & Paid',
    v_me.full_name || ' completed payment for "' || v_item_name || '". Coordinate campus pickup!',
    'booking-details.html?id=' || v_b.id
  );
  PERFORM public._create_notification(
    v_b.borrower_id,
    'payment_success',
    'Payment Confirmed',
    'Your booking for "' || v_item_name || '" is Confirmed. Meet on campus for OTP handover.',
    'booking-details.html?id=' || v_b.id
  );

  RETURN jsonb_build_object(
    'failed', FALSE,
    'booking_id', v_b.id,
    'transaction_ref', v_p.transaction_ref,
    'message', 'Payment verified and booking confirmed!'
  );
END;
$$;

-- 12. Full booking details (with phone privacy & role-scoped OTP visibility)
CREATE OR REPLACE FUNCTION public.get_booking_details(p_booking_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_is_admin BOOLEAN := public.is_admin();
  v_b RECORD;
  v_is_borrower BOOLEAN;
  v_is_owner BOOLEAN;
  v_show_phones BOOLEAN;
  v_booking_json JSONB;
  v_payment JSONB;
  v_hr public.handover_records%ROWTYPE;
  v_handover_json JSONB := NULL;
  v_photos JSONB := '[]'::jsonb;
  v_has_reviewed BOOLEAN;
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  SELECT b.*, i.name AS item_name, i.pickup_location, i.item_condition,
         (SELECT image_path FROM public.item_images img WHERE img.item_id = i.id ORDER BY img.is_primary DESC, img.id ASC LIMIT 1) AS item_image,
         bo.full_name AS borrower_name, bo.department AS borrower_department, bo.mobile AS borrower_mobile,
         ow.full_name AS owner_name, ow.department AS owner_department, ow.mobile AS owner_mobile
  INTO v_b
  FROM public.bookings b
  JOIN public.items i ON i.id = b.item_id
  JOIN public.users bo ON bo.id = b.borrower_id
  JOIN public.users ow ON ow.id = b.owner_id
  WHERE b.id = p_booking_id
  LIMIT 1;

  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;

  v_is_borrower := (v_b.borrower_id = v_me_id);
  v_is_owner := (v_b.owner_id = v_me_id);

  IF NOT v_is_borrower AND NOT v_is_owner AND NOT v_is_admin THEN
    RAISE EXCEPTION 'You are not authorized to view this booking.';
  END IF;

  v_show_phones := v_b.status IN ('Approved', 'Confirmed', 'Active', 'Extension Requested', 'Completed');
  v_booking_json := to_jsonb(v_b);
  IF NOT v_show_phones THEN
    v_booking_json := v_booking_json || jsonb_build_object('borrower_mobile', NULL, 'owner_mobile', NULL);
  END IF;

  SELECT to_jsonb(p) INTO v_payment
  FROM public.payments p WHERE p.booking_id = p_booking_id ORDER BY p.id DESC LIMIT 1;

  SELECT * INTO v_hr FROM public.handover_records WHERE booking_id = p_booking_id LIMIT 1;
  IF v_hr.id IS NOT NULL THEN
    v_handover_json := to_jsonb(v_hr);
    -- Only owner sees pickup_otp; only borrower sees return_otp
    IF NOT v_is_owner AND NOT v_is_admin THEN
      v_handover_json := v_handover_json || jsonb_build_object('pickup_otp', NULL);
    END IF;
    IF NOT v_is_borrower AND NOT v_is_admin THEN
      v_handover_json := v_handover_json || jsonb_build_object('return_otp', NULL);
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(cp)), '[]'::jsonb) INTO v_photos
    FROM (
      SELECT * FROM public.condition_photos WHERE handover_id = v_hr.id ORDER BY created_at ASC
    ) cp;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.reviews WHERE booking_id = p_booking_id AND reviewer_id = v_me_id
  ) INTO v_has_reviewed;

  RETURN jsonb_build_object(
    'booking', v_booking_json,
    'payment', v_payment,
    'handover', v_handover_json,
    'condition_photos', v_photos,
    'is_borrower', v_is_borrower,
    'is_owner', v_is_owner,
    'has_reviewed', v_has_reviewed
  );
END;
$$;

-- 13. Generate 6-digit pickup or return OTP
CREATE OR REPLACE FUNCTION public.generate_handover_otp(p_booking_id BIGINT, p_stage TEXT DEFAULT 'pickup')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_otp TEXT;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can generate handover OTPs.';
  END IF;
  IF p_stage NOT IN ('pickup', 'return') THEN
    RAISE EXCEPTION 'Invalid handover stage.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id LIMIT 1;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  IF v_b.owner_id <> v_me_id AND v_b.borrower_id <> v_me_id THEN
    RAISE EXCEPTION 'Unauthorized.';
  END IF;

  IF p_stage = 'pickup' AND v_b.status <> 'Confirmed' THEN
    RAISE EXCEPTION 'Pickup OTP is only generated for Confirmed bookings.';
  END IF;
  IF p_stage = 'return' AND v_b.status NOT IN ('Active', 'Extension Requested') THEN
    RAISE EXCEPTION 'Return OTP is only generated for Active rentals.';
  END IF;

  v_otp := LPAD((FLOOR(RANDOM() * 900000 + 100000)::INT)::TEXT, 6, '0');

  INSERT INTO public.handover_records (booking_id, pickup_otp, return_otp)
  VALUES (
    p_booking_id,
    CASE WHEN p_stage = 'pickup' THEN v_otp ELSE NULL END,
    CASE WHEN p_stage = 'return' THEN v_otp ELSE NULL END
  )
  ON CONFLICT (booking_id) DO UPDATE SET
    pickup_otp = CASE WHEN p_stage = 'pickup' THEN v_otp ELSE public.handover_records.pickup_otp END,
    return_otp = CASE WHEN p_stage = 'return' THEN v_otp ELSE public.handover_records.return_otp END;

  RETURN jsonb_build_object('otp', v_otp, 'stage', p_stage);
END;
$$;

-- 14. Confirm campus pickup with OTP & optional condition photo
CREATE OR REPLACE FUNCTION public.confirm_pickup(
  p_booking_id BIGINT,
  p_otp TEXT,
  p_photo_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
  v_hr public.handover_records%ROWTYPE;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can confirm pickup.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;
  IF v_b.borrower_id <> v_me_id AND v_b.owner_id <> v_me_id THEN
    RAISE EXCEPTION 'Unauthorized.';
  END IF;
  IF v_b.status <> 'Confirmed' THEN
    RAISE EXCEPTION 'Booking must be Confirmed before pickup handover.';
  END IF;

  SELECT * INTO v_hr FROM public.handover_records WHERE booking_id = p_booking_id FOR UPDATE;
  IF v_hr.id IS NULL OR v_hr.pickup_otp IS NULL OR v_hr.pickup_otp <> TRIM(p_otp) THEN
    RAISE EXCEPTION 'Invalid handover OTP. Please check with the owner and try again.';
  END IF;

  IF p_photo_path IS NOT NULL AND TRIM(p_photo_path) <> '' THEN
    INSERT INTO public.condition_photos (handover_id, uploaded_by, stage, photo_path)
    VALUES (v_hr.id, v_me_id, 'pickup', TRIM(p_photo_path));
  END IF;

  UPDATE public.handover_records
  SET pickup_owner_confirmed = TRUE,
      pickup_borrower_confirmed = TRUE,
      pickup_confirmed_at = NOW()
  WHERE id = v_hr.id;

  UPDATE public.bookings SET status = 'Active' WHERE id = p_booking_id;

  PERFORM public._create_notification(
    v_b.owner_id,
    'pickup_confirmed',
    'Handover Confirmed — Rental Active',
    'Pickup OTP verified for "' || v_item_name || '". Rental is now Active.',
    'booking-details.html?id=' || p_booking_id
  );
  PERFORM public._create_notification(
    v_b.borrower_id,
    'pickup_confirmed',
    'Pickup Confirmed — Return Reminder',
    'You picked up "' || v_item_name || '". Please return it on schedule.',
    'booking-details.html?id=' || p_booking_id
  );

  RETURN jsonb_build_object('message', 'Pickup handover confirmed! Rental is now Active.');
END;
$$;

-- 15. Confirm campus return with OTP, condition check, and deposit refund
CREATE OR REPLACE FUNCTION public.confirm_return(
  p_booking_id BIGINT,
  p_otp TEXT,
  p_condition_ok BOOLEAN DEFAULT TRUE,
  p_return_notes TEXT DEFAULT NULL,
  p_photo_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
  v_hr public.handover_records%ROWTYPE;
  v_pay RECORD;
  v_new_pay_status TEXT;
  v_refund_msg TEXT := 'Deposit held pending dispute review.';
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can confirm return.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;
  IF v_b.owner_id <> v_me_id THEN
    RAISE EXCEPTION 'Only the item owner can confirm the return condition.';
  END IF;
  IF v_b.status NOT IN ('Active', 'Extension Requested') THEN
    RAISE EXCEPTION 'Only Active bookings can be marked returned.';
  END IF;

  SELECT * INTO v_hr FROM public.handover_records WHERE booking_id = p_booking_id FOR UPDATE;
  IF v_hr.id IS NULL OR v_hr.return_otp IS NULL OR v_hr.return_otp <> TRIM(p_otp) THEN
    RAISE EXCEPTION 'Invalid return OTP. Please verify the code with the borrower.';
  END IF;

  IF p_photo_path IS NOT NULL AND TRIM(p_photo_path) <> '' THEN
    INSERT INTO public.condition_photos (handover_id, uploaded_by, stage, photo_path)
    VALUES (v_hr.id, v_me_id, 'return', TRIM(p_photo_path));
  END IF;

  UPDATE public.handover_records
  SET return_owner_confirmed = TRUE,
      return_borrower_confirmed = TRUE,
      return_condition_ok = p_condition_ok,
      return_notes = NULLIF(LEFT(TRIM(COALESCE(p_return_notes, '')), 500), ''),
      return_confirmed_at = NOW()
  WHERE id = v_hr.id;

  UPDATE public.bookings SET status = 'Completed' WHERE id = p_booking_id;

  IF v_b.request_offer_id IS NOT NULL THEN
    UPDATE public.required_item_requests r
    SET status = 'Fulfilled'
    FROM public.request_offers ro
    WHERE ro.id = v_b.request_offer_id AND ro.request_id = r.id;
  END IF;

  IF p_condition_ok THEN
    SELECT id, deposit_component, amount INTO v_pay
    FROM public.payments
    WHERE booking_id = p_booking_id AND status = 'Paid'
    LIMIT 1;

    IF v_pay.id IS NOT NULL THEN
      IF v_pay.deposit_component > 0 THEN
        v_new_pay_status := CASE WHEN v_pay.deposit_component < v_pay.amount THEN 'Partially Refunded' ELSE 'Refunded' END;
        UPDATE public.payments
        SET status = v_new_pay_status,
            refund_amount = v_pay.deposit_component,
            refund_ref = 'REF_' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 10))
        WHERE id = v_pay.id;
        v_refund_msg := 'Security deposit of ₹' || ROUND(v_pay.deposit_component)::TEXT || ' has been released for refund.';
      ELSE
        v_refund_msg := 'Rental completed.';
      END IF;
    ELSE
      v_refund_msg := 'Rental completed.';
    END IF;
  END IF;

  PERFORM public._create_notification(
    v_b.borrower_id,
    'return_confirmed',
    'Return Confirmed — Rental Completed',
    'Owner confirmed return of "' || v_item_name || '". ' || v_refund_msg || ' Leave a review!',
    'booking-details.html?id=' || p_booking_id
  );

  RETURN jsonb_build_object('message', 'Return confirmed and booking marked Completed! ' || v_refund_msg);
END;
$$;

-- 16. Send offer on Required Item Request
CREATE OR REPLACE FUNCTION public.respond_to_request(
  p_request_id BIGINT,
  p_offered_item_name TEXT,
  p_offered_price NUMERIC,
  p_price_unit TEXT,
  p_deposit_amount NUMERIC,
  p_available_from TIMESTAMPTZ,
  p_available_to TIMESTAMPTZ,
  p_message TEXT DEFAULT NULL,
  p_item_id BIGINT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_req public.required_item_requests%ROWTYPE;
  v_offer_id BIGINT;
BEGIN
  SELECT * INTO v_me FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
  IF v_me.id IS NULL OR NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can send offers.';
  END IF;

  IF p_available_to <= p_available_from THEN
    RAISE EXCEPTION 'Available-to time must be after available-from time.';
  END IF;

  SELECT * INTO v_req FROM public.required_item_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Request not found.';
  END IF;
  IF v_req.requester_id = v_me.id THEN
    RAISE EXCEPTION 'You cannot respond to your own request.';
  END IF;
  IF v_req.status NOT IN ('Open', 'Offers Received') THEN
    RAISE EXCEPTION 'This request is no longer accepting offers.';
  END IF;

  INSERT INTO public.request_offers (
    request_id, owner_id, item_id, offered_item_name, offered_price,
    price_unit, deposit_amount, available_from, available_to, message, status
  )
  VALUES (
    p_request_id, v_me.id, p_item_id, LEFT(TRIM(p_offered_item_name), 150),
    ROUND(p_offered_price, 2),
    CASE WHEN p_price_unit IN ('hour', 'day') THEN p_price_unit ELSE 'day' END,
    ROUND(COALESCE(p_deposit_amount, 0), 2),
    p_available_from, p_available_to,
    NULLIF(LEFT(TRIM(COALESCE(p_message, '')), 500), ''),
    'Pending'
  )
  RETURNING id INTO v_offer_id;

  IF v_req.status = 'Open' THEN
    UPDATE public.required_item_requests SET status = 'Offers Received' WHERE id = p_request_id;
  END IF;

  PERFORM public._create_notification(
    v_req.requester_id,
    'offer_received',
    'New Offer Received',
    v_me.full_name || ' offered "' || TRIM(p_offered_item_name) || '" at ₹' || ROUND(p_offered_price)::TEXT || '/' || p_price_unit || '.',
    'request-details.html?id=' || p_request_id
  );

  RETURN jsonb_build_object('offer_id', v_offer_id, 'message', 'Offer sent to the requester!');
END;
$$;

-- 17. Accept or reject an offer on Required Item Request
CREATE OR REPLACE FUNCTION public.accept_request_offer(p_offer_id BIGINT, p_action TEXT DEFAULT 'accept')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_offer RECORD;
  v_item_id BIGINT;
  v_cat_id BIGINT;
  v_price_hour NUMERIC(10,2);
  v_price_day NUMERIC(10,2);
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
  v_rent NUMERIC(10,2);
  v_deposit NUMERIC(10,2);
  v_total NUMERIC(10,2);
  v_booking_id BIGINT;
BEGIN
  SELECT * INTO v_me FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
  IF v_me.id IS NULL OR NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can process offers.';
  END IF;
  IF p_action NOT IN ('accept', 'reject') THEN
    RAISE EXCEPTION 'Invalid offer action.';
  END IF;

  SELECT ro.*, r.requester_id, r.item_name AS req_item_name, r.category_id, r.description AS req_desc,
         r.required_date, r.duration_value, r.duration_unit, r.pickup_location, r.status AS req_status
  INTO v_offer
  FROM public.request_offers ro
  JOIN public.required_item_requests r ON r.id = ro.request_id
  WHERE ro.id = p_offer_id
  FOR UPDATE OF ro;

  IF v_offer.id IS NULL THEN
    RAISE EXCEPTION 'Offer not found.';
  END IF;
  IF v_offer.requester_id <> v_me.id THEN
    RAISE EXCEPTION 'Only the requester can accept or reject offers.';
  END IF;
  IF v_offer.status <> 'Pending' THEN
    RAISE EXCEPTION 'This offer has already been processed.';
  END IF;

  IF p_action = 'reject' THEN
    UPDATE public.request_offers SET status = 'Rejected' WHERE id = p_offer_id;
    PERFORM public._create_notification(
      v_offer.owner_id,
      'offer_rejected',
      'Offer Declined',
      v_me.full_name || ' declined your offer for "' || v_offer.req_item_name || '".',
      'request-details.html?id=' || v_offer.request_id
    );
    RETURN jsonb_build_object('message', 'Offer rejected.');
  END IF;

  IF v_offer.req_status NOT IN ('Open', 'Offers Received') THEN
    RAISE EXCEPTION 'An offer has already been accepted for this request.';
  END IF;

  UPDATE public.request_offers SET status = 'Accepted' WHERE id = p_offer_id;
  UPDATE public.request_offers SET status = 'Rejected' WHERE request_id = v_offer.request_id AND id <> p_offer_id;
  UPDATE public.required_item_requests SET status = 'Accepted' WHERE id = v_offer.request_id;

  v_item_id := COALESCE(v_offer.item_id, 0);
  IF v_item_id <= 0 THEN
    v_cat_id := COALESCE(v_offer.category_id, 5);
    v_price_hour := CASE WHEN v_offer.price_unit = 'hour' THEN v_offer.offered_price ELSE NULL END;
    v_price_day := CASE WHEN v_offer.price_unit = 'day' THEN v_offer.offered_price ELSE ROUND(v_offer.offered_price * 8, 2) END;

    INSERT INTO public.items (
      owner_id, category_id, name, description, item_condition,
      price_per_hour, price_per_day, deposit_amount, pickup_location, status
    )
    VALUES (
      v_offer.owner_id, v_cat_id, v_offer.offered_item_name,
      COALESCE(NULLIF(v_offer.message, ''), v_offer.req_desc),
      'Good', v_price_hour, v_price_day, v_offer.deposit_amount, v_offer.pickup_location, 'Available'
    )
    RETURNING id INTO v_item_id;
  END IF;

  v_start := GREATEST(NOW() + INTERVAL '30 minutes', v_offer.required_date);
  v_end := v_start + CASE
    WHEN v_offer.duration_unit = 'hours' THEN (v_offer.duration_value || ' hours')::INTERVAL
    ELSE (v_offer.duration_value || ' days')::INTERVAL
  END;

  v_rent := ROUND(v_offer.offered_price * v_offer.duration_value, 2);
  v_deposit := ROUND(v_offer.deposit_amount, 2);
  v_total := ROUND(v_rent + v_deposit, 2);

  INSERT INTO public.bookings (
    item_id, borrower_id, owner_id, request_offer_id, start_time, end_time,
    rent_amount, deposit_amount, extra_charges, total_amount, status
  )
  VALUES (
    v_item_id, v_me.id, v_offer.owner_id, p_offer_id, v_start, v_end,
    v_rent, v_deposit, 0.00, v_total, 'Approved'
  )
  RETURNING id INTO v_booking_id;

  PERFORM public._create_notification(
    v_offer.owner_id,
    'offer_accepted',
    'Offer Accepted!',
    v_me.full_name || ' accepted your offer for "' || v_offer.offered_item_name || '". Booking #' || v_booking_id || ' is awaiting borrower payment.',
    'booking-details.html?id=' || v_booking_id
  );

  RETURN jsonb_build_object(
    'booking_id', v_booking_id,
    'message', 'Offer accepted and booking created! Proceed to checkout to confirm.'
  );
END;
$$;

-- 18. Submit verified rental review + recalculate user & item ratings
CREATE OR REPLACE FUNCTION public.submit_review(
  p_booking_id BIGINT,
  p_item_quality INT,
  p_behaviour INT,
  p_timeliness INT,
  p_overall INT,
  p_comment TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_role TEXT;
  v_reviewee_id BIGINT;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can submit reviews.';
  END IF;

  IF p_item_quality NOT BETWEEN 1 AND 5 OR p_behaviour NOT BETWEEN 1 AND 5
     OR p_timeliness NOT BETWEEN 1 AND 5 OR p_overall NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Ratings must be between 1 and 5.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id LIMIT 1;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  IF v_b.status <> 'Completed' THEN
    RAISE EXCEPTION 'Reviews are only allowed after a booking is Completed.';
  END IF;
  IF v_b.borrower_id <> v_me_id AND v_b.owner_id <> v_me_id THEN
    RAISE EXCEPTION 'Unauthorized.';
  END IF;

  v_role := CASE WHEN v_b.borrower_id = v_me_id THEN 'borrower' ELSE 'owner' END;
  v_reviewee_id := CASE WHEN v_b.borrower_id = v_me_id THEN v_b.owner_id ELSE v_b.borrower_id END;

  IF EXISTS (SELECT 1 FROM public.reviews WHERE booking_id = p_booking_id AND reviewer_id = v_me_id) THEN
    RAISE EXCEPTION 'You have already submitted a review for this booking.';
  END IF;

  INSERT INTO public.reviews (
    booking_id, reviewer_id, reviewee_id, item_id, reviewer_role,
    item_quality_rating, behaviour_rating, timeliness_rating, overall_rating, comment
  )
  VALUES (
    p_booking_id, v_me_id, v_reviewee_id, v_b.item_id, v_role,
    p_item_quality, p_behaviour, p_timeliness, p_overall,
    NULLIF(LEFT(TRIM(COALESCE(p_comment, '')), 600), '')
  );

  PERFORM set_config('app.bypass_user_protection', 'true', TRUE);
  UPDATE public.users
  SET rating_avg = (SELECT COALESCE(AVG(overall_rating), 0) FROM public.reviews WHERE reviewee_id = v_reviewee_id),
      rating_count = (SELECT COUNT(*) FROM public.reviews WHERE reviewee_id = v_reviewee_id)
  WHERE id = v_reviewee_id;

  UPDATE public.items
  SET rating_avg = (SELECT COALESCE(AVG(overall_rating), 0) FROM public.reviews WHERE item_id = v_b.item_id AND reviewer_role = 'borrower'),
      rating_count = (SELECT COUNT(*) FROM public.reviews WHERE item_id = v_b.item_id AND reviewer_role = 'borrower')
  WHERE id = v_b.item_id;

  RETURN jsonb_build_object('message', 'Thank you! Your verified rental review has been submitted.');
END;
$$;

-- 19. Chat helpers: send message + notify, and list conversations
CREATE OR REPLACE FUNCTION public.send_chat_message(
  p_receiver_id BIGINT,
  p_message_text TEXT,
  p_item_id BIGINT DEFAULT NULL,
  p_booking_id BIGINT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_text TEXT := LEFT(TRIM(COALESCE(p_message_text, '')), 2000);
  v_msg_id BIGINT;
BEGIN
  SELECT * INTO v_me FROM public.users WHERE auth_user_id = auth.uid() LIMIT 1;
  IF v_me.id IS NULL OR v_me.is_blocked THEN
    RAISE EXCEPTION 'Unauthorized.';
  END IF;
  IF p_receiver_id IS NULL OR p_receiver_id = v_me.id THEN
    RAISE EXCEPTION 'Invalid recipient.';
  END IF;
  IF v_text = '' THEN
    RAISE EXCEPTION 'Message cannot be empty.';
  END IF;

  INSERT INTO public.messages (sender_id, receiver_id, item_id, booking_id, message_text)
  VALUES (v_me.id, p_receiver_id, p_item_id, p_booking_id, v_text)
  RETURNING id INTO v_msg_id;

  PERFORM public._create_notification(
    p_receiver_id,
    'new_message',
    'New Message from ' || v_me.full_name,
    LEFT(v_text, 100),
    'messages.html?user_id=' || v_me.id || CASE WHEN p_item_id IS NOT NULL THEN '&item_id=' || p_item_id ELSE '' END
  );

  RETURN jsonb_build_object('message_id', v_msg_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_conversations()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_rows JSONB;
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.last_message_at DESC), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT u.id AS partner_id,
           u.full_name AS partner_name,
           u.department AS partner_department,
           MAX(m.created_at) AS last_message_at,
           (
             SELECT m2.message_text FROM public.messages m2
             WHERE (m2.sender_id = v_me_id AND m2.receiver_id = u.id)
                OR (m2.sender_id = u.id AND m2.receiver_id = v_me_id)
             ORDER BY m2.created_at DESC LIMIT 1
           ) AS last_message,
           (
             SELECT COUNT(*)::INT FROM public.messages m3
             WHERE m3.sender_id = u.id AND m3.receiver_id = v_me_id AND m3.is_read = FALSE
           ) AS unread_count
    FROM public.messages m
    JOIN public.users u ON u.id = CASE WHEN m.sender_id = v_me_id THEN m.receiver_id ELSE m.sender_id END
    WHERE m.sender_id = v_me_id OR m.receiver_id = v_me_id
    GROUP BY u.id, u.full_name, u.department
  ) t;

  RETURN jsonb_build_object('conversations', v_rows);
END;
$$;

-- ============================================================================
-- Admin RPC Functions (strictly gated by public.is_admin())
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_get_stats()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  RETURN jsonb_build_object(
    'total_users', (SELECT COUNT(*)::INT FROM public.users WHERE role = 'student'),
    'pending_verifications', (SELECT COUNT(*)::INT FROM public.users WHERE role = 'student' AND verification_status = 'Pending'),
    'total_items', (SELECT COUNT(*)::INT FROM public.items WHERE status <> 'Removed'),
    'total_bookings', (SELECT COUNT(*)::INT FROM public.bookings),
    'total_payments_amount', (SELECT COALESCE(SUM(amount), 0)::NUMERIC FROM public.payments WHERE status IN ('Paid', 'Refunded', 'Partially Refunded')),
    'open_requests', (SELECT COUNT(*)::INT FROM public.required_item_requests WHERE status IN ('Open', 'Offers Received')),
    'open_reports', (SELECT COUNT(*)::INT FROM public.reports WHERE status = 'Open')
  );
END;
$$;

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
    SELECT sv.*, u.full_name, u.usn, u.email, u.mobile, u.department, u.semester, u.verification_status
    FROM public.student_verifications sv
    JOIN public.users u ON u.id = sv.user_id
    WHERE (p_status = 'All' OR sv.review_status = p_status)
    ORDER BY sv.created_at DESC
  ) t;

  RETURN jsonb_build_object('verifications', v_rows);
END;
$$;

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
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;
  IF p_action NOT IN ('Verified', 'Rejected') THEN
    RAISE EXCEPTION 'Invalid verification action.';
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
      ELSE 'Your student verification was rejected. ' || COALESCE(v_notes, 'Please contact campus admin.')
    END,
    'profile.html'
  );

  RETURN jsonb_build_object('message', 'Student marked as ' || p_action || '.');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_users(p_query TEXT DEFAULT '')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q TEXT := TRIM(COALESCE(p_query, ''));
  v_rows JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT id, full_name, usn, email, mobile, department, semester,
           verification_status, is_blocked, rating_avg, created_at
    FROM public.users
    WHERE role = 'student'
      AND (
        v_q = ''
        OR full_name ILIKE '%' || v_q || '%'
        OR usn ILIKE '%' || v_q || '%'
        OR email ILIKE '%' || v_q || '%'
        OR department ILIKE '%' || v_q || '%'
      )
    ORDER BY created_at DESC
  ) t;

  RETURN jsonb_build_object('users', v_rows);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_toggle_user_block(p_user_id BIGINT, p_action TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_block BOOLEAN;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;
  IF p_action NOT IN ('block', 'unblock') THEN
    RAISE EXCEPTION 'Invalid user action.';
  END IF;

  v_block := (p_action = 'block');
  PERFORM set_config('app.bypass_user_protection', 'true', TRUE);
  UPDATE public.users SET is_blocked = v_block WHERE id = p_user_id AND role = 'student';

  RETURN jsonb_build_object('message', CASE WHEN v_block THEN 'User blocked.' ELSE 'User unblocked.' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_listing(p_item_id BIGINT, p_action TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_status TEXT := CASE WHEN p_action = 'restore' THEN 'Available' ELSE 'Removed' END;
  v_item RECORD;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  UPDATE public.items SET status = v_new_status WHERE id = p_item_id RETURNING owner_id, name INTO v_item;

  IF v_new_status = 'Removed' AND v_item.owner_id IS NOT NULL THEN
    PERFORM public._create_notification(
      v_item.owner_id,
      'listing_removed',
      'Listing Removed by Admin',
      'Your listing "' || v_item.name || '" was removed by the campus administrator.',
      'my-listings.html'
    );
  END IF;

  RETURN jsonb_build_object('message', 'Listing updated.');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_resolve_report(p_report_id BIGINT, p_admin_notes TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id BIGINT := public.current_app_user_id();
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  UPDATE public.reports
  SET status = 'Resolved',
      admin_notes = COALESCE(NULLIF(LEFT(TRIM(COALESCE(p_admin_notes, '')), 500), ''), 'Resolved by admin.'),
      resolved_by = v_admin_id,
      resolved_at = NOW()
  WHERE id = p_report_id;

  RETURN jsonb_build_object('message', 'Report marked as Resolved.');
END;
$$;

-- 20. Categories with active item counts
CREATE OR REPLACE FUNCTION public.get_categories_with_counts()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT c.id, c.name, c.parent_id, c.icon, c.sort_order,
           (SELECT COUNT(*)::INT FROM public.items i WHERE i.category_id = c.id AND i.status = 'Available') AS item_count
    FROM public.categories c
    ORDER BY (c.parent_id IS NOT NULL), c.sort_order ASC, c.name ASC
  ) t;

  RETURN jsonb_build_object('categories', v_rows);
END;
$$;

-- 21. List Required Item Board requests (auto-expires stale open requests & includes offer_count)
CREATE OR REPLACE FUNCTION public.list_required_requests(
  p_q TEXT DEFAULT '',
  p_status TEXT DEFAULT '',
  p_mine BOOLEAN DEFAULT FALSE,
  p_limit INT DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_q TEXT := TRIM(COALESCE(p_q, ''));
  v_status TEXT := TRIM(COALESCE(p_status, ''));
  v_limit INT := LEAST(50, GREATEST(1, COALESCE(p_limit, 30)));
  v_rows JSONB;
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  UPDATE public.required_item_requests
  SET status = 'Expired'
  WHERE status IN ('Open', 'Offers Received')
    AND required_date < NOW() - INTERVAL '1 day';

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT r.*, u.full_name AS requester_name, u.department AS requester_department,
           c.name AS category_name,
           (SELECT COUNT(*)::INT FROM public.request_offers ro WHERE ro.request_id = r.id) AS offer_count
    FROM public.required_item_requests r
    JOIN public.users u ON u.id = r.requester_id
    LEFT JOIN public.categories c ON c.id = r.category_id
    WHERE (v_status = '' OR r.status = v_status)
      AND (NOT p_mine OR r.requester_id = v_me_id)
      AND (v_q = '' OR r.item_name ILIKE '%' || v_q || '%' OR r.description ILIKE '%' || v_q || '%')
    ORDER BY
      CASE r.status
        WHEN 'Open' THEN 1
        WHEN 'Offers Received' THEN 2
        WHEN 'Accepted' THEN 3
        WHEN 'Fulfilled' THEN 4
        WHEN 'Expired' THEN 5
        ELSE 6
      END,
      r.created_at DESC
    LIMIT v_limit
  ) t;

  RETURN jsonb_build_object('requests', v_rows, 'current_user_id', v_me_id);
END;
$$;

-- 22. Required Item Request details with offers and linked booking IDs
CREATE OR REPLACE FUNCTION public.get_request_details(p_request_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_req JSONB;
  v_requester_id BIGINT;
  v_offers JSONB;
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  SELECT r.requester_id,
         to_jsonb(r) || jsonb_build_object(
           'requester_name', u.full_name,
           'requester_department', u.department,
           'requester_rating', u.rating_avg,
           'category_name', c.name
         )
  INTO v_requester_id, v_req
  FROM public.required_item_requests r
  JOIN public.users u ON u.id = r.requester_id
  LEFT JOIN public.categories c ON c.id = r.category_id
  WHERE r.id = p_request_id
  LIMIT 1;

  IF v_req IS NULL THEN
    RAISE EXCEPTION 'Request not found.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_offers
  FROM (
    SELECT ro.*, u.full_name AS owner_name, u.department AS owner_department,
           u.verification_status AS owner_verified, u.rating_avg AS owner_rating, u.rating_count AS owner_rating_count,
           b.id AS booking_id
    FROM public.request_offers ro
    JOIN public.users u ON u.id = ro.owner_id
    LEFT JOIN public.bookings b ON b.request_offer_id = ro.id
    WHERE ro.request_id = p_request_id
    ORDER BY ro.created_at DESC
  ) t;

  RETURN jsonb_build_object(
    'request', v_req,
    'offers', v_offers,
    'is_requester', (v_requester_id = v_me_id)
  );
END;
$$;

-- 23. Owner stats for My Listings page
CREATE OR REPLACE FUNCTION public.get_owner_stats()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'total_earnings', COALESCE(SUM(b.rent_amount + b.extra_charges) FILTER (WHERE b.status IN ('Confirmed', 'Active', 'Extension Requested', 'Completed')), 0),
      'active_rentals', COUNT(*) FILTER (WHERE b.status IN ('Confirmed', 'Active', 'Extension Requested')),
      'completed_rentals', COUNT(*) FILTER (WHERE b.status = 'Completed')
    )
    FROM public.bookings b
    WHERE b.owner_id = v_me_id
  );
END;
$$;

-- 24. Admin requests list with offer counts
CREATE OR REPLACE FUNCTION public.admin_list_requests()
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
    SELECT r.*, u.full_name AS requester_name, u.usn AS requester_usn,
           (SELECT COUNT(*)::INT FROM public.request_offers ro WHERE ro.request_id = r.id) AS offer_count
    FROM public.required_item_requests r
    JOIN public.users u ON u.id = r.requester_id
    ORDER BY r.created_at DESC
  ) t;

  RETURN jsonb_build_object('requests', v_rows);
END;
$$;
