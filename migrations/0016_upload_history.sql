-- Older pending previews have no review flags. Keep the existing undo snapshot.
DELETE FROM catalogue_previews;
ALTER TABLE catalogue_state ADD COLUMN undo_nonce TEXT;
ALTER TABLE catalogue_previews ADD COLUMN filename TEXT NOT NULL DEFAULT 'Catalogue upload';
ALTER TABLE catalogue_previews ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE catalogue_previews ADD COLUMN duplicates INTEGER NOT NULL DEFAULT 0;
ALTER TABLE catalogue_previews ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0;
ALTER TABLE catalogue_previews ADD COLUMN check_mapping INTEGER NOT NULL DEFAULT 0;
ALTER TABLE catalogue_previews ADD COLUMN correction_of INTEGER;

CREATE TABLE catalogue_imports (
  revision INTEGER PRIMARY KEY,
  filename TEXT NOT NULL,
  applied_at INTEGER NOT NULL,
  applied_by TEXT NOT NULL,
  skipped INTEGER NOT NULL,
  duplicates INTEGER NOT NULL,
  flagged INTEGER NOT NULL,
  correction_of INTEGER,
  last_movement INTEGER NOT NULL,
  undone_at INTEGER,
  undone_by TEXT
) STRICT;

-- Keep the rows that actually changed. Never store the raw CSV or rejected rows.
CREATE TABLE catalogue_changes (
  revision INTEGER NOT NULL REFERENCES catalogue_imports(revision) ON DELETE CASCADE,
  part_number TEXT NOT NULL,
  source_line INTEGER,
  old_description TEXT,
  old_price INTEGER,
  old_stock INTEGER,
  description TEXT NOT NULL,
  price INTEGER NOT NULL,
  stock INTEGER NOT NULL,
  PRIMARY KEY (revision, part_number)
) STRICT;
CREATE INDEX catalogue_changes_part ON catalogue_changes(part_number, revision);
