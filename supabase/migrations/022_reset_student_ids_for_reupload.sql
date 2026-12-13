-- ============================================================================
-- CampusShare — Reset All Student ID Images & Enable Fresh Re-Uploads (022)
-- ============================================================================

-- 1. Allow NULL id_card_path for students awaiting fresh ID upload
ALTER TABLE public.student_verifications
  ALTER COLUMN id_card_path DROP NOT NULL;

-- 2. Permanently delete all existing files from private id-cards bucket ONLY
DELETE FROM storage.objects
WHERE bucket_id = 'id-cards';

-- 3. Clear old image paths and reset verification records to Pending
UPDATE public.student_verifications
SET id_card_path = NULL,
    review_status = 'Pending',
    admin_notes = 'Please re-upload your College ID card from your Profile.',
    reviewed_by = NULL,
    reviewed_at = NULL;

-- 4. Reset student verification_status to Pending (preserving accounts & profiles)
SELECT set_config('app.bypass_user_protection', 'true', TRUE);

UPDATE public.users
SET verification_status = 'Pending'
WHERE role = 'student';

-- 5. Ensure temporary Profile College ID re-upload is enabled (if app_settings exists)
DO $$
BEGIN
  IF to_regclass('public.app_settings') IS NOT NULL THEN
    INSERT INTO public.app_settings (key, value_bool, updated_at)
    VALUES ('temp_id_reupload_enabled', TRUE, NOW())
    ON CONFLICT (key) DO UPDATE SET value_bool = TRUE, updated_at = NOW();
  END IF;
END;
$$;
