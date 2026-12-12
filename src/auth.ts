import type { Tier } from "./pricing.js";
import type { Database } from "./database.js";

interface Identity {
  id: string;
  name: string;
}

export type User = Identity & (
  | { role: "staff"; tier: null }
  | { role: "trade"; tier: Tier }
);

export interface Session {
  user: User;
  tokenHash: string;
  csrf: string;
}

type VerifiedUser = Pick<User, "id" | "role"> & { authVersion: number };
type Credential = VerifiedUser & { password_salt: string; password_hash: string };

const COOKIE = "ballykeel_session";
const SESSION_SECONDS = 8 * 60 * 60;
const WINDOW_SECONDS = 600;
const limits = { login: 25, registration: 8, password: 8, recovery: 8, reset: 8 };
export type AccountAttempt = Exclude<keyof typeof limits, "login">;
const encoder = new TextEncoder();
const fakeSalt = "0".repeat(32);
const fakeHash = "0".repeat(64);

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomToken(size: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(size)));
}

export async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return hex(new Uint8Array(digest));
}

export function equalToken(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let differences = 0;
  for (let index = 0; index < left.length; index += 1) {
    differences |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return differences === 0;
}

async function passwordHash(password: string, salt: string): Promise<string> {
  const saltBytes = Uint8Array.from(salt.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: 100_000 },
    key,
    256,
  );
  return hex(new Uint8Array(bits));
}

export async function createPassword(password: string) {
  const salt = randomToken(16);
  return { salt, hash: await passwordHash(password, salt) };
}

export async function verifyPassword(password: string, salt: string, expected: string): Promise<boolean> {
  return equalToken(await passwordHash(password, salt), expected);
}

export async function authenticate(db: Database, email: string, password: string): Promise<VerifiedUser | null> {
  const user = await db.prepare(
    "SELECT id, role, auth_version AS authVersion, password_salt, password_hash FROM users WHERE email = ? AND status = 'active'",
  ).bind(email).first<Credential>();
  const valid = await verifyPassword(password, user?.password_salt ?? fakeSalt, user?.password_hash ?? fakeHash);
  return valid && user ? { id: user.id, role: user.role, authVersion: user.authVersion } : null;
}

export function countLoginAttempt(db: Database, request: Request) {
  return countAttempt(db, request, "login");
}

export async function countAttempt(db: Database, request: Request, action: keyof typeof limits) {
  const address = request.headers.get("CF-Connecting-IP") ?? "local";
  const key = await hash(action + ":" + address);
  const windowStart = Math.floor(nowSeconds() / WINDOW_SECONDS) * WINDOW_SECONDS;
  const [result] = await db.batch<{ attempts: number }>([
    db.prepare(`
      INSERT INTO login_attempts (key, window_start, attempts) VALUES (?, ?, 1)
      ON CONFLICT (key) DO UPDATE SET
        attempts = CASE WHEN login_attempts.window_start = excluded.window_start THEN attempts + 1 ELSE 1 END,
        window_start = excluded.window_start
      WHERE login_attempts.window_start != excluded.window_start OR attempts < ?
      RETURNING attempts
    `).bind(key, windowStart, limits[action]),
    db.prepare("DELETE FROM login_attempts WHERE window_start < ?").bind(windowStart - WINDOW_SECONDS),
  ]);
  return {
    allowed: result.results.length === 1,
    key,
    windowStart,
    retryAfter: Math.max(1, windowStart + WINDOW_SECONDS - nowSeconds()),
  };
}

function cookieHeader(request: Request, token: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export async function startSession(
  db: Database,
  request: Request,
  user: VerifiedUser,
  attempt: { key: string; windowStart: number },
): Promise<string | null> {
  const token = randomToken(32);
  const tokenHash = await hash(token);
  const now = nowSeconds();
  const previous = await cookieHash(request);
  const [, created] = await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, csrf, expires_at)
      SELECT ?, id, ?, ? FROM users WHERE id = ? AND status = 'active' AND auth_version = ?
    `).bind(tokenHash, randomToken(24), now + SESSION_SECONDS, user.id, user.authVersion),
    db.prepare(`
      DELETE FROM sessions WHERE token_hash = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)
    `).bind(previous, tokenHash),
    // Only failed attempts should consume the shared network's allowance.
    db.prepare(`
      UPDATE login_attempts SET attempts = attempts - 1
      WHERE key = ? AND window_start = ? AND attempts > 0
        AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)
    `).bind(attempt.key, attempt.windowStart, tokenHash),
  ]);
  return created.meta.changes === 1 ? cookieHeader(request, token, SESSION_SECONDS) : null;
}

async function cookieHash(request: Request): Promise<string | null> {
  const rawCookie = request.headers.get("Cookie") ?? "";
  const token = rawCookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;

  return hash(token);
}

export async function readSession(db: Database, request: Request): Promise<Session | null> {
  const tokenHash = await cookieHash(request);
  if (!tokenHash) return null;
  const record = await db.prepare(`
    SELECT users.id, users.name, users.role, users.tier, sessions.csrf
    FROM sessions JOIN users ON sessions.user_id = users.id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.status = 'active'
  `).bind(tokenHash, nowSeconds()).first<User & { csrf: string }>();
  if (!record) return null;
  const { csrf, ...user } = record;
  return { user, csrf, tokenHash };
}

export async function endSession(db: Database, request: Request, session: Session): Promise<string> {
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(session.tokenHash).run();
  return cookieHeader(request, "", 0);
}
