import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { serveSnapshot, type SnapshotStore } from "../src/hosting/snapshot";

const origin = "https://portal.example";

// Each migration case builds an older on-disk snapshot and exercises the hosted login flow.
describe("hosted search catalogue migration", { timeout: 30_000 }, () => {
  let file: string;
  let writes: number;
  const store: SnapshotStore = {
    async read() {
      return existsSync(file) ? { data: readFileSync(file), etag: String(writes) } : null;
    },
    async save(data, etag) {
      expect(etag).toBe(existsSync(file) ? String(writes) : undefined);
      writeFileSync(file, data);
      writes++;
      return true;
    },
  };

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), "portal-migration-"));
    file = join(dir, "snapshot.sqlite");
    writes = 0;
    return () => rmSync(dir, { recursive: true, force: true });
  });

  function inspect(run: (db: DatabaseSync) => void) {
    const db = new DatabaseSync(file);
    try {
      // Prepare older snapshots in one transaction, including all their schema changes.
      db.exec("BEGIN");
      run(db);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  }

  function visit(path: string, cookie = "", fields?: Record<string, string>) {
    return serveSnapshot(new Request(origin + path, {
      method: fields ? "POST" : "GET",
      headers: { origin, cookie },
      body: fields ? new URLSearchParams(fields) : undefined,
    }), store);
  }

  async function staffLogin() {
    const response = await visit("/login", "", {
      email: "staff@ballykeel.example", password: "BallykeelDemo2026!",
    });
    expect(response.status).toBe(303);
    return response.headers.get("set-cookie")!.split(";")[0];
  }

  it("initialises all 40 parts and four accounts and avoids invalidating reviews on a no-op migration", async () => {
    await staffLogin();
    inspect(db => {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(16);
      expect(db.prepare("SELECT sum(status_version) AS n FROM users").get()?.n).toBe(0);
      expect(db.prepare("SELECT count(*) AS n FROM parts").get()?.n).toBe(40);
      expect(db.prepare("SELECT count(*) AS n FROM users").get()?.n).toBe(4);
      const state = db.prepare("SELECT revision, undo_available FROM catalogue_state");
      expect(state.get()).toEqual({ revision: 1, undo_available: 0 });
      db.exec(readFileSync("migrations/0003_search_examples.sql", "utf8"));
      expect(state.get()).toEqual({ revision: 1, undo_available: 0 });
    });
  });

  it("upgrades a version 3 demo without reseeding removed parts or losing the existing garage", async () => {
    inspect(db => {
      for (const migration of ["0001_schema", "0002_demo_data", "0003_search_examples"]) {
        db.exec(readFileSync("migrations/" + migration + ".sql", "utf8"));
      }
      db.exec("PRAGMA user_version = 3; UPDATE users SET tier = 'Gold' WHERE id = 'lee'; DELETE FROM parts WHERE part_number = 'BRK-1043';");
    });
    const response = await visit("/login", "", { email: "lee@demo.example", password: "BallykeelDemo2026!" });
    expect(response.status).toBe(303);
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    expect(await (await visit("/cart", cookie)).text()).toContain("Your cart is empty");
    expect(await (await visit("/orders", cookie)).text()).toContain("No orders here yet");
    inspect(db => {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(16);
      expect(db.prepare("SELECT count(*) AS n FROM parts").get()?.n).toBe(39);
      expect(db.prepare("SELECT tier, status FROM users WHERE id = 'lee'").get()).toEqual({ tier: 'Gold', status: 'active' });
      expect(db.prepare("SELECT count(*) AS n FROM recovery_codes").get()?.n).toBe(0);
    });
  });

  it("keeps live stock, cart quantities and collection receipts when upgrading the ordering portal", async () => {
    const id = "32c0a943-6111-482a-924f-56bd1c11885f";
    inspect(db => {
      for (const migration of ["0001_schema", "0002_demo_data", "0003_search_examples", "0004_accounts",
        "0005_commerce", "0006_recovery"]) {
        db.exec(readFileSync("migrations/" + migration + ".sql", "utf8"));
      }
      db.exec(`
        PRAGMA user_version = 6;
        UPDATE parts SET stock = 7 WHERE part_number = 'BRK-1042';
        INSERT INTO cart_items VALUES ('harbour', 'BRK-1042', 2);
        INSERT INTO orders VALUES ('${id}', 'harbour', 'Example Garage', 'harbour@demo.example', 'Bronze',
          'Collected', 4680, 1, 'old-token', unixepoch(), unixepoch(), NULL);
        INSERT INTO order_items VALUES ('${id}', 'BRK-1042', 'Historical pads', 1, 5200, 4680);
      `);
    });
    const staff = await staffLogin();
    const receipt = await (await visit("/staff/orders/" + id, staff)).text();
    expect(receipt).toContain("Historical pads");
    expect(receipt).toContain("VAT was not recorded for this order.");
    expect(receipt).not.toContain("Total incl. VAT");
    const print = await (await visit("/staff/orders/" + id + "?print=1", staff)).text();
    expect(print).toContain("Total ex VAT");
    expect(print).not.toContain("VAT (23%)");
    expect(receipt).toContain("Collection status");
    expect(receipt).toContain("€46.80");
    expect(receipt).toContain("Bronze discount (10%)");
    expect((await visit("/staff/inventory", staff)).status).toBe(200);
    inspect(db => {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(16);
      expect(db.prepare("SELECT stock FROM parts WHERE part_number='BRK-1042'").get()?.stock).toBe(7);
      expect(db.prepare("SELECT quantity FROM cart_items WHERE user_id='harbour'").get()?.quantity).toBe(2);
      expect(db.prepare("SELECT count(*) AS n FROM inventory_log").get()?.n).toBe(0);
      expect(db.prepare("SELECT count(*) AS n FROM coupons").get()?.n).toBe(2);
    });
  });

  it("upgrades an old snapshot on its next write and preserves sessions, edits and undo", async () => {
    const token = "b".repeat(64);
    const cookie = "ballykeel_session=" + token;
    inspect(db => {
      db.exec(readFileSync("migrations/0001_schema.sql", "utf8"));
      db.exec(readFileSync("migrations/0002_demo_data.sql", "utf8"));
      db.exec(`
        UPDATE users SET tier = 'Gold' WHERE id = 'harbour';
        INSERT INTO parts VALUES ('BRK-1043', 'Custom pads', 10000, 4);
        INSERT INTO catalogue_undo (part_number) VALUES ('BRK-1043');
        UPDATE catalogue_state SET revision = 8, undo_available = 1;
        INSERT INTO catalogue_previews (id, actor_id, revision, parts_json, expires_at)
        VALUES ('old', 'staff', 8, '[]', unixepoch() + 600);
      `);
      db.prepare("INSERT INTO sessions VALUES (?, 'harbour', 'test', unixepoch() + 600)")
        .run(createHash("sha256").update(token).digest("hex"));
    });

    expect(await (await visit("/trade?q=WPR-1800", cookie)).text()).toContain("Front wiper 18 inch");
    expect(writes).toBe(0);
    inspect(db => expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(0));
    const staff = await staffLogin();
    expect(writes).toBe(1);
    expect(await (await visit("/trade?q=BRK-1043", cookie)).text()).toContain("€80.00");
    inspect(db => {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(16);
      expect(db.prepare("SELECT revision, undo_available FROM catalogue_state").get())
        .toEqual({ revision: 9, undo_available: 1 });
    });
    const html = await (await visit("/staff", staff)).text();
    const csrf = html.match(/name="csrf" value="([^"]+)"/)![1];
    expect((await visit("/staff/import", staff, { csrf, previewId: "old" })).status).toBe(409);
    expect((await visit("/staff/undo", staff, { csrf, revision: "9" })).status).toBe(303);
    // Undo removed the user-supplied part. Later writes must not re-seed that code.
    await staffLogin();
    inspect(db => {
      expect(db.prepare("SELECT * FROM parts WHERE part_number = 'BRK-1043'").get()).toBeUndefined();
      expect(db.prepare("SELECT count(*) AS n FROM parts").get()?.n).toBe(39);
    });
  });
});
