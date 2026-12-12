CREATE TABLE addresses (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL CHECK (length(recipient) BETWEEN 2 AND 100),
  line1 TEXT NOT NULL CHECK (length(line1) BETWEEN 2 AND 120),
  line2 TEXT NOT NULL DEFAULT '' CHECK (length(line2) <= 120),
  city TEXT NOT NULL CHECK (length(city) BETWEEN 2 AND 80),
  county TEXT NOT NULL CHECK (length(county) BETWEEN 2 AND 50),
  postcode TEXT NOT NULL DEFAULT '' CHECK (length(postcode) IN (0, 8)),
  phone TEXT NOT NULL CHECK (length(phone) BETWEEN 7 AND 25),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
) STRICT;

CREATE INDEX addresses_owner ON addresses(user_id);
CREATE UNIQUE INDEX addresses_default ON addresses(user_id) WHERE is_default = 1;

-- Only a successful promotion can unset the previous default. Invalidate
-- stale edits to both addresses in the same statement.
CREATE TRIGGER switch_default_address
BEFORE UPDATE OF is_default ON addresses WHEN NEW.is_default = 1 AND OLD.is_default = 0
BEGIN
  UPDATE addresses SET is_default = 0, version = version + 1
  WHERE user_id = NEW.user_id AND is_default = 1;
END;

CREATE TRIGGER replace_deleted_default
AFTER DELETE ON addresses WHEN OLD.is_default = 1
BEGIN
  UPDATE addresses SET is_default = 1, version = version + 1
  WHERE id = (SELECT id FROM addresses WHERE user_id = OLD.user_id ORDER BY rowid LIMIT 1);
END;
