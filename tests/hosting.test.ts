import { describe, expect, it } from "vitest";
import { serveSnapshot, type SnapshotStore } from "../src/hosting/snapshot";

const origin = "https://portal.example";
const password = "BallykeelDemo2026!";

function hiddenInput(html: string, name: string) {
  const value = html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
  expect(value, `Missing ${name} field`).toBeTruthy();
  return value!;
}

function demo() {
  let latest: { data: Uint8Array; etag: string } | null = null;
  const store: SnapshotStore = {
    async read() {
      return latest;
    },
    async save(data, etag) {
      if (etag !== latest?.etag) return false;
      latest = { data, etag: crypto.randomUUID() };
      return true;
    },
  };
  function visit(path: string, cookie = "", fields?: Record<string, string>) {
    const request = new Request(origin + path, {
      method: fields ? "POST" : "GET",
      headers: { origin, cookie },
      body: fields ? new URLSearchParams(fields) : undefined,
    });
    return serveSnapshot(request, store);
  }
  async function login(email: string, cookie = "") {
    const response = await visit("/login", cookie, { email, password });
    expect(response.status).toBe(303);
    const header = response.headers.get("set-cookie")!;
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    return header.split(";")[0];
  }
  return { visit, login, store };
}

async function reviewedCart() {
  const app = demo();
  const cookie = await app.login("harbour@demo.example");
  const csrf = hiddenInput(await (await app.visit("/cart", cookie)).text(), "csrf");
  const add = await app.visit("/cart/add", cookie, { csrf, partNumber: "BRK-1042", previous: "0" });
  expect(add.status).toBe(303);
  const review = await app.visit("/cart/review", cookie, { csrf });
  const html = await review.text();
  expect(html).toContain("€46.80");
  return { ...app, cookie, csrf, quote: hiddenInput(html, "quote") };
}

// These integration tests open multiple on-disk databases and run real password checks.
describe("hosted SQLite snapshots", { timeout: 30_000 }, () => {
  it("keeps column inspection private and read-only and binds approval to the staged rows", async () => {
    const { visit, login, store } = demo();
    const staff = await login("staff@ballykeel.example");
    const garage = await login("harbour@demo.example");
    const csrf = hiddenInput(await (await visit("/staff", staff)).text(), "csrf");
    const blank = await visit("/staff/sample.csv?blank=1", staff);
    expect(await blank.text()).toBe("part_number,description,list_price,stock\r\n");
    expect((await visit("/staff/sample.csv?blank=1", garage)).status).toBe(403);
    const upload = (path: string, cookie: string, token: string) => {
      const body = new FormData();
      body.set("csrf", token);
      body.set("catalogue", new File(["SKU;Name;Price;Qty\nNEW-29;Lamp;€ 1,45;7"], "supplier.csv"));
      return serveSnapshot(new Request(origin + path, { method: "POST", headers: { origin, cookie }, body }), store);
    };
    const saved = await store.read();
    expect((await upload("/staff/columns", garage, csrf)).status).toBe(403);
    expect((await upload("/staff/columns", staff, "wrong")).status).toBe(403);
    const columns = await upload("/staff/columns", staff, csrf);
    expect(await columns.json()).toMatchObject([{ match: "part_number" }, { match: "description" }, { match: "list_price" }, { match: "stock" }]);
    expect(await store.read()).toBe(saved);
    const preview = await upload("/staff/preview", staff, csrf);
    const previewId = hiddenInput(await preview.text(), "previewId");
    expect((await visit("/staff/import", staff, { csrf, previewId })).status).toBe(409);
    expect((await visit("/staff/import", staff, { csrf, previewId, acknowledge: "yes" })).status).toBe(303);
    const history = await (await visit("/staff/uploads", staff)).text();
    expect(history).toContain("supplier.csv");
    const detail = history.match(/href="(\/staff\/uploads\/\d+)"/)![1];
    expect(await (await visit(detail, staff)).text()).toContain("€1.45");
    expect((await visit(detail, garage)).status).toBe(403);
  });

  it("only confirms a quick add after the cart write survives snapshot contention", async () => {
    const { visit, login, store } = demo();
    const cookie = await login("harbour@demo.example");
    const csrf = hiddenInput(await (await visit("/trade", cookie)).text(), "csrf");
    const add = (previous: string, quantity: string, token = csrf) =>
      serveSnapshot(new Request(origin + "/cart/add", {
        method: "POST", headers: { origin, cookie, accept: "application/json" },
        body: new URLSearchParams({ csrf: token, partNumber: "BRK-1042", previous, quantity }),
      }), store);
    expect((await add("0", "2", "invalid")).status).toBe(403);
    expect((await add("0", "0")).status).toBe(422);
    const responses = await Promise.all([add("0", "2"), add("0", "2")]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const added = responses.find(r => r.ok)!;
    expect(added.headers.get("cache-control")).toContain("no-store");
    expect(await added.json()).toEqual({ partNumber: "BRK-1042", stock: 22, quantity: 2, itemCount: 2 });
    expect(await responses.find(r => !r.ok)!.json()).toMatchObject({ message: expect.stringContaining("cart changed") });
    expect((await add("2", "21")).status).toBe(409);
    expect(await (await add("2", "20")).json()).toMatchObject({ stock: 22, quantity: 22, itemCount: 22 });
    expect((await visit("/trade", cookie)).status).toBe(200);
  });

  it("only deletes a confirmed part at the expected revision and keeps the catalogue in sync", async () => {
    const { visit, login } = demo();
    const staff = await login("staff@ballykeel.example");
    const garage = await login("harbour@demo.example");
    const base = "/staff/inventory";
    const add = await (await visit(base + "/new", staff)).text();
    const csrf = hiddenInput(add, "csrf");
    const input = {
      csrf, revision: hiddenInput(add, "revision"), partNumber: "STK-17/A", description: "Fuel filter",
      price: "14.00", stock: "12", reason: "Supplier delivery",
    };
    const created = await visit(base + "/new", staff, input);
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toContain("part=STK-17%2FA");
    expect((await visit(base + "/new", staff, input)).status).toBe(409);
    const trade = () => visit("/trade?q=STK-17%2FA", garage).then(response => response.text());
    expect(await trade()).toContain("€12.60");
    const remove = base + "/delete";
    const preview = await (await visit(remove + "?part=STK-17%2FA", staff)).text();
    const confirm = { ...input, revision: hiddenInput(preview, "revision"), reason: "Retired" };
    expect((await visit(remove, staff, confirm)).status).toBe(422);
    expect((await visit(remove, staff, { ...input, confirm: input.partNumber })).status).toBe(409);
    expect(await trade()).toContain("€12.60");
    expect((await visit(remove, staff, { ...confirm, confirm: input.partNumber })).status).toBe(303);
    expect(await trade()).not.toContain("€12.60");
    expect((await visit(remove + "?part=STK-17%2FA", staff)).status).toBe(404);
  });

  it("preserves the reviewed VAT in a staff-only print preview without changing the order", async () => {
    const { visit, login, store, cookie, csrf, quote } = await reviewedCart();
    const staff = await login("staff@ballykeel.example");
    const order = await visit("/cart/checkout", cookie, { csrf, quote });
    const print = "/staff" + order.headers.get("location") + "?print=1";
    const previous = await store.read();
    expect((await visit(print, cookie)).status).toBe(403);
    const html = await (await visit(print, staff)).text();
    expect(html).toContain("€46.80");
    expect(html).toContain("€10.76");
    expect(html).toContain("€57.56");
    expect(await store.read()).toBe(previous);
  });

  it("publishes a photo and sale price together across staff and garage requests", async () => {
    const { visit, login, store } = demo();
    const staff = await login("staff@ballykeel.example");
    const garage = await login("harbour@demo.example");
    const editor = await visit("/staff/inventory?part=BRK-1042", staff);
    const csrf = hiddenInput(await editor.text(), "csrf");
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const upload = new FormData();
    upload.set("csrf", csrf);
    upload.set("action", "save");
    upload.set("currentId", "");
    upload.set("partNumber", "BRK-1042");
    upload.set("image", new File([bytes], "part.png", { type: "image/png" }));
    const saved = await serveSnapshot(new Request(origin + "/staff/images", {
      method: "POST", headers: { origin, cookie: staff }, body: upload,
    }), store);
    expect(saved.status).toBe(303);
    const discount = await visit("/staff/discounts", staff, {
      csrf, partNumber: "BRK-1042", action: "save", version: "0", percent: "20", start: "", end: "",
    });
    expect(discount.status).toBe(303);
    const snapshot = await store.read();
    const catalogue = await visit("/trade?q=BRK-1042&view=grid&sale=1", garage);
    const html = await catalogue.text();
    expect(html).toContain("€37.44");
    expect(html).toContain("20% off");
    expect(catalogue.headers.get("set-cookie")).toContain("ballykeel_view=grid");
    const photoUrl = html.match(/src="(\/part-images\/[a-f0-9-]{36})"/)?.[1];
    expect(photoUrl).toBeTruthy();
    const binary = await visit(photoUrl!, garage);
    expect(binary.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await binary.arrayBuffer())).toEqual(bytes);
    expect((await store.read())?.etag).toBe(snapshot?.etag);
  });

  it("serves public link checks and the login form without looking up a database snapshot", async () => {
    const { visit, store } = demo();
    store.read = async () => { throw new Error("Unexpected storage access"); };
    const page = await visit("/");
    const probe = await serveSnapshot(new Request(origin, { method: "HEAD" }), store);
    expect(await page.text()).toContain('action="/login"');
    expect(probe.status).toBe(200);
    expect(probe.headers.get("content-type")).toBe(page.headers.get("content-type"));
    expect(probe.body).toBeNull();
  });

  it("preserves both sign-ins during a write conflict and avoids saving read-only requests", async () => {
    const { visit, login, store } = demo();
    const [bronze, gold] = await Promise.all([login("harbour@demo.example"), login("oak@demo.example")]);
    const before = await store.read();
    expect(await (await visit("/trade?q=BRK-1042", bronze)).text()).toContain("€46.80");
    expect(await (await visit("/trade?q=BRK-1042", gold)).text()).toContain("€41.60");
    expect(await store.read()).toBe(before);
  });

  it("revokes the replaced session while keeping the new session active", async () => {
    const { visit, login } = demo();
    const old = await login("staff@ballykeel.example");
    const current = await login("lee@demo.example", old);
    expect((await visit("/staff", old)).status).toBe(303);
    expect((await visit("/trade", current)).status).toBe(200);
  });

  it("rechecks a stale staff form against the winning version before returning success", async () => {
    const { visit, login } = demo();
    const cookie = await login("staff@ballykeel.example");
    const html = await (await visit("/staff", cookie)).text();
    const csrf = html.match(/name="csrf" value="([^"]+)"/)![1];
    const save = (tier: string) => visit("/staff/customers/harbour/tier", cookie, {
      tier, previousTier: "Bronze", csrf,
    });
    const responses = await Promise.all([save("Gold"), save("Silver")]);
    expect(responses.map((response) => response.status).sort()).toEqual([303, 409]);
  });

  it("does not return a session cookie when storage keeps rejecting the update", async () => {
    const { visit, store } = demo();
    store.save = async () => false;
    const response = await visit("/login", "", { email: "harbour@demo.example", password });
    expect(response.status).toBe(503);
    expect(response.headers.has("set-cookie")).toBe(false);
  });

  it("returns one order across two simultaneous checkouts of the same quote", async () => {
    const { visit, login, store, cookie, csrf, quote } = await reviewedCart();
    const second = await login("harbour@demo.example");
    const secondCsrf = hiddenInput(await (await visit("/cart", second)).text(), "csrf");

    // Both browsers see the same version. The losing write must re-read the winner.
    const read = store.read;
    const original = await read();
    let reads = 0;
    store.read = async () => ++reads <= 2 ? original : read();
    const [a, b] = await Promise.all([
      visit("/cart/checkout", cookie, { csrf, quote }),
      visit("/cart/checkout", second, { csrf: secondCsrf, quote }),
    ]);
    expect(reads).toBeGreaterThan(2);
    expect([a.status, b.status]).toEqual([303, 303]);
    const path = a.headers.get("location")!;
    expect(path).toMatch(/^\/orders\/[a-f0-9-]{36}$/);
    expect(b.headers.get("location")).toBe(path);
    const history = await (await visit("/orders", second)).text();
    expect(history.match(/href="\/orders\/[a-f0-9-]+"/g)).toEqual([`href="${path}"`]);
    expect(await (await visit("/cart", cookie)).text()).toContain("Your cart is empty");
    expect((await visit(path, await login("lee@demo.example"))).status).toBe(404);
  });

  it("requires a fresh review when staff publish a new list price", async () => {
    const { visit, login, cookie, csrf, quote, store } = await reviewedCart();
    const staff = await login("staff@ballykeel.example");
    const staffCsrf = hiddenInput(await (await visit("/staff", staff)).text(), "csrf");
    const csv = "part_number,description,list_price,stock\nBRK-1042,Front brake pads Ford Focus 2015-2018,60.00,22";
    const body = new FormData();
    body.set("csrf", staffCsrf);
    body.set("catalogue", new File([csv], "parts.csv", { type: "text/csv" }));
    const preview = await serveSnapshot(new Request(origin + "/staff/preview", {
      method: "POST", headers: { origin, cookie: staff }, body,
    }), store);
    const previewId = hiddenInput(await preview.text(), "previewId");
    expect((await visit("/staff/import", staff, { csrf: staffCsrf, previewId })).status).toBe(303);
    const updated = await store.read();
    const checkout = await visit("/cart/checkout", cookie, { csrf, quote });
    expect(checkout.status).toBe(409);
    expect(await checkout.text()).toContain("€54.00");
    expect(await store.read()).toBe(updated);
    expect(await (await visit("/orders", cookie)).text()).toContain("No orders here yet");
  });

  it("rejects privileged registration fields and gates new garages on staff approval", async () => {
    const { visit, login } = demo();
    const email = "garage@demo.example";
    const form = { email, name: "Riverside Motors", password, confirm: password };
    expect((await visit("/register", "", { ...form, role: "staff", tier: "Gold" })).status).toBe(400);
    expect((await visit("/register", "", form)).status).toBe(303);
    expect((await visit("/login", "", { email, password })).status).toBe(401);
    const staff = await login("staff@ballykeel.example");
    const pending = await (await visit("/staff/accounts?status=pending", staff)).text();
    expect(pending).toContain(email);
    const path = pending.match(/action="(\/staff\/accounts\/[a-f0-9-]{36})/)![1];
    const approval = await visit(path, staff, { action: "approve", csrf: hiddenInput(pending, "csrf") });
    expect(approval.status).toBe(303);
    const garage = await login(email);
    expect(await (await visit("/trade?q=BRK-1042", garage)).text()).toContain("€46.80");
    expect((await visit("/staff/accounts", garage)).status).toBe(403);
  });
});
