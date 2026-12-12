-- ============================================================================
-- CampusShare — Date-Range Availability, Overlap Guard & Full Visibility (013)
-- ============================================================================

-- 1. Allow non-overlapping future bookings on items that have an active/upcoming rental,
--    while atomically blocking overlapping dates/times and admin-locked/paused items.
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

  -- Lock the item row atomically to prevent concurrent overlapping double-bookings
  SELECT * INTO v_item FROM public.items WHERE id = p_item_id FOR UPDATE;
  IF v_item.id IS NULL OR v_item.status = 'Removed' THEN
    RAISE EXCEPTION 'Item not found.';
  END IF;
  IF v_item.availability_locked OR v_item.status IN ('Paused', 'Removed') THEN
    RAISE EXCEPTION 'This product is currently unavailable. Please check back later.';
  END IF;
  IF v_item.owner_id = v_me.id THEN
    RAISE EXCEPTION 'You cannot book your own item.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = p_item_id
      AND status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
      AND start_time < p_end_time
      AND end_time > p_start_time
  ) THEN
    RAISE EXCEPTION 'UNAVAILABLE for the selected dates and times. Please choose a different period.';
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

-- 2. Allow non-overlapping payment confirmation while blocking overlapping dates & admin-locked items
CREATE OR REPLACE FUNCTION public.verify_upi_payment(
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
  v_item public.items%ROWTYPE;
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

  SELECT * INTO v_item FROM public.items WHERE id = v_b.item_id FOR UPDATE;
  SELECT full_name INTO v_borrower_name FROM public.users WHERE id = v_b.borrower_id;

  IF NOT p_approved THEN
    UPDATE public.payments SET status = 'Failed' WHERE id = p_payment_id;

    PERFORM public._create_notification(
      v_b.borrower_id,
      'payment_failed',
      'UPI Payment Not Verified',
      'Your UPI payment (' || v_p.transaction_ref || ') for "' || v_item.name || '" could not be verified. Please retry payment.',
      'checkout.html?booking_id=' || v_b.id
    );

    RETURN jsonb_build_object(
      'failed', TRUE,
      'booking_id', v_b.id,
      'status', 'Failed',
      'message', 'Payment marked as Failed. Borrower can retry payment.'
    );
  END IF;

  IF v_item.availability_locked OR v_item.status IN ('Paused', 'Removed') OR EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = v_b.item_id
      AND id <> v_b.id
      AND status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
      AND start_time < v_b.end_time
      AND end_time > v_b.start_time
  ) THEN
    UPDATE public.payments SET status = 'Failed' WHERE id = p_payment_id;
    RETURN jsonb_build_object(
      'failed', TRUE,
      'conflict', TRUE,
      'message', 'Another student already confirmed this item for overlapping dates or the item is unavailable.'
    );
  END IF;

  UPDATE public.payments SET status = 'Successful', paid_at = NOW() WHERE id = p_payment_id;
  UPDATE public.bookings SET status = 'Confirmed' WHERE id = v_b.id;
  UPDATE public.items SET rental_count = rental_count + 1 WHERE id = v_b.item_id;

  PERFORM public._create_notification(
    v_b.owner_id,
    'payment_success',
    'Booking Confirmed & Paid',
    'UPI payment (' || v_p.transaction_ref || ') from ' || v_borrower_name || ' for "' || v_item.name || '" is verified. Coordinate campus pickup!',
    'booking-details.html?id=' || v_b.id
  );
  PERFORM public._create_notification(
    v_b.borrower_id,
    'payment_success',
    'Payment Confirmed',
    'Your UPI payment (' || v_p.transaction_ref || ') for "' || v_item.name || '" is Successful and your booking is Confirmed!',
    'booking-details.html?id=' || v_b.id
  );

  RETURN jsonb_build_object(
    'booking_id', v_b.id,
    'status', 'Successful',
    'booking_status', 'Confirmed',
    'transaction_ref', v_p.transaction_ref,
    'message', 'Payment verified and booking confirmed!'
  );
END;
$$;

-- 3. Include Available, Unavailable, and Rented items in category counts (never hide rented items)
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
           (SELECT COUNT(*)::INT
            FROM public.items i
            WHERE i.category_id = c.id
              AND i.status IN ('Available', 'Unavailable', 'Rented')) AS item_count
    FROM public.categories c
    ORDER BY (c.parent_id IS NOT NULL), c.sort_order ASC, c.name ASC
  ) t;

  RETURN jsonb_build_object('categories', v_rows);
END;
$$;

-- 4. Keep Unavailable / Rented items visible on user profile listings
CREATE OR REPLACE FUNCTION public.get_user_profile(p_user_id BIGINT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_target BIGINT := COALESCE(p_user_id, v_me_id);
  v_is_self BOOLEAN := (v_target = v_me_id);
  v_profile JSONB;
  v_listings JSONB;
  v_reviews JSONB;
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  IF v_is_self OR public.is_admin() THEN
    SELECT to_jsonb(u) INTO v_profile
    FROM (
      SELECT id, full_name, usn, email, mobile, department, semester, upi_id, role,
             verification_status, is_blocked, rating_avg, rating_count, created_at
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
    WHERE i.owner_id = v_target AND i.status IN ('Available', 'Unavailable', 'Rented')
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

-- 5. Backfill existing items so any item with an active/confirmed booking
--    immediately reflects 'Unavailable' on Explore, Dashboard, Search, and Vendor Dashboard
DO $$
DECLARE
  v_item_id BIGINT;
BEGIN
  FOR v_item_id IN SELECT id FROM public.items WHERE status NOT IN ('Paused', 'Removed') LOOP
    PERFORM public._sync_item_availability(v_item_id);
  END LOOP;
END;
$$;
