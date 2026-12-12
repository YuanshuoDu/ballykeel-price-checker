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

type Credential = Pick<User, "id" | "role"> & { password_salt: string; password_hash: string };

const COOKIE = "ballykeel_session";
const SESSION_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_SECONDS = 600;
const LOGIN_LIMIT = 25;
const encoder = new TextEncoder();
const fakeSalt = "0".repeat(32);
const fakeHash = "0".repeat(64);

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(size: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(size)));
}

async function hash(value: string): Promise<string> {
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

async function verifyPassword(password: string, salt: string, expected: string): Promise<boolean> {
  const saltBytes = Uint8Array.from(salt.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: 100_000 },
    key,
    256,
  );
  return equalToken(hex(new Uint8Array(bits)), expected);
}

export async function authenticate(db: Database, email: string, password: string): Promise<Pick<User, "id" | "role"> | null> {
  const user = await db.prepare(
    "SELECT id, role, password_salt, password_hash FROM users WHERE email = ?",
  ).bind(email).first<Credential>();
  const valid = await verifyPassword(password, user?.password_salt ?? fakeSalt, user?.password_hash ?? fakeHash);
  return valid && user ? { id: user.id, role: user.role } : null;
}

export async function countLoginAttempt(db: Database, request: Request) {
  const address = request.headers.get("CF-Connecting-IP") ?? "local";
  const key = await hash("login:" + address);
  const windowStart = Math.floor(nowSeconds() / LOGIN_WINDOW_SECONDS) * LOGIN_WINDOW_SECONDS;
  const [result] = await db.batch<{ attempts: number }>([
    db.prepare(`
      INSERT INTO login_attempts (key, window_start, attempts) VALUES (?, ?, 1)
      ON CONFLICT (key) DO UPDATE SET
        attempts = CASE WHEN login_attempts.window_start = excluded.window_start THEN attempts + 1 ELSE 1 END,
        window_start = excluded.window_start
      WHERE login_attempts.window_start != excluded.window_start OR attempts < ?
      RETURNING attempts
    `).bind(key, windowStart, LOGIN_LIMIT),
    db.prepare("DELETE FROM login_attempts WHERE window_start < ?").bind(windowStart - LOGIN_WINDOW_SECONDS),
  ]);
  return {
    allowed: result.results.length === 1,
    key,
    windowStart,
    retryAfter: Math.max(1, windowStart + LOGIN_WINDOW_SECONDS - nowSeconds()),
  };
}

function cookieHeader(request: Request, token: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export async function startSession(
  db: Database,
  request: Request,
  userId: string,
  attempt: { key: string; windowStart: number },
): Promise<string> {
  const token = randomToken(32);
  const tokenHash = await hash(token);
  const now = nowSeconds();
  const previous = await cookieHash(request);
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(previous),
    // Only failed attempts should consume the shared network's allowance.
    db.prepare(`
      UPDATE login_attempts SET attempts = attempts - 1
      WHERE key = ? AND window_start = ? AND attempts > 0
    `).bind(attempt.key, attempt.windowStart),
    db.prepare(
      "INSERT INTO sessions (token_hash, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)",
    ).bind(tokenHash, userId, randomToken(24), now + SESSION_SECONDS),
  ]);
  return cookieHeader(request, token, SESSION_SECONDS);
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
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).bind(tokenHash, nowSeconds()).first<User & { csrf: string }>();
  if (!record) return null;
  const { csrf, ...user } = record;
  return { user, csrf, tokenHash };
}

export async function endSession(db: Database, request: Request, session: Session): Promise<string> {
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(session.tokenHash).run();
  return cookieHeader(request, "", 0);
}
