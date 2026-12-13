-- ============================================================================
-- CampusShare — Item Availability Calendar, Pickup Slots & Blocked Dates (017)
-- ============================================================================

-- 1. Extend existing public.item_availability table (no duplicate tables)
ALTER TABLE public.item_availability
  ADD COLUMN IF NOT EXISTS available_days SMALLINT[] NOT NULL DEFAULT ARRAY[0,1,2,3,4,5,6],
  ADD COLUMN IF NOT EXISTS pickup_slots TEXT[] NOT NULL DEFAULT ARRAY['16:00','17:00','18:00','19:00','20:00'],
  ADD COLUMN IF NOT EXISTS blocked_dates DATE[] NOT NULL DEFAULT ARRAY[]::DATE[],
  ADD COLUMN IF NOT EXISTS exact_address_after_booking BOOLEAN NOT NULL DEFAULT TRUE;

-- 2. Allow owners and admins to UPDATE their own item_availability rows
DROP POLICY IF EXISTS "item_avail_update_owner" ON public.item_availability;
CREATE POLICY "item_avail_update_owner" ON public.item_availability
  FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = item_id AND i.owner_id = public.current_app_user_id()
    )
  )
  WITH CHECK (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = item_id AND i.owner_id = public.current_app_user_id()
    )
  );

-- 3. Owner Availability Management RPC
CREATE OR REPLACE FUNCTION public.update_item_availability_settings(
  p_item_id BIGINT,
  p_available_from TIMESTAMPTZ,
  p_available_to TIMESTAMPTZ,
  p_available_days SMALLINT[] DEFAULT ARRAY[0,1,2,3,4,5,6],
  p_pickup_slots TEXT[] DEFAULT ARRAY['16:00','17:00','18:00','19:00','20:00'],
  p_blocked_dates DATE[] DEFAULT ARRAY[]::DATE[],
  p_notes TEXT DEFAULT NULL,
  p_exact_address_after_booking BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_is_admin BOOLEAN := public.is_admin();
  v_item public.items%ROWTYPE;
  v_avail_id BIGINT;
  v_days SMALLINT[];
  v_slots TEXT[];
BEGIN
  IF v_me_id IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  SELECT * INTO v_item FROM public.items WHERE id = p_item_id FOR UPDATE;
  IF v_item.id IS NULL OR v_item.status = 'Removed' THEN
    RAISE EXCEPTION 'Item not found.';
  END IF;

  IF v_item.owner_id <> v_me_id AND NOT v_is_admin THEN
    RAISE EXCEPTION 'Only the item owner can update availability settings.';
  END IF;

  IF p_available_to <= p_available_from THEN
    RAISE EXCEPTION 'Available-to date must be after available-from date.';
  END IF;

  v_days := COALESCE(p_available_days, ARRAY[0,1,2,3,4,5,6]);
  IF array_length(v_days, 1) IS NULL OR array_length(v_days, 1) = 0 THEN
    RAISE EXCEPTION 'Select at least one available day of the week.';
  END IF;

  v_slots := COALESCE(p_pickup_slots, ARRAY['16:00','17:00','18:00','19:00','20:00']);
  IF array_length(v_slots, 1) IS NULL OR array_length(v_slots, 1) = 0 THEN
    RAISE EXCEPTION 'Select at least one collection time slot.';
  END IF;

  SELECT id INTO v_avail_id
  FROM public.item_availability
  WHERE item_id = p_item_id
  ORDER BY id ASC
  LIMIT 1;

  IF v_avail_id IS NULL THEN
    INSERT INTO public.item_availability (
      item_id, available_from, available_to, available_days, pickup_slots,
      blocked_dates, notes, exact_address_after_booking
    )
    VALUES (
      p_item_id, p_available_from, p_available_to, v_days, v_slots,
      COALESCE(p_blocked_dates, ARRAY[]::DATE[]),
      NULLIF(LEFT(TRIM(COALESCE(p_notes, '')), 255), ''),
      COALESCE(p_exact_address_after_booking, TRUE)
    )
    RETURNING id INTO v_avail_id;
  ELSE
    UPDATE public.item_availability
    SET available_from = p_available_from,
        available_to = p_available_to,
        available_days = v_days,
        pickup_slots = v_slots,
        blocked_dates = COALESCE(p_blocked_dates, ARRAY[]::DATE[]),
        notes = NULLIF(LEFT(TRIM(COALESCE(p_notes, '')), 255), ''),
        exact_address_after_booking = COALESCE(p_exact_address_after_booking, TRUE)
    WHERE id = v_avail_id;
  END IF;

  RETURN jsonb_build_object(
    'availability_id', v_avail_id,
    'message', 'Availability settings saved.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_item_availability_settings(BIGINT, TIMESTAMPTZ, TIMESTAMPTZ, SMALLINT[], TEXT[], DATE[], TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_item_availability_settings(BIGINT, TIMESTAMPTZ, TIMESTAMPTZ, SMALLINT[], TEXT[], DATE[], TEXT, BOOLEAN) TO authenticated, service_role;

-- 4. Update get_item_details() to include extended availability fields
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
    SELECT id, available_from, available_to, available_days, pickup_slots,
           blocked_dates, notes, exact_address_after_booking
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

-- 5. Enforce owner schedule (available_days, blocked_dates, window) + overlap lock in create_booking()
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
  v_avail public.item_availability%ROWTYPE;
  v_pickup_local TIMESTAMP;
  v_pickup_date DATE;
  v_pickup_dow SMALLINT;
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

  SELECT * INTO v_item FROM public.items WHERE id = p_item_id FOR UPDATE;
  IF v_item.id IS NULL OR v_item.status = 'Removed' THEN
    RAISE EXCEPTION 'Item not found.';
  END IF;
  IF v_item.availability_locked OR v_item.status IN ('Paused', 'Removed') THEN
    RAISE EXCEPTION 'This item is currently unavailable.';
  END IF;
  IF v_item.owner_id = v_me.id THEN
    RAISE EXCEPTION 'You cannot book your own item.';
  END IF;

  -- Validate against owner's availability schedule if configured
  SELECT * INTO v_avail
  FROM public.item_availability
  WHERE item_id = p_item_id
  ORDER BY id ASC
  LIMIT 1;

  IF v_avail.id IS NOT NULL THEN
    v_pickup_local := p_start_time AT TIME ZONE 'Asia/Kolkata';
    v_pickup_date := v_pickup_local::DATE;
    v_pickup_dow := EXTRACT(DOW FROM v_pickup_local)::SMALLINT;

    IF v_avail.available_from IS NOT NULL AND p_start_time < v_avail.available_from THEN
      RAISE EXCEPTION 'Selected date is before the owner''s availability window.';
    END IF;
    IF v_avail.available_to IS NOT NULL AND p_start_time > v_avail.available_to THEN
      RAISE EXCEPTION 'Selected date is outside the owner''s availability window.';
    END IF;
    IF v_avail.available_days IS NOT NULL AND NOT (v_pickup_dow = ANY(v_avail.available_days)) THEN
      RAISE EXCEPTION 'Item is not available for pickup on the selected day of the week.';
    END IF;
    IF v_avail.blocked_dates IS NOT NULL AND (v_pickup_date = ANY(v_avail.blocked_dates)) THEN
      RAISE EXCEPTION 'Selected date is blocked by the owner.';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = p_item_id
      AND status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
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
