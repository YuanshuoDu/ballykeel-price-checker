CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL,
  tier TEXT,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  CHECK (
    (role = 'staff' AND tier IS NULL) OR
    (role = 'trade' AND tier IS NOT NULL AND tier IN ('Bronze', 'Silver', 'Gold'))
  )
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL
) STRICT;
CREATE INDEX login_attempts_expiry ON login_attempts(window_start);

CREATE TABLE parts (
  part_number TEXT PRIMARY KEY NOT NULL,
  description TEXT NOT NULL,
  list_price_cents INTEGER NOT NULL CHECK (list_price_cents >= 0),
  stock INTEGER NOT NULL CHECK (stock >= 0)
) STRICT;

CREATE TABLE catalogue_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  undo_available INTEGER NOT NULL DEFAULT 0 CHECK (undo_available IN (0, 1))
) STRICT;
INSERT INTO catalogue_state (id, revision) VALUES (1, 0);

CREATE TABLE catalogue_previews (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  parts_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  applied_at INTEGER,
  apply_nonce TEXT
) STRICT;
CREATE INDEX catalogue_previews_expiry ON catalogue_previews(expires_at);

CREATE TABLE catalogue_undo (
  part_number TEXT PRIMARY KEY NOT NULL,
  description TEXT,
  list_price_cents INTEGER,
  stock INTEGER
) STRICT;
