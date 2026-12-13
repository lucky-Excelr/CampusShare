-- ============================================================================
-- CampusShare — Set Private id-cards Bucket to 2 MB & Allow PDF (021)
-- ============================================================================

UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 2097152,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'application/pdf', 'image/webp']
WHERE id = 'id-cards';
