import { countAttempt, createPassword, verifyPassword, type AccountAttempt, type Session } from "./auth.js";
import type { Database } from "./database.js";

export type AccountStatus = "pending" | "active" | "suspended";

export class AccountError extends Error {
  constructor(public readonly status: number, message: string, public readonly retryAfter?: number) {
    super(message);
    this.name = "AccountError";
  }
}

export function isDemoAccount(id: string): boolean {
  return ["staff", "harbour", "lee", "oak"].includes(id);
}

export async function limitAttempts(db: Database, request: Request, action: AccountAttempt) {
  const attempt = await countAttempt(db, request, action);
  if (!attempt.allowed) {
    throw new AccountError(429, "Too many attempts. Please try again in a few minutes.", attempt.retryAfter);
  }
}

export function checkFields(form: FormData, allowed: string[]) {
  for (const [key, value] of form) {
    if (!allowed.includes(key) || typeof value !== "string" || form.getAll(key).length !== 1) {
      throw new AccountError(400, "Use the account form and submit each field once.");
    }
  }
}

export function validEmail(email: string): boolean {
  const [local, domain, extra] = email.split("@");
  if (email.length > 254 || !domain || extra !== undefined || local.length > 64) return false;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
      local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  const labels = domain.split(".");
  return labels.length >= 2 && /^[a-z]{2,63}$/.test(labels.at(-1)!) &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

export function readPassword(form: FormData): string {
  const password = String(form.get("password") ?? "");
  if (password.length < 12 || password.length > 128 || !password.trim() || /\p{Cc}/u.test(password)) {
    throw new AccountError(422, "Use a password of 12 to 128 characters.");
  }
  if (password !== form.get("confirm")) throw new AccountError(422, "The passwords do not match.");
  return password;
}

export async function registerAccount(db: Database, request: Request, form: FormData): Promise<void> {
  await limitAttempts(db, request, "registration");
  checkFields(form, ["name", "email", "password", "confirm"]);
  const name = String(form.get("name") ?? "").trim();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (name.length < 2 || name.length > 100 || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}\p{Cf}<>]/u.test(name)) {
    throw new AccountError(422, "Enter a garage name of 2 to 100 characters.");
  }
  if (!validEmail(email)) throw new AccountError(422, "Enter a valid email address.");

  // Perform the same password work and return the same response for existing emails.
  const { salt, hash } = await createPassword(readPassword(form));
  await db.prepare(`
    INSERT INTO users (id, name, email, password_salt, password_hash, role, tier, status)
    VALUES (?, ?, ?, ?, ?, 'trade', 'Bronze', 'pending')
    ON CONFLICT(email) DO NOTHING
  `).bind(crypto.randomUUID(), name, email, salt, hash).run();
}

const transitions = {
  approve: ["pending", "active"],
  reject: ["pending", null],
  suspend: ["active", "suspended"],
  restore: ["suspended", "active"],
} as const satisfies Record<string, readonly [AccountStatus, AccountStatus | null]>;

export async function manageAccount(
  db: Database, session: Session, customerId: string, action: string,
  expectedVersion?: string,
): Promise<void> {
  if (session.user.role !== "staff" || isDemoAccount(customerId)) {
    throw new AccountError(403, "This account cannot be changed here.");
  }
  if (!Object.hasOwn(transitions, action)) throw new AccountError(400, "Choose a valid account action.");
  const [previous, next] = transitions[action as keyof typeof transitions];
  // Check staff access and the expected state in the mutation itself. Rejecting
  // deletes only a pending request, so the garage can apply again.
  const mutation = next ? "UPDATE users SET status = ?" : "DELETE FROM users";
  const result = await db.prepare(`
    ${mutation} WHERE id = ? AND role = 'trade' AND status = ?
      AND (? IS NULL OR CAST(status_version AS TEXT) = ?)
      AND EXISTS (
        SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > unixepoch()
          AND u.id = ? AND u.status = 'active' AND u.role = 'staff'
      )
  `).bind(...(next ? [next] : []), customerId, previous, expectedVersion ?? null, expectedVersion ?? null,
    session.tokenHash, session.user.id).run();
  if (!result.meta.changes) {
    throw new AccountError(409, "This action is no longer available. Refresh the account list and try again.");
  }
}

// Repeat this predicate at write time in case the session ends during password verification.
export const activeTradeSession = `
  id = ? AND role = 'trade' AND status = 'active' AND EXISTS (
    SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = users.id AND expires_at > unixepoch()
  )`;

export async function verifyCurrentPassword(db: Database, session: Session, current: string): Promise<number> {
  const account = await db.prepare(`
    SELECT password_salt, password_hash, auth_version FROM users WHERE ${activeTradeSession}
  `).bind(session.user.id, session.tokenHash).first<{ password_salt: string; password_hash: string; auth_version: number }>();
  if (!account || !current || current.length > 128 ||
      !await verifyPassword(current, account.password_salt, account.password_hash)) {
    throw new AccountError(422, "Check your current password and try again.");
  }
  return account.auth_version;
}

export async function changePassword(
  db: Database, request: Request, session: Session, form: FormData,
): Promise<void> {
  if (session.user.role !== "trade" || isDemoAccount(session.user.id)) {
    throw new AccountError(403, "Passwords for the sample accounts cannot be changed.");
  }
  await limitAttempts(db, request, "password");
  checkFields(form, ["csrf", "current", "password", "confirm"]);
  const password = readPassword(form);
  const current = String(form.get("current") ?? "");
  const version = await verifyCurrentPassword(db, session, current);
  if (password === current) throw new AccountError(422, "Choose a different password.");
  const { salt, hash } = await createPassword(password);
  // A concurrent password change, sign-out or suspension invalidates this write.
  const result = await db.prepare(`
    UPDATE users SET password_salt = ?, password_hash = ?
    WHERE ${activeTradeSession} AND auth_version = ?
  `).bind(salt, hash, session.user.id, session.tokenHash, version).run();
  if (!result.meta.changes) throw new AccountError(409, "Your session changed. Sign in again to continue.");
}
