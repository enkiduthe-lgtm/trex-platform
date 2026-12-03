ALTER TABLE users ADD COLUMN panel_avatar smallint NOT NULL DEFAULT 0 CHECK(panel_avatar BETWEEN 0 AND 9), ADD COLUMN panel_display_name varchar(60);
