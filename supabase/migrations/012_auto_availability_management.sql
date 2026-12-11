-- ============================================================================
-- CampusShare — Automatic Product Availability Management & Double-Booking Guard (012)
-- ============================================================================

-- 1. Expand public.items.status to support 'Rented', 'Unavailable', 'Pending Booking'
--    and add availability_locked so admin-marked Unavailable items are not auto-reopened.
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS availability_locked BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.items DROP CONSTRAINT IF EXISTS items_status_check;
ALTER TABLE public.items
  ADD CONSTRAINT items_status_check
  CHECK (status IN ('Available', 'Rented', 'Unavailable', 'Pending Booking', 'Paused', 'Removed'));

-- 2. Helper: Sync a single item's availability from active confirmed/rented bookings
CREATE OR REPLACE FUNCTION public._sync_item_availability(p_item_id BIGINT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item public.items%ROWTYPE;
  v_has_active_rental BOOLEAN;
BEGIN
  SELECT * INTO v_item FROM public.items WHERE id = p_item_id FOR UPDATE;
  IF v_item.id IS NULL THEN
    RETURN;
  END IF;

  -- Preserve manual admin lock, owner pause, or removal
  IF v_item.availability_locked OR v_item.status IN ('Paused', 'Removed') THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = p_item_id
      AND status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
  ) INTO v_has_active_rental;

  IF v_has_active_rental THEN
    IF v_item.status <> 'Unavailable' THEN
      UPDATE public.items SET status = 'Unavailable' WHERE id = p_item_id;
    END IF;
  ELSE
    IF v_item.status IN ('Unavailable', 'Rented') THEN
      UPDATE public.items SET status = 'Available' WHERE id = p_item_id;
    END IF;
  END IF;
END;
$$;

-- 3. Trigger on public.bookings to automatically sync item availability
CREATE OR REPLACE FUNCTION public.trg_sync_item_availability_on_booking()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public._sync_item_availability(OLD.item_id);
    RETURN OLD;
  END IF;

  PERFORM public._sync_item_availability(NEW.item_id);
  IF TG_OP = 'UPDATE' AND OLD.item_id IS DISTINCT FROM NEW.item_id THEN
    PERFORM public._sync_item_availability(OLD.item_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_sync_item_availability ON public.bookings;
CREATE TRIGGER trg_bookings_sync_item_availability
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_sync_item_availability_on_booking();

-- 4. Harden create_booking() with atomic item row lock + clear unavailable error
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

  -- Lock the item row atomically to prevent concurrent double-bookings
  SELECT * INTO v_item FROM public.items WHERE id = p_item_id FOR UPDATE;
  IF v_item.id IS NULL OR v_item.status = 'Removed' THEN
    RAISE EXCEPTION 'Item not found.';
  END IF;
  IF v_item.status <> 'Available' THEN
    RAISE EXCEPTION 'This product is currently rented and unavailable. Please check back later.';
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
    RAISE EXCEPTION 'This product is currently rented and unavailable. Please check back later.';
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

-- 5. Harden verify_upi_payment() to lock public.items row atomically before confirming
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

  -- Lock the item row atomically so simultaneous payment confirmations cannot double-book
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

  IF v_item.status <> 'Available' OR EXISTS (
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
      'message', 'Another student already confirmed this item or the item is currently unavailable.'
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

-- 6. Update get_item_details() to include expected_return_date & has_pending_booking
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
  v_expected_return TIMESTAMPTZ;
  v_has_pending BOOLEAN;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  SELECT end_time INTO v_expected_return
  FROM public.bookings
  WHERE item_id = p_item_id
    AND status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
  ORDER BY end_time DESC
  LIMIT 1;

  SELECT EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = p_item_id
      AND status IN ('Requested', 'Approved')
  ) INTO v_has_pending;

  SELECT i.owner_id,
         to_jsonb(i) || jsonb_build_object(
           'category_name', c.name,
           'owner_name', u.full_name,
           'owner_department', u.department,
           'owner_semester', u.semester,
           'owner_verified', u.verification_status,
           'owner_rating', u.rating_avg,
           'owner_rating_count', u.rating_count,
           'expected_return_date', v_expected_return,
           'has_pending_booking', v_has_pending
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
      AND status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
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

-- 7. Admin RPCs: List all listings with current renter & rental dates, and manually set availability
CREATE OR REPLACE FUNCTION public.admin_list_listings_with_rentals()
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
      i.id,
      i.name,
      i.price_per_day,
      i.status,
      i.availability_locked,
      i.created_at,
      c.name AS category_name,
      o.full_name AS owner_name,
      o.usn AS owner_usn,
      ab.id AS active_booking_id,
      ab.status AS active_booking_status,
      ab.start_time AS rental_start_time,
      ab.end_time AS rental_end_time,
      r.full_name AS renter_name,
      r.usn AS renter_usn
    FROM public.items i
    LEFT JOIN public.categories c ON c.id = i.category_id
    LEFT JOIN public.users o ON o.id = i.owner_id
    LEFT JOIN LATERAL (
      SELECT b.id, b.borrower_id, b.status, b.start_time, b.end_time
      FROM public.bookings b
      WHERE b.item_id = i.id
        AND b.status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
      ORDER BY b.id DESC
      LIMIT 1
    ) ab ON TRUE
    LEFT JOIN public.users r ON r.id = ab.borrower_id
    ORDER BY i.created_at DESC
  ) t;

  RETURN jsonb_build_object('listings', v_rows);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_item_availability(p_item_id BIGINT, p_status TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_locked BOOLEAN;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required.';
  END IF;

  IF p_status NOT IN ('Available', 'Rented', 'Unavailable', 'Paused', 'Removed') THEN
    RAISE EXCEPTION 'Invalid availability status.';
  END IF;

  v_locked := (p_status IN ('Unavailable', 'Rented'));

  UPDATE public.items
  SET status = p_status,
      availability_locked = v_locked
  WHERE id = p_item_id;

  RETURN jsonb_build_object('status', p_status, 'availability_locked', v_locked, 'message', 'Product availability updated to ' || p_status || '.');
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_listings_with_rentals() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_listings_with_rentals() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_set_item_availability(BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_item_availability(BIGINT, TEXT) TO authenticated, service_role;

-- 8. Enable Supabase Realtime on public.items so frontend updates instantly without refresh
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.items;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END;
$$;
