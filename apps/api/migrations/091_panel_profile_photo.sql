ALTER TABLE users ADD COLUMN panel_photo_jpeg text
  CHECK (panel_photo_jpeg IS NULL OR length(panel_photo_jpeg) <= 95000);
