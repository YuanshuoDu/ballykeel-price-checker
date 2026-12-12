-- Password changes revoke sessions independently of staff account decisions.
ALTER TABLE users ADD COLUMN status_version INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER advance_account_status
AFTER UPDATE OF status ON users
WHEN NEW.status <> OLD.status
BEGIN
  UPDATE users SET status_version = status_version + 1 WHERE id = NEW.id;
END;
