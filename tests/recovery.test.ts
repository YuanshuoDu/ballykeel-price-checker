import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changePassword } from "../src/accounts";
import { authenticate, countLoginAttempt, createPassword, readSession, startSession } from "../src/auth";
import type { Database } from "../src/database";
import { SqliteDatabase } from "../src/hosting/sqlite";
import { createRecoveryCode, resetPassword } from "../src/recovery";

const email = "workshop@demo.example";
const current = "Original workshop password";
const replacement = "Replacement workshop password";
const invalid = { status: 422, message: "The email address or recovery code is invalid or expired." };
const anonymous = new Request("https://portal.example/");

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function resetForm(code: string, password = replacement, address = email) {
  return form({ email: address, code, password, confirm: password });
}

describe("one-time password recovery", () => {
  let sqlite: DatabaseSync;
  let db: Database;

  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    for (const file of [
      "0001_schema", "0002_demo_data", "0003_search_examples", "0004_accounts", "0005_commerce", "0006_recovery",
    ]) {
      sqlite.exec(readFileSync(`migrations/${file}.sql`, "utf8"));
    }
    db = new SqliteDatabase(sqlite);
    const { salt, hash } = await createPassword(current);
    sqlite.prepare(`
      INSERT INTO users (id, name, email, password_salt, password_hash, role, tier, status)
      VALUES ('workshop', 'Workshop', ?, ?, ?, 'trade', 'Silver', 'active')
    `).run(email, salt, hash);
    return () => {
      vi.restoreAllMocks();
      sqlite.close();
    };
  });

  async function signIn(address = email, password = current) {
    const attempt = await countLoginAttempt(db, anonymous);
    const verified = await authenticate(db, address, password);
    const cookie = await startSession(db, anonymous, verified!, attempt);
    const browser = new Request(anonymous.url, { headers: { cookie: cookie!.split(";")[0] } });
    const session = (await readSession(db, browser))!;
    const fields = form({ csrf: session.csrf, current: password });
    const issue = () => createRecoveryCode(db, browser, session, fields);
    return { browser, session, verified: verified!, fields, issue };
  }

  it("only stores a digest, expires after 90 days and replaces the previous code", async () => {
    const garage = await signIn();
    const first = await garage.issue();
    const code = await garage.issue();
    expect(code).toMatch(/^[A-F0-9]{4}(-[A-F0-9]{4}){7}$/);
    expect(code).not.toBe(first);
    const rows = sqlite.prepare("SELECT *, expires_at - unixepoch() AS ttl FROM recovery_codes").all();
    expect(rows).toHaveLength(1);
    expect(rows[0].code_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(rows).toLowerCase()).not.toContain(code.toLowerCase().replaceAll("-", ""));
    expect(rows[0].ttl).toBeLessThanOrEqual(90 * 86400);
    expect(rows[0].ttl).toBeGreaterThan(90 * 86400 - 10);
    await expect(resetPassword(db, anonymous, resetForm(first))).rejects.toMatchObject(invalid);
    sqlite.exec("UPDATE recovery_codes SET expires_at = unixepoch()");
    await expect(resetPassword(db, anonymous, resetForm(code))).rejects.toMatchObject(invalid);
    expect(await readSession(db, garage.browser)).toEqual(garage.session);
  });

  it("accepts copied codes and resets only once, revoking every session and pre-reset login", async () => {
    const first = await signIn();
    const second = await signIn();
    const code = await first.issue();
    const copied = "  " + code.toLowerCase().replaceAll("-", " ‑\n") + " ";
    await resetPassword(db, anonymous, resetForm(copied, replacement, " WORKSHOP@DEMO.EXAMPLE "));
    expect(await readSession(db, first.browser)).toBeNull();
    expect(await readSession(db, second.browser)).toBeNull();
    expect(await startSession(db, anonymous, second.verified, await countLoginAttempt(db, anonymous))).toBeNull();
    expect(await authenticate(db, email, current)).toBeNull();
    expect((await signIn(email, replacement)).session.user).toMatchObject({ id: "workshop", tier: "Silver" });
    expect(sqlite.prepare("SELECT * FROM recovery_codes").get()).toBeUndefined();
    await expect(resetPassword(db, anonymous, resetForm(code, current))).rejects.toMatchObject(invalid);
  });

  it("requires a current session, matching CSRF token and correct current password at issuance", async () => {
    const garage = await signIn();
    const issue = (csrf: string, password: string) =>
      createRecoveryCode(db, garage.browser, garage.session, form({ csrf, current: password }));
    await expect(issue("incorrect", current)).rejects.toMatchObject({ status: 403 });
    await expect(issue(garage.session.csrf, "incorrect")).rejects.toMatchObject({ status: 422 });
    const expiring: Database = {
      batch: statements => db.batch(statements),
      prepare(query) {
        if (query.includes("INSERT INTO recovery_codes")) sqlite.exec("DELETE FROM sessions");
        return db.prepare(query);
      },
    };
    await expect(createRecoveryCode(expiring, garage.browser, garage.session, garage.fields))
      .rejects.toMatchObject({ status: 409 });
    await expect(garage.issue()).rejects.toMatchObject({ status: 422 });
    expect(sqlite.prepare("SELECT * FROM recovery_codes").get()).toBeUndefined();
  });

  it("protects shared accounts and returns one credential error for failed lookups", async () => {
    const shared = await signIn("harbour@demo.example", "BallykeelDemo2026!");
    await expect(shared.issue()).rejects.toMatchObject({ status: 403 });
    const code = await (await signIn()).issue();
    for (const address of ["unknown@demo.example", "missing-domain", "staff@ballykeel.example"]) {
      await expect(resetPassword(db, anonymous, resetForm(code, replacement, address))).rejects.toMatchObject(invalid);
    }
    await expect(resetPassword(db, anonymous, resetForm("0".repeat(32)))).rejects.toMatchObject(invalid);
    await expect(resetPassword(db, anonymous, resetForm("not a code"))).rejects.toMatchObject(invalid);
    sqlite.exec("UPDATE recovery_codes SET user_id = 'harbour'");
    await expect(resetPassword(db, anonymous, resetForm(code, replacement, "harbour@demo.example")))
      .rejects.toMatchObject(invalid);
    expect(await readSession(db, shared.browser)).toEqual(shared.session);
  });

  it("keeps the code usable after invalid passwords and discards it on a password or access change", async () => {
    const garage = await signIn();
    const code = await garage.issue();
    const mismatch = resetForm(code);
    mismatch.set("confirm", "incorrect");
    for (const fields of [resetForm(code, "short"), resetForm(code, current), mismatch]) {
      await expect(resetPassword(db, anonymous, fields)).rejects.toMatchObject({ status: 422 });
    }
    expect(sqlite.prepare("SELECT count(*) AS n FROM recovery_codes").get()?.n).toBe(1);
    const update = form({ csrf: garage.session.csrf, current, password: replacement, confirm: replacement });
    await changePassword(db, garage.browser, garage.session, update);
    expect(sqlite.prepare("SELECT * FROM recovery_codes").get()).toBeUndefined();
    await expect(resetPassword(db, anonymous, resetForm(code, current))).rejects.toMatchObject(invalid);
    const next = await (await signIn(email, replacement)).issue();
    sqlite.exec("UPDATE users SET status = 'suspended' WHERE id = 'workshop'");
    sqlite.exec("UPDATE users SET status = 'active' WHERE id = 'workshop'");
    await expect(resetPassword(db, anonymous, resetForm(next, current))).rejects.toMatchObject(invalid);
    expect(await authenticate(db, email, replacement)).not.toBeNull();
  });

  it("allows exactly one of two simultaneous resets with the same code", async () => {
    const code = await (await signIn()).issue();
    const choices = [replacement, "Second replacement passphrase"];
    const results = await Promise.allSettled(choices.map(password => resetPassword(db, anonymous, resetForm(code, password))));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: invalid });
    const winner = results.findIndex(result => result.status === "fulfilled");
    expect(await authenticate(db, email, choices[winner])).not.toBeNull();
    expect(await authenticate(db, email, choices[1 - winner])).toBeNull();
  });

  it("limits both entry points independently of normal sign-in", async () => {
    const garage = await signIn();
    vi.spyOn(Date, "now").mockReturnValue(Math.floor(Date.now() / 600_000) * 600_000);
    const wrong = form({ csrf: garage.session.csrf, current: "wrong" });
    for (let i = 0; i < 8; i++) {
      await expect(resetPassword(db, anonymous, resetForm("invalid"))).rejects.toMatchObject(invalid);
      await expect(createRecoveryCode(db, garage.browser, garage.session, wrong)).rejects.toMatchObject({ status: 422 });
    }
    const limited = { status: 429, retryAfter: 600 };
    await expect(resetPassword(db, anonymous, resetForm("invalid"))).rejects.toMatchObject(limited);
    await expect(garage.issue()).rejects.toMatchObject(limited);
    expect((await countLoginAttempt(db, anonymous)).allowed).toBe(true);
  });
});
