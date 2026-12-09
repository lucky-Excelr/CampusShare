-- ============================================================================
-- CampusShare — Refundable Security Deposit & Return Management (010)
-- ============================================================================

-- 1. Allow 'Return Requested' in bookings.status
ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_status_check;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_status_check
  CHECK (status IN (
    'Requested',
    'Approved',
    'Confirmed',
    'Active',
    'Return Requested',
    'Completed',
    'Rejected',
    'Cancelled',
    'Extension Requested'
  ));

-- 2. Add deposit refund & deduction tracking columns to public.payments
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS refund_status TEXT,
  ADD COLUMN IF NOT EXISTS deduction_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS deduction_reason VARCHAR(500),
  ADD COLUMN IF NOT EXISTS deduction_accepted BOOLEAN,
  ADD COLUMN IF NOT EXISTS refund_initiated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_completed_at TIMESTAMPTZ;

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_refund_status_check;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_refund_status_check
  CHECK (refund_status IS NULL OR refund_status IN (
    'Refund Pending',
    'Refund Initiated',
    'Refund Verification Pending',
    'Refund Completed',
    'Refund Disputed'
  ));

-- 3. Update get_booking_details() to include borrower_upi_id for owner/admin during return/refund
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
         bo.upi_id AS borrower_upi_id,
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

  v_show_phones := v_b.status IN ('Approved', 'Confirmed', 'Active', 'Return Requested', 'Extension Requested', 'Completed');
  v_booking_json := to_jsonb(v_b);
  IF NOT v_show_phones THEN
    v_booking_json := v_booking_json - 'borrower_mobile' - 'owner_mobile';
  END IF;

  IF NOT (v_is_owner OR v_is_admin) OR v_b.status NOT IN ('Active', 'Return Requested', 'Extension Requested', 'Completed') THEN
    v_booking_json := v_booking_json - 'borrower_upi_id';
  END IF;

  SELECT to_jsonb(p) INTO v_payment
  FROM (
    SELECT * FROM public.payments WHERE booking_id = p_booking_id ORDER BY id DESC LIMIT 1
  ) p;

  SELECT * INTO v_hr FROM public.handover_records WHERE booking_id = p_booking_id LIMIT 1;
  IF v_hr.id IS NOT NULL THEN
    v_handover_json := to_jsonb(v_hr);
    IF NOT v_is_owner AND NOT v_is_admin THEN
      v_handover_json := v_handover_json - 'pickup_otp';
    END IF;
    IF NOT v_is_borrower AND NOT v_is_admin THEN
      v_handover_json := v_handover_json - 'return_otp';
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_photos
    FROM (
      SELECT cp.*, u.full_name AS uploader_name
      FROM public.condition_photos cp
      JOIN public.users u ON u.id = cp.uploaded_by
      WHERE cp.handover_id = v_hr.id
      ORDER BY cp.created_at ASC
    ) t;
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

-- 4. Renter requests item return ('Return Requested')
CREATE OR REPLACE FUNCTION public.request_item_return(p_booking_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can request item return.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF v_b.id IS NULL THEN
    RAISE EXCEPTION 'Booking not found.';
  END IF;
  IF v_b.borrower_id <> v_me_id THEN
    RAISE EXCEPTION 'Only the borrower can initiate return.';
  END IF;
  IF v_b.status NOT IN ('Active', 'Extension Requested') THEN
    RAISE EXCEPTION 'Only Active bookings can request return.';
  END IF;

  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;

  UPDATE public.bookings SET status = 'Return Requested' WHERE id = p_booking_id;

  PERFORM public._create_notification(
    v_b.owner_id,
    'return_requested',
    'Return Requested',
    'Borrower is ready to return "' || v_item_name || '". Meet on campus, inspect condition, and verify return OTP.',
    'booking-details.html?id=' || p_booking_id
  );

  RETURN jsonb_build_object('status', 'Return Requested', 'message', 'Return requested! Generate a Return OTP when meeting the owner.');
END;
$$;

-- 5. Update confirm_return() to keep deposit bookings in 'Return Requested' with 'Refund Pending' until refund completes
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
  IF v_b.status NOT IN ('Active', 'Extension Requested', 'Return Requested') THEN
    RAISE EXCEPTION 'Only Active or Return Requested bookings can be marked returned.';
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

  SELECT id, deposit_component, amount INTO v_pay
  FROM public.payments
  WHERE booking_id = p_booking_id AND status IN ('Paid', 'Successful')
  ORDER BY id DESC
  LIMIT 1;

  IF v_pay.id IS NOT NULL AND v_pay.deposit_component > 0 THEN
    UPDATE public.bookings SET status = 'Return Requested' WHERE id = p_booking_id;
    UPDATE public.payments
    SET refund_status = 'Refund Pending',
        refund_amount = CASE WHEN p_condition_ok THEN v_pay.deposit_component ELSE 0 END,
        deduction_amount = 0,
        deduction_accepted = CASE WHEN p_condition_ok THEN TRUE ELSE NULL END
    WHERE id = v_pay.id;

    PERFORM public._create_notification(
      v_b.borrower_id,
      'return_inspected',
      'Return Inspected — Deposit Refund Pending',
      'Owner confirmed physical return of "' || v_item_name || '". Deposit refund (₹' || ROUND(v_pay.deposit_component)::TEXT || ') is now pending.',
      'booking-details.html?id=' || p_booking_id
    );

    RETURN jsonb_build_object(
      'message', 'Return verified! Please complete the security deposit refund below to finalize this booking.'
    );
  END IF;

  UPDATE public.bookings SET status = 'Completed' WHERE id = p_booking_id;
  IF v_b.request_offer_id IS NOT NULL THEN
    UPDATE public.required_item_requests r
    SET status = 'Fulfilled'
    FROM public.request_offers ro
    WHERE ro.id = v_b.request_offer_id AND ro.request_id = r.id;
  END IF;

  PERFORM public._create_notification(
    v_b.borrower_id,
    'return_confirmed',
    'Return Confirmed — Rental Completed',
    'Owner confirmed return of "' || v_item_name || '". Leave a review!',
    'booking-details.html?id=' || p_booking_id
  );

  RETURN jsonb_build_object('message', 'Return confirmed and booking marked Completed!');
END;
$$;

-- 6. Owner proposes Full Refund or Partial Refund (with reason + evidence photo)
CREATE OR REPLACE FUNCTION public.propose_deposit_refund(
  p_payment_id BIGINT,
  p_refund_type TEXT,
  p_deduction_amount NUMERIC DEFAULT 0,
  p_deduction_reason TEXT DEFAULT NULL,
  p_evidence_photo_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_p public.payments%ROWTYPE;
  v_b public.bookings%ROWTYPE;
  v_hr public.handover_records%ROWTYPE;
  v_reason TEXT := NULLIF(LEFT(TRIM(COALESCE(p_deduction_reason, '')), 500), '');
  v_photo TEXT := NULLIF(TRIM(COALESCE(p_evidence_photo_path, '')), '');
  v_item_name TEXT;
  v_refund NUMERIC(10,2);
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can manage refunds.';
  END IF;

  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = v_p.booking_id FOR UPDATE;
  IF v_b.id IS NULL OR v_b.owner_id <> v_me_id THEN
    RAISE EXCEPTION 'Only the item owner can propose a deposit refund.';
  END IF;

  IF v_b.status <> 'Return Requested' THEN
    RAISE EXCEPTION 'Item return must be confirmed before processing deposit refund.';
  END IF;

  SELECT * INTO v_hr FROM public.handover_records WHERE booking_id = v_b.id LIMIT 1;
  IF v_hr.id IS NULL OR NOT v_hr.return_owner_confirmed THEN
    RAISE EXCEPTION 'Please confirm the physical return OTP first.';
  END IF;

  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;

  IF p_refund_type = 'full' THEN
    v_refund := v_p.deposit_component;
    UPDATE public.payments
    SET refund_amount = v_refund,
        deduction_amount = 0,
        deduction_reason = NULL,
        deduction_accepted = TRUE,
        refund_status = 'Refund Initiated',
        refund_initiated_at = COALESCE(refund_initiated_at, NOW())
    WHERE id = p_payment_id;

    RETURN jsonb_build_object('refund_status', 'Refund Initiated', 'refund_amount', v_refund, 'message', 'Full deposit refund selected. Send ₹' || ROUND(v_refund)::TEXT || ' via UPI and enter the reference.');
  ELSIF p_refund_type = 'partial' THEN
    IF p_deduction_amount IS NULL OR p_deduction_amount <= 0 OR p_deduction_amount > v_p.deposit_component THEN
      RAISE EXCEPTION 'Deduction amount must be between ₹1 and ₹%.', v_p.deposit_component;
    END IF;
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'Please provide a reason for the partial deduction.';
    END IF;
    IF v_photo IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.condition_photos WHERE handover_id = v_hr.id AND stage = 'return'
    ) THEN
      RAISE EXCEPTION 'Please upload an evidence photograph for partial deposit deduction.';
    END IF;

    IF v_photo IS NOT NULL THEN
      INSERT INTO public.condition_photos (handover_id, uploaded_by, stage, photo_path)
      VALUES (v_hr.id, v_me_id, 'return', v_photo);
    END IF;

    v_refund := v_p.deposit_component - p_deduction_amount;

    UPDATE public.payments
    SET refund_amount = v_refund,
        deduction_amount = p_deduction_amount,
        deduction_reason = v_reason,
        deduction_accepted = NULL,
        refund_status = 'Refund Pending'
    WHERE id = p_payment_id;

    PERFORM public._create_notification(
      v_b.borrower_id,
      'deduction_proposed',
      'Deposit Deduction Proposed',
      'Owner proposed a ₹' || ROUND(p_deduction_amount)::TEXT || ' deduction on "' || v_item_name || '" (' || v_reason || '). Accept or dispute on Booking Details.',
      'booking-details.html?id=' || v_b.id
    );

    RETURN jsonb_build_object('refund_status', 'Refund Pending', 'refund_amount', v_refund, 'message', 'Partial deduction proposed. Waiting for renter to accept or dispute.');
  ELSE
    RAISE EXCEPTION 'Invalid refund type.';
  END IF;
END;
$$;

-- 7. Renter accepts or disputes a proposed partial deduction
CREATE OR REPLACE FUNCTION public.respond_to_deduction(p_payment_id BIGINT, p_accept BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_p public.payments%ROWTYPE;
  v_b public.bookings%ROWTYPE;
  v_item_name TEXT;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can respond to deductions.';
  END IF;

  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = v_p.booking_id FOR UPDATE;
  IF v_b.id IS NULL OR v_b.borrower_id <> v_me_id THEN
    RAISE EXCEPTION 'Only the borrower can accept or dispute a deduction.';
  END IF;

  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;

  IF p_accept THEN
    UPDATE public.payments
    SET deduction_accepted = TRUE,
        refund_status = 'Refund Initiated',
        refund_initiated_at = COALESCE(refund_initiated_at, NOW())
    WHERE id = p_payment_id;

    PERFORM public._create_notification(
      v_b.owner_id,
      'deduction_accepted',
      'Deduction Accepted — Send UPI Refund',
      'Borrower accepted the deduction for "' || v_item_name || '". Please send ₹' || ROUND(v_p.refund_amount)::TEXT || ' via UPI.',
      'booking-details.html?id=' || v_b.id
    );

    RETURN jsonb_build_object('refund_status', 'Refund Initiated', 'message', 'Deduction accepted. Owner can now transfer the remaining deposit.');
  ELSE
    UPDATE public.payments
    SET deduction_accepted = FALSE,
        refund_status = 'Refund Disputed'
    WHERE id = p_payment_id;

    PERFORM public._create_notification(
      v_b.owner_id,
      'refund_disputed',
      'Deposit Refund Disputed',
      'Borrower disputed the proposed deduction on "' || v_item_name || '".',
      'booking-details.html?id=' || v_b.id
    );

    RETURN jsonb_build_object('refund_status', 'Refund Disputed', 'message', 'Deduction disputed. An admin can review this transaction.');
  END IF;
END;
$$;

-- 8. Owner submits UPI refund transaction reference ('Refund Verification Pending')
CREATE OR REPLACE FUNCTION public.submit_upi_refund(p_payment_id BIGINT, p_refund_ref TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me_id BIGINT := public.current_app_user_id();
  v_p public.payments%ROWTYPE;
  v_b public.bookings%ROWTYPE;
  v_ref TEXT := NULLIF(LEFT(TRIM(COALESCE(p_refund_ref, '')), 120), '');
  v_item_name TEXT;
BEGIN
  IF NOT public.is_verified_student() THEN
    RAISE EXCEPTION 'Only verified students can submit refund references.';
  END IF;

  IF v_ref IS NULL OR LENGTH(v_ref) < 4 THEN
    RAISE EXCEPTION 'Please enter a valid UPI refund transaction reference.';
  END IF;

  SELECT * INTO v_p FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF v_p.id IS NULL THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;

  SELECT * INTO v_b FROM public.bookings WHERE id = v_p.booking_id FOR UPDATE;
  IF v_b.id IS NULL OR v_b.owner_id <> v_me_id THEN
    RAISE EXCEPTION 'Only the item owner can submit the deposit refund reference.';
  END IF;

  IF v_p.deduction_amount > 0 AND v_p.deduction_accepted IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Renter must accept the partial deduction before submitting the refund.';
  END IF;

  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;

  UPDATE public.payments
  SET refund_ref = v_ref,
      refund_status = 'Refund Verification Pending',
      refund_initiated_at = COALESCE(refund_initiated_at, NOW())
  WHERE id = p_payment_id;

  PERFORM public._create_notification(
    v_b.borrower_id,
    'refund_verification_pending',
    'Confirm Security Deposit Refund',
    'Owner transferred ₹' || ROUND(v_p.refund_amount)::TEXT || ' (Ref: ' || v_ref || ') for "' || v_item_name || '". Please confirm receipt!',
    'booking-details.html?id=' || v_b.id
  );

  RETURN jsonb_build_object(
    'refund_status', 'Refund Verification Pending',
    'message', 'Refund reference submitted! Waiting for renter to confirm receipt.'
  );
END;
$$;

-- 9. Renter (or Admin) confirms or disputes UPI refund receipt -> completes booking
CREATE OR REPLACE FUNCTION public.confirm_upi_refund_received(p_payment_id BIGINT, p_received BOOLEAN DEFAULT TRUE)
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
  v_new_pay_status TEXT;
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

  IF v_b.borrower_id <> v_me_id AND NOT v_is_admin THEN
    RAISE EXCEPTION 'Only the renter (or an admin) can confirm receiving the deposit refund.';
  END IF;

  SELECT name INTO v_item_name FROM public.items WHERE id = v_b.item_id;

  IF NOT p_received THEN
    UPDATE public.payments SET refund_status = 'Refund Disputed' WHERE id = p_payment_id;

    PERFORM public._create_notification(
      v_b.owner_id,
      'refund_disputed',
      'Refund Receipt Disputed',
      'Renter reported they did not receive the deposit refund for "' || v_item_name || '".',
      'booking-details.html?id=' || v_b.id
    );

    RETURN jsonb_build_object('refund_status', 'Refund Disputed', 'message', 'Refund marked as Disputed. Admin can review this transaction.');
  END IF;

  v_new_pay_status := CASE WHEN v_p.refund_amount >= v_p.amount THEN 'Refunded' ELSE 'Partially Refunded' END;

  UPDATE public.payments
  SET refund_status = 'Refund Completed',
      refund_completed_at = NOW(),
      status = v_new_pay_status
  WHERE id = p_payment_id;

  UPDATE public.bookings SET status = 'Completed' WHERE id = v_b.id;

  IF v_b.request_offer_id IS NOT NULL THEN
    UPDATE public.required_item_requests r
    SET status = 'Fulfilled'
    FROM public.request_offers ro
    WHERE ro.id = v_b.request_offer_id AND ro.request_id = r.id;
  END IF;

  PERFORM public._create_notification(
    v_b.owner_id,
    'refund_completed',
    'Booking Completed',
    'Renter confirmed deposit refund for "' || v_item_name || '". Booking is now Completed!',
    'booking-details.html?id=' || v_b.id
  );
  PERFORM public._create_notification(
    v_b.borrower_id,
    'booking_completed',
    'Booking Completed',
    'Deposit refund confirmed for "' || v_item_name || '". Leave a review!',
    'booking-details.html?id=' || v_b.id
  );

  RETURN jsonb_build_object(
    'refund_status', 'Refund Completed',
    'booking_status', 'Completed',
    'message', 'Refund confirmed and booking marked Completed!'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.request_item_return(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_item_return(BIGINT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.propose_deposit_refund(BIGINT, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.propose_deposit_refund(BIGINT, TEXT, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.respond_to_deduction(BIGINT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_deduction(BIGINT, BOOLEAN) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_upi_refund(BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_upi_refund(BIGINT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.confirm_upi_refund_received(BIGINT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_upi_refund_received(BIGINT, BOOLEAN) TO authenticated, service_role;

-- 10. Allow Return OTP generation when booking status is 'Return Requested'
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
  IF p_stage = 'return' AND v_b.status NOT IN ('Active', 'Extension Requested', 'Return Requested') THEN
    RAISE EXCEPTION 'Return OTP is only generated for Active or Return Requested rentals.';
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
