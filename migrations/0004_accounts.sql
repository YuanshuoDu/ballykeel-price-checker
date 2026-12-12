-- Preserve existing accounts and sessions. Future registrations require approval.
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending', 'active', 'suspended'));
ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 0;
UPDATE users SET status = 'active';
CREATE INDEX sessions_user ON sessions(user_id);

-- A login that verified an older password or predates a suspension must not
-- create a session after the account changes, even if staff restore access.
CREATE TRIGGER revoke_account_sessions
AFTER UPDATE OF status, password_salt, password_hash ON users
WHEN NEW.status <> OLD.status OR NEW.password_salt <> OLD.password_salt OR NEW.password_hash <> OLD.password_hash
BEGIN
  UPDATE users SET auth_version = auth_version + 1 WHERE id = NEW.id;
  DELETE FROM sessions WHERE user_id = NEW.id;
END;
