-- Lock private CampusShare RPCs to signed-in users.
-- Public browse and registration functions stay callable by anon.
-- RLS helper and trigger functions keep their existing grants.

ALTER FUNCTION public._calc_rental_amounts(numeric, numeric, numeric, numeric, timestamptz, timestamptz)
  SET search_path = public;

ALTER FUNCTION public.set_updated_at()
  SET search_path = public;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = ANY (ARRAY[
        'accept_request_offer',
        'admin_get_stats',
        'admin_list_requests',
        'admin_list_users',
        'admin_list_verifications',
        'admin_manage_listing',
        'admin_resolve_report',
        'admin_toggle_user_block',
        'admin_verify_student',
        'cancel_booking',
        'confirm_pickup',
        'confirm_return',
        'create_booking',
        'extend_booking',
        'generate_handover_otp',
        'get_booking_details',
        'get_conversations',
        'get_my_session_data',
        'get_owner_stats',
        'init_checkout',
        'respond_booking',
        'respond_to_request',
        'send_chat_message',
        'submit_review',
        'verify_payment'
      ])
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
END $$;
