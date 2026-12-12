CREATE TABLE recovery_codes (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL CHECK (length(code_hash) = 64),
  auth_version INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

-- Password changes and account status changes advance auth_version in 0004.
-- Delete the previous code in the same transaction, including during a reset.
CREATE TRIGGER revoke_recovery_code
AFTER UPDATE OF auth_version ON users
WHEN NEW.auth_version <> OLD.auth_version
BEGIN
  DELETE FROM recovery_codes WHERE user_id = NEW.id;
END;
