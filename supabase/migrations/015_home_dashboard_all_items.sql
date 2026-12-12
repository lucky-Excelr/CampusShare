-- ============================================================================
-- CampusShare — Home Dashboard All Items & Real-Time Booking Availability (015)
-- ============================================================================

-- Returns ALL approved, non-paused, non-removed items regardless of availability
-- status, computing availability directly from actual public.bookings records.
CREATE OR REPLACE FUNCTION public.list_dashboard_items()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me BIGINT := public.current_app_user_id();
  v_items JSONB;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Please log in to continue.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT
      i.*,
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
      END AS computed_availability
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

REVOKE ALL ON FUNCTION public.list_dashboard_items() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_dashboard_items() TO authenticated, service_role;
