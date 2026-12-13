-- ============================================================================
-- CampusShare — Request Item Budget Range (budget_min & budget_max, ₹0–₹2,000) (020)
-- ============================================================================

-- 1. Add budget_min and budget_max to existing public.required_item_requests
ALTER TABLE public.required_item_requests
  ADD COLUMN IF NOT EXISTS budget_min NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS budget_max NUMERIC(10,2) NOT NULL DEFAULT 2000.00;

-- Backfill existing rows safely within ₹0 – ₹2,000
UPDATE public.required_item_requests
SET budget_min = LEAST(2000, GREATEST(0, COALESCE(budget_amount, 0))),
    budget_max = LEAST(2000, GREATEST(0, COALESCE(budget_amount, 2000)))
WHERE budget_min = 0 AND budget_max = 2000 AND budget_amount IS NOT NULL;

-- 2. Enforce ₹0 – ₹2,000 and budget_min <= budget_max on insert/update
CREATE OR REPLACE FUNCTION public.trg_validate_required_item_budget()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.budget_min := COALESCE(NEW.budget_min, NEW.budget_amount, 0);
  NEW.budget_max := COALESCE(NEW.budget_max, NEW.budget_amount, 2000);

  IF NEW.budget_min < 0 OR NEW.budget_max > 2000 OR NEW.budget_min > NEW.budget_max THEN
    RAISE EXCEPTION 'Budget must be between ₹0 and ₹2,000, and minimum cannot exceed maximum.';
  END IF;

  NEW.budget_amount := NEW.budget_max;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_req_validate_budget ON public.required_item_requests;
CREATE TRIGGER trg_req_validate_budget
  BEFORE INSERT OR UPDATE ON public.required_item_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_validate_required_item_budget();

-- 3. Reload PostgREST schema cache so budget_min / budget_max are immediately recognized
NOTIFY pgrst, 'reload schema';
