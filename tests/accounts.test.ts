import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changePassword, isDemoAccount, manageAccount, registerAccount } from "../src/accounts";
import { accountDirectory, registration as registerRoute } from "../src/account-routes";
import { authenticate, countLoginAttempt, endSession, readSession, startSession } from "../src/auth";
import type { Database } from "../src/database";
import { SqliteDatabase } from "../src/hosting/sqlite";

const demoPassword = "BallykeelDemo2026!";
const email = "garage+test@demo.example";
const password = "Sample account passphrase";
const replacement = "A different sample passphrase";

function request(cookie = "", client = 1) {
  return new Request("https://portal.example/", {
    headers: { cookie, "CF-Connecting-IP": "192.0.2." + client },
  });
}

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

function registration(fields: Record<string, string> = {}) {
  return form({ name: "  King's Motors & Co  ", email, password, confirm: password, ...fields });
}

function newPassword(current = password) {
  return form({ current, password: replacement, confirm: replacement });
}

describe("trade account lifecycle", () => {
  let sqlite: DatabaseSync;
  let db: Database;
  const oldToken = "a".repeat(64);
  const oldCookie = "ballykeel_session=" + oldToken;

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    for (const file of ["0001_schema", "0002_demo_data", "0003_search_examples"]) {
      sqlite.exec(readFileSync(`migrations/${file}.sql`, "utf8"));
    }
    sqlite.prepare("INSERT INTO sessions VALUES (?, 'harbour', 'test', unixepoch() + 600)")
      .run(createHash("sha256").update(oldToken).digest("hex"));
    sqlite.exec(readFileSync("migrations/0004_accounts.sql", "utf8"));
    sqlite.exec(readFileSync("migrations/0015_account_status.sql", "utf8"));
    db = new SqliteDatabase(sqlite);
    return () => {
      vi.restoreAllMocks();
      sqlite.close();
    };
  });

  function account() {
    return sqlite.prepare("SELECT * FROM users WHERE email = ?").get(email);
  }

  async function login(address = "staff@ballykeel.example", secret = demoPassword) {
    const attempt = await countLoginAttempt(db, request());
    const user = await authenticate(db, address, secret);
    expect(user).not.toBeNull();
    const cookie = await startSession(db, request(), user!, attempt);
    const browser = request(cookie!.split(";")[0]);
    const session = await readSession(db, browser);
    expect(session?.user.id).toBe(user!.id);
    return { browser, session: session!, user: user! };
  }

  async function approve() {
    const staff = await login();
    await registerAccount(db, request(), registration());
    const id = String(account()!.id);
    await manageAccount(db, staff.session, id, "approve");
    return { staff, id };
  }

  it("keeps safe registration values after a validation error without echoing the password", async () => {
    const response = await registerRoute(db, request(), registration({ confirm: "mistyped" }));
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain("King&#39;s Motors &amp; Co");
    expect(html).toContain(email);
    expect(html).not.toContain(password);
    expect(account()).toBeUndefined();
  });

  it("pages filtered requests, keeps filters through approval and clamps an empty last page", async () => {
    const { session } = await login();
    const insert = sqlite.prepare(`INSERT INTO users (id,name,email,role,tier,password_salt,password_hash)
      VALUES (?, 'A & B', ?, 'trade', 'Bronze', 'salt', 'hash')`);
    for (let i = 10; i <= 30; i++) insert.run("test-" + i, "garage" + i + "@demo.example");
    const url = new URL("https://portal.example/staff/accounts?status=pending&q=A+%26+B&page=2");
    const second = await (await accountDirectory(db, session, url)).text();
    expect(second).toContain("Page 2 of 2");
    expect(second).toContain("garage30@demo.example");
    expect(second).not.toContain("garage29@demo.example");
    expect(second).toContain('/staff/accounts/test-30?status=pending&amp;q=A+%26+B&amp;page=2');
    const approved = await accountDirectory(db, session, url, "test-30", form({ action: "approve" }));
    const target = new URL(approved.headers.get("Location")!, url);
    expect(target.searchParams.get("page")).toBe("2");
    const first = await (await accountDirectory(db, session, target)).text();
    expect(first).toContain("Account approved.");
    expect(first).toContain("garage29@demo.example");
    expect(first).not.toContain("garage30@demo.example");
    expect(first.match(/class="account-row"/g)).toHaveLength(20);
  });

  it("does not allow a stale suspension after staff restore an account", async () => {
    const { staff, id } = await approve();
    const url = new URL("https://portal.example/staff/accounts");
    const stale = form({ action: "suspend", version: String(account()!.status_version) });
    const garage = await login(email, password);
    await changePassword(db, garage.browser, garage.session, newPassword());
    expect(await readSession(db, garage.browser)).toBeNull();
    expect(String(account()!.status_version)).toBe(stale.get("version"));
    expect((await accountDirectory(db, staff.session, url, id, stale)).status).toBe(303);
    await manageAccount(db, staff.session, id, "restore");
    expect((await accountDirectory(db, staff.session, url, id, stale)).status).toBe(409);
    expect(account()?.status).toBe("active");
  });

  it("preserves existing sessions and protects every public demo account", async () => {
    expect((await readSession(db, request(oldCookie)))?.user.id).toBe("harbour");
    const staff = await login();
    const seeds = sqlite.prepare("SELECT id, email FROM users WHERE status = 'active'").all();
    expect(seeds).toHaveLength(4);
    for (const seed of seeds) {
      const id = String(seed.id);
      expect(isDemoAccount(id)).toBe(true);
      const { session } = await login(String(seed.email));
      await expect(changePassword(db, request(), session, newPassword(demoPassword))).rejects.toMatchObject({ status: 403 });
      await expect(manageAccount(db, staff.session, id, "suspend")).rejects.toMatchObject({ status: 403 });
      expect(await authenticate(db, String(seed.email), demoPassword)).toMatchObject({ id });
    }
  });

  it("stores only salted credentials and returns the same result for existing email addresses", async () => {
    await expect(registerAccount(db, request(), registration({ email: "  GARAGE+TEST@DEMO.EXAMPLE " })))
      .resolves.toBeUndefined();
    const first = account()!;
    expect(first).toMatchObject({ name: "King's Motors & Co", email, role: "trade", status: "pending", tier: "Bronze" });
    expect(first.password_salt).toMatch(/^[a-f0-9]{32}$/);
    expect(first.password_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(first)).not.toContain(password);
    expect(await authenticate(db, email, password)).toBeNull();
    const duplicate = registration({ name: "Another garage", password: replacement, confirm: replacement });
    await expect(registerAccount(db, request(), duplicate)).resolves.toBeUndefined();
    expect(account()).toEqual(first);
    await expect(registerAccount(db, request(), registration({ email: "STAFF@ballykeel.example" })))
      .resolves.toBeUndefined();
    await registerAccount(db, request(), registration({ email: "another@demo.example" }));
    const second = sqlite.prepare("SELECT * FROM users WHERE email = 'another@demo.example'").get()!;
    expect(second.password_salt).not.toBe(first.password_salt);
    expect(second.password_hash).not.toBe(first.password_hash);
  });

  it("validates the submitted fields and refuses client-selected access or repeated fields", async () => {
    const invalid: Record<string, string>[] = [
      { name: " " }, { name: "a".repeat(101) }, { name: "Bad\0Name" }, { name: "<script>" },
      { email: "no-domain" }, { email: "a@bad-.example" }, { email: "a..b@demo.example" },
      { email: "a@b@c.example" }, { email: "a".repeat(65) + "@demo.example" },
      { email: "a@" + "long.".repeat(51) + "example" },
      { password: "too short", confirm: "too short" }, { confirm: "different" },
      { password: "a".repeat(129), confirm: "a".repeat(129) },
    ];
    for (const [i, fields] of invalid.entries()) {
      await expect(registerAccount(db, request("", i + 2), registration(fields))).rejects.toMatchObject({ status: 422 });
    }
    const unexpected: Record<string, string>[] = [{ role: "staff" }, { status: "active" }, { tier: "Gold" }];
    for (const extra of unexpected) {
      await expect(registerAccount(db, request(), registration(extra))).rejects.toMatchObject({ status: 400 });
    }
    const repeated = registration();
    repeated.append("email", "shadow@demo.example");
    await expect(registerAccount(db, request(), repeated)).rejects.toMatchObject({ status: 400 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM users").get()?.n).toBe(4);
  });

  it("limits registration per address separately from login and resets after the window", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(600_000);
    for (let i = 0; i < 8; i++) await registerAccount(db, request(), registration());
    await expect(registerAccount(db, request(), registration())).rejects.toMatchObject({ status: 429, retryAfter: 600 });
    expect((await countLoginAttempt(db, request())).allowed).toBe(true);
    await expect(registerAccount(db, request("", 2), registration())).resolves.toBeUndefined();
    clock.mockReturnValue(1_200_000);
    await expect(registerAccount(db, request(), registration())).resolves.toBeUndefined();
  });

  it("requires a live staff session and allows a rejected garage to submit a fresh request", async () => {
    await registerAccount(db, request(), registration());
    const id = String(account()!.id);
    const garage = await readSession(db, request(oldCookie));
    const staff = await login();
    await expect(manageAccount(db, garage!, id, "approve")).rejects.toMatchObject({ status: 403 });
    await expect(manageAccount(db, staff.session, id, "constructor")).rejects.toMatchObject({ status: 400 });
    await expect(manageAccount(db, staff.session, id, "suspend")).rejects.toMatchObject({ status: 409 });
    await manageAccount(db, staff.session, id, "reject");
    expect(account()).toBeUndefined();
    await registerAccount(db, request(), registration());
    const freshId = String(account()!.id);
    expect(freshId).not.toBe(id);
    await expect(manageAccount(db, staff.session, id, "approve")).rejects.toMatchObject({ status: 409 });
    await endSession(db, staff.browser, staff.session);
    await expect(manageAccount(db, staff.session, freshId, "approve")).rejects.toMatchObject({ status: 409 });
    expect(account()?.status).toBe("pending");
  });

  it("invalidates sessions and outstanding login checks across suspension and restoration", async () => {
    const { staff, id } = await approve();
    const first = await login(email, password);
    const second = await login(email, password);
    expect(first.session.user).toMatchObject({ id, role: "trade", tier: "Bronze" });
    await expect(manageAccount(db, staff.session, id, "reject")).rejects.toMatchObject({ status: 409 });
    await manageAccount(db, staff.session, id, "suspend");
    expect(account()?.status).toBe("suspended");
    expect(await authenticate(db, email, password)).toBeNull();
    expect(await readSession(db, first.browser)).toBeNull();
    expect(sqlite.prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?").get(id)?.n).toBe(0);
    await manageAccount(db, staff.session, id, "restore");
    expect(await readSession(db, second.browser)).toBeNull();
    const attempt = await countLoginAttempt(db, staff.browser);
    expect(await startSession(db, staff.browser, first.user, attempt)).toBeNull();
    expect(await readSession(db, staff.browser)).toEqual(staff.session);
    expect(await authenticate(db, email, password)).toMatchObject({ id });
  });

  it("requires the current password and signs out all devices without allowing a stale login", async () => {
    const { staff, id } = await approve();
    const first = await login(email, password);
    const second = await login(email, password);
    await expect(changePassword(db, first.browser, first.session, newPassword("incorrect"))).rejects.toMatchObject({ status: 422 });
    expect(await readSession(db, second.browser)).toEqual(second.session);
    const priorSalt = account()!.password_salt;
    await changePassword(db, first.browser, first.session, newPassword());
    expect(account()!.password_salt).not.toBe(priorSalt);
    expect(await readSession(db, first.browser)).toBeNull();
    expect(await readSession(db, second.browser)).toBeNull();
    expect(await authenticate(db, email, password)).toBeNull();
    expect(await authenticate(db, email, replacement)).toMatchObject({ id });
    const attempt = await countLoginAttempt(db, request());
    expect(await startSession(db, request(), first.user, attempt)).toBeNull();
    expect(await readSession(db, staff.browser)).toEqual(staff.session);
  });

  it("abandons a password change if the session expires during password verification", async () => {
    await approve();
    const garage = await login(email, password);
    const expiring: Database = {
      batch: statements => db.batch(statements),
      prepare(query) {
        if (query.includes("UPDATE users SET password_salt")) {
          sqlite.prepare("UPDATE sessions SET expires_at = 0 WHERE token_hash = ?").run(garage.session.tokenHash);
        }
        return db.prepare(query);
      },
    };
    await expect(changePassword(expiring, garage.browser, garage.session, newPassword())).rejects.toMatchObject({ status: 409 });
    expect(await authenticate(db, email, password)).not.toBeNull();
  });
});
