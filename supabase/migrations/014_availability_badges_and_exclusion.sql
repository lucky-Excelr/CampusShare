-- ============================================================================
-- CampusShare — Exclusion Constraint, Exact Overlap Message & Availability Sync (014)
-- ============================================================================

-- 1. Enable btree_gist and enforce database-level exclusion constraint on
--    overlapping active/confirmed bookings using (start_time, end_time) open range
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_no_overlapping_active_rentals;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_no_overlapping_active_rentals
  EXCLUDE USING gist (
    item_id WITH =,
    tstzrange(start_time, end_time, '()') WITH &&
  )
  WHERE (status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested'));

-- 2. Update _sync_item_availability() so an item is Unavailable while an active or
--    upcoming confirmed booking occupies it, and returns to Available otherwise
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

  IF v_item.availability_locked OR v_item.status IN ('Paused', 'Removed') THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.bookings
    WHERE item_id = p_item_id
      AND status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
      AND end_time > NOW()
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

-- 3. Update create_booking() to use exact overlap condition and required error message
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

-- 4. Enable Realtime on public.bookings as well so vendor/item pages react to booking changes
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.bookings;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END;
$$;

-- 5. Backfill availability status across all existing items
DO $$
DECLARE
  v_item_id BIGINT;
BEGIN
  FOR v_item_id IN SELECT id FROM public.items WHERE status NOT IN ('Paused', 'Removed') LOOP
    PERFORM public._sync_item_availability(v_item_id);
  END LOOP;
END;
$$;
