-- ============================================================================
-- CampusShare — Global Public Product Availability Synchronization (016)
-- ============================================================================

-- 1. Ensure full replica identity on public.items for complete Realtime UPDATE payloads
ALTER TABLE public.items REPLICA IDENTITY FULL;

-- 2. Allow all authenticated and public (anon) users to read public item
--    availability from the central database without exposing private booking
--    or student details.
CREATE OR REPLACE FUNCTION public.list_dashboard_items()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_items JSONB;
BEGIN
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT
      i.id,
      i.owner_id,
      i.category_id,
      i.name,
      i.description,
      i.item_condition,
      i.price_per_hour,
      i.price_per_day,
      i.deposit_amount,
      i.extra_charges,
      i.pickup_location,
      i.rental_count,
      i.rating_avg,
      i.created_at,
      c.name AS category_name,
      u.full_name AS owner_name,
      (
        SELECT img.image_path
        FROM public.item_images img
        WHERE img.item_id = i.id
        ORDER BY img.is_primary DESC, img.id ASC
        LIMIT 1
      ) AS primary_image,
      EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.item_id = i.id
          AND b.status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
          AND b.end_time > NOW()
      ) AS has_active_booking,
      CASE
        WHEN i.availability_locked
          OR i.status IN ('Unavailable', 'Rented')
          OR EXISTS (
            SELECT 1
            FROM public.bookings b
            WHERE b.item_id = i.id
              AND b.status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
              AND b.end_time > NOW()
          )
        THEN 'Unavailable'
        ELSE 'Available'
      END AS computed_availability,
      CASE
        WHEN i.availability_locked
          OR i.status IN ('Unavailable', 'Rented')
          OR EXISTS (
            SELECT 1
            FROM public.bookings b
            WHERE b.item_id = i.id
              AND b.status IN ('Confirmed', 'Active', 'Extension Requested', 'Return Requested')
              AND b.end_time > NOW()
          )
        THEN 'Unavailable'
        ELSE 'Available'
      END AS status
    FROM public.items i
    JOIN public.categories c ON c.id = i.category_id
    JOIN public.users u ON u.id = i.owner_id
    WHERE i.status NOT IN ('Paused', 'Removed')
      AND NOT u.is_blocked
      AND u.verification_status = 'Verified'
    ORDER BY i.created_at DESC
  ) t;

  RETURN jsonb_build_object('items', v_items);
END;
$$;

REVOKE ALL ON FUNCTION public.list_dashboard_items() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_dashboard_items() TO anon, authenticated, service_role;

-- 3. Re-sync all items so public.items.status matches public.bookings centrally
DO $$
DECLARE
  v_item_id BIGINT;
BEGIN
  FOR v_item_id IN SELECT id FROM public.items WHERE status NOT IN ('Paused', 'Removed') LOOP
    PERFORM public._sync_item_availability(v_item_id);
  END LOOP;
END;
$$;
