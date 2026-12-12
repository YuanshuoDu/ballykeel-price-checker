import {
  AccountError, activeTradeSession, checkFields, isDemoAccount, limitAttempts, readPassword,
  validEmail, verifyCurrentPassword,
} from "./accounts.js";
import { createPassword, equalToken, hash, randomToken, verifyPassword, type Session } from "./auth.js";
import type { Database } from "./database.js";

const lifetimeSeconds = 90 * 24 * 60 * 60;

function digest(code: string) {
  return hash("recovery-code:" + code.toLowerCase());
}

export async function createRecoveryCode(
  db: Database, request: Request, session: Session, form: FormData,
): Promise<string> {
  if (session.user.role !== "trade" || isDemoAccount(session.user.id)) {
    throw new AccountError(403, "Recovery codes are unavailable for shared demo accounts.");
  }
  checkFields(form, ["csrf", "current"]);
  if (!equalToken(String(form.get("csrf") ?? ""), session.csrf)) {
    throw new AccountError(403, "Open your account page and try again.");
  }
  await limitAttempts(db, request, "recovery");
  const version = await verifyCurrentPassword(db, session, String(form.get("current") ?? ""));
  const code = randomToken(16);
  const result = await db.prepare(`
    INSERT INTO recovery_codes (user_id, code_hash, auth_version, expires_at)
    SELECT id, ?, auth_version, unixepoch() + ? FROM users WHERE ${activeTradeSession} AND auth_version = ?
    ON CONFLICT(user_id) DO UPDATE SET
      code_hash = excluded.code_hash, auth_version = excluded.auth_version, expires_at = excluded.expires_at
  `).bind(await digest(code), lifetimeSeconds, session.user.id, session.tokenHash, version).run();
  if (!result.meta.changes) throw new AccountError(409, "Your session changed. Sign in again to continue.");
  return code.toUpperCase().match(/.{4}/g)!.join("-");
}

const validCode = `
  email = ? AND role = 'trade' AND status = 'active' AND EXISTS (
    SELECT 1 FROM recovery_codes c WHERE c.user_id = users.id AND c.auth_version = users.auth_version
      AND c.code_hash = ? AND c.expires_at > unixepoch()
  )`;

export async function resetPassword(db: Database, request: Request, form: FormData): Promise<void> {
  await limitAttempts(db, request, "reset");
  checkFields(form, ["email", "code", "password", "confirm"]);
  const password = readPassword(form);
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const code = String(form.get("code") ?? "").replace(/[\s\u2010-\u2015-]/g, "");
  const invalid = new AccountError(422, "The email address or recovery code is invalid or expired.");
  if (!validEmail(email) || !/^[a-f0-9]{32}$/i.test(code)) throw invalid;
  const codeHash = await digest(code);
  const account = await db.prepare(`
    SELECT id, password_salt, password_hash FROM users WHERE ${validCode}
  `).bind(email, codeHash).first<{ id: string; password_salt: string; password_hash: string }>();
  if (!account || isDemoAccount(account.id)) throw invalid;
  if (await verifyPassword(password, account.password_salt, account.password_hash)) {
    throw new AccountError(422, "Choose a different password.");
  }

  // Recheck the code in the write itself. The password trigger revokes all sessions
  // and advances auth_version, which consumes this code in the same transaction.
  const replacement = await createPassword(password);
  const result = await db.prepare(`
    UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ? AND ${validCode}
  `).bind(replacement.salt, replacement.hash, account.id, email, codeHash).run();
  if (!result.meta.changes) throw invalid;
}
