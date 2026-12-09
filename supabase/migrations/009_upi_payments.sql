-- ============================================================================
-- CampusShare — UPI-Only Payment Integration (009_upi_payments.sql)
-- ============================================================================

-- 1. Add nullable, validated upi_id column to public.users
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS upi_id VARCHAR(100);

ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_upi_id_format_chk;

ALTER TABLE public.users
  ADD CONSTRAINT users_upi_id_format_chk
  CHECK (upi_id IS NULL OR upi_id ~ '^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$');

-- 2. Extend public.payments for UPI-only mode, receiver UPI snapshot, and statuses
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS upi_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payment_mode_check;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payment_mode_check
  CHECK (payment_mode IN ('upi', 'razorpay_sandbox', 'cashfree_sandbox', 'simulated'));

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_status_check;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_status_check
  CHECK (status IN (
    'Pending',
    'Payment Initiated',
    'Verification Pending',
    'Successful',
    'Paid',
    'Failed',
    'Refunded',
    'Partially Refunded'
  ));

-- 3. Update handle_new_auth_user() to save optional upi_id during registration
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

-- 4. Include upi_id in get_my_session_data() and get_user_profile() (self-only)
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
           upi_id, role, verification_status, is_blocked, rating_avg, rating_count, created_at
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
      SELECT id, full_name, usn, email, mobile, department, semester, upi_id, role,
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

-- 5. Update init_checkout() for UPI-only checkout with owner's registered UPI ID
CREATE OR REPLACE FUNCTION public.init_checkout(p_booking_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_item RECORD;
  v_owner RECORD;
  v_existing public.payments%ROWTYPE;
  v_tx_ref TEXT;
  v_payment_id BIGINT;
  v_status TEXT;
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

  SELECT name, price_per_day INTO v_item FROM public.items WHERE id = v_b.item_id LIMIT 1;
  SELECT full_name, upi_id INTO v_owner FROM public.users WHERE id = v_b.owner_id LIMIT 1;

  IF NULLIF(TRIM(COALESCE(v_owner.upi_id, '')), '') IS NULL THEN
    RAISE EXCEPTION 'The item owner has not added a UPI ID to their profile yet. Please message the owner to add their UPI ID.';
  END IF;

  -- Reuse active unpaid UPI payment record for this booking if one already exists
  SELECT * INTO v_existing
  FROM public.payments
  WHERE booking_id = p_booking_id
    AND payer_id = v_me_id
    AND status IN ('Pending', 'Payment Initiated', 'Verification Pending')
  ORDER BY id DESC
  LIMIT 1;

  IF v_existing.id IS NOT NULL THEN
    v_payment_id := v_existing.id;
    v_tx_ref := v_existing.transaction_ref;
    v_status := v_existing.status;
    IF v_existing.upi_id IS DISTINCT FROM v_owner.upi_id THEN
      UPDATE public.payments SET upi_id = v_owner.upi_id WHERE id = v_payment_id;
    END IF;
  ELSE
    v_tx_ref := 'TXN_' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 12));
    v_status := 'Pending';

    INSERT INTO public.payments (
      booking_id, payer_id, amount, rent_component, deposit_component,
      extra_component, payment_mode, upi_id, transaction_ref, status
    )
    VALUES (
      p_booking_id, v_me_id, v_b.total_amount, v_b.rent_amount, v_b.deposit_amount,
      v_b.extra_charges, 'upi', v_owner.upi_id, v_tx_ref, 'Pending'
    )
    RETURNING id INTO v_payment_id;
  END IF;

  RETURN jsonb_build_object(
    'payment_id', v_payment_id,
    'transaction_ref', v_tx_ref,
    'payment_mode', 'upi',
    'status', v_status,
    'owner_upi_id', v_owner.upi_id,
    'owner_name', v_owner.full_name,
    'item_name', v_item.name,
    'price_per_day', v_item.price_per_day,
    'breakdown', jsonb_build_object(
      'rent_amount', v_b.rent_amount,
      'deposit_amount', v_b.deposit_amount,
      'extra_charges', v_b.extra_charges,
      'total_amount', v_b.total_amount
    )
  );
END;
$$;

-- 6. Borrower marks UPI app launch ('Payment Initiated')
CREATE OR REPLACE FUNCTION public.mark_upi_payment_initiated(p_payment_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_p public.payments%ROWTYPE;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can initiate payments.';
  END IF;

  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL OR v_p.payer_id <> v_me_id THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;

  IF v_p.status = 'Pending' THEN
    UPDATE public.payments SET status = 'Payment Initiated' WHERE id = p_payment_id;
    RETURN jsonb_build_object('status', 'Payment Initiated');
  END IF;

  RETURN jsonb_build_object('status', v_p.status);
END;
$$;

-- 7. Borrower submits payment for manual verification ('Verification Pending')
CREATE OR REPLACE FUNCTION public.submit_upi_payment_for_verification(p_payment_id BIGINT)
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
    RAISE EXCEPTION 'Unauthorized payment submission.';
  END IF;

  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL OR v_p.payer_id <> v_me.id THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;

  IF v_p.status IN ('Successful', 'Paid') THEN
    RETURN jsonb_build_object('status', v_p.status, 'message', 'Payment is already verified.');
  END IF;

  IF v_p.status NOT IN ('Pending', 'Payment Initiated', 'Verification Pending') THEN
    RAISE EXCEPTION 'Cannot submit payment from status: %.', v_p.status;
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = v_p.booking_id LIMIT 1;
  IF v_b.id IS NULL OR v_b.status <> 'Approved' THEN
    RAISE EXCEPTION 'Booking is not in Approved state.';
  END IF;

  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;

  IF v_p.status <> 'Verification Pending' THEN
    UPDATE public.payments SET status = 'Verification Pending' WHERE id = p_payment_id;

    PERFORM public._create_notification(
      v_b.owner_id,
      'payment_verification_pending',
      'Verify UPI Payment',
      v_me.full_name || ' marked UPI payment (' || v_p.transaction_ref || ') as sent for "' || v_item_name || '". Please verify receipt.',
      'booking-details.html?id=' || v_b.id
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'Verification Pending',
    'transaction_ref', v_p.transaction_ref,
    'message', 'Payment marked as Verification Pending. Owner or admin will confirm your booking once verified.'
  );
END;
$$;

-- 8. Owner or Admin verifies UPI payment ('Successful' + 'Confirmed' OR 'Failed')
CREATE OR REPLACE FUNCTION public.confirm_upi_payment_received(
  p_payment_id BIGINT,
  p_approved BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_is_admin BOOLEAN := public.is_admin();
  v_p public.payments%ROWTYPE;
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
  v_borrower_name TEXT;
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = v_p.booking_id FOR UPDATE;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;

  IF v_b.owner_id <> v_me_id AND NOT v_is_admin THEN
    RAISE EXCEPTION 'Only the item owner or an administrator can verify payment receipt.';
  END IF;

  IF v_p.status IN ('Successful', 'Paid') THEN
    RETURN jsonb_build_object('booking_id', v_b.id, 'status', v_p.status, 'message', 'Payment already verified.');
  END IF;

  IF v_b.status <> 'Approved' THEN
    RAISE EXCEPTION 'Booking is no longer in Approved state.';
  END IF;

  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;
  SELECT full_name INTO v_borrower_name FROM public.users WHERE id = v_b.borrower_id;

  IF NOT p_approved THEN
    UPDATE public.payments SET status = 'Failed' WHERE id = p_payment_id;

    PERFORM public._create_notification(
      v_b.borrower_id,
      'payment_failed',
      'UPI Payment Not Verified',
      'Your UPI payment (' || v_p.transaction_ref || ') for "' || v_item_name || '" could not be verified. Please retry payment.',
      'checkout.html?booking_id=' || v_b.id
    );

    RETURN jsonb_build_object(
      'failed', TRUE,
      'booking_id', v_b.id,
      'status', 'Failed',
      'message', 'Payment marked as Failed. Borrower can retry payment.'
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
      'message', 'Another student already confirmed this item for overlapping dates.'
    );
  END IF;

  UPDATE public.payments SET status = 'Successful', paid_at = NOW() WHERE id = p_payment_id;
  UPDATE public.bookings SET status = 'Confirmed' WHERE id = v_b.id;
  UPDATE public.items SET rental_count = rental_count + 1 WHERE id = v_b.item_id;

  PERFORM public._create_notification(
    v_b.owner_id,
    'payment_success',
    'Booking Confirmed & Paid',
    'UPI payment (' || v_p.transaction_ref || ') from ' || v_borrower_name || ' for "' || v_item_name || '" is verified. Coordinate campus pickup!',
    'booking-details.html?id=' || v_b.id
  );
  PERFORM public._create_notification(
    v_b.borrower_id,
    'payment_success',
    'Payment Confirmed',
    'Your UPI payment (' || v_p.transaction_ref || ') for "' || v_item_name || '" is Successful and your booking is Confirmed!',
    'booking-details.html?id=' || v_b.id
  );

  RETURN jsonb_build_object(
    'failed', FALSE,
    'booking_id', v_b.id,
    'status', 'Successful',
    'transaction_ref', v_p.transaction_ref,
    'message', 'UPI payment verified and booking confirmed!'
  );
END;
$$;

-- Grants for new UPI RPCs
REVOKE ALL ON FUNCTION public.mark_upi_payment_initiated(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_upi_payment_initiated(BIGINT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_upi_payment_for_verification(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_upi_payment_for_verification(BIGINT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.confirm_upi_payment_received(BIGINT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_upi_payment_received(BIGINT, BOOLEAN) TO authenticated, service_role;
