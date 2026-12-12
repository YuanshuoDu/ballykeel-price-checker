import { describe, expect, it } from "vitest";
import { serveSnapshot, type SnapshotStore } from "../src/hosting/snapshot";

const origin = "https://portal.example";
const password = "BallykeelDemo2026!";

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

describe("hosted SQLite snapshots", () => {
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
});
