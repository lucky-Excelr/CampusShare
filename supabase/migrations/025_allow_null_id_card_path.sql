-- ============================================================================
-- CampusShare — Allow NULL id_card_path in student_verifications on delete (025)
-- ============================================================================

ALTER TABLE public.student_verifications
  ALTER COLUMN id_card_path DROP NOT NULL;

NOTIFY pgrst, 'reload schema';
