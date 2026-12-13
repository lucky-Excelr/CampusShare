-- ============================================================================
-- CampusShare — Request Item Budget Range Restriction ₹0 to ₹500 (019)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.trg_validate_required_item_budget()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.budget_amount IS NULL OR NEW.budget_amount < 0 OR NEW.budget_amount > 500 THEN
    RAISE EXCEPTION 'Budget must be between ₹0 and ₹500.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_req_validate_budget ON public.required_item_requests;
CREATE TRIGGER trg_req_validate_budget
  BEFORE INSERT OR UPDATE OF budget_amount ON public.required_item_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_validate_required_item_budget();
