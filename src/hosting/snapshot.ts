import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import portal, { signInPage } from "../index.js";
import { SqliteDatabase } from "./sqlite.js";

export interface SnapshotStore {
  read(forWrite?: boolean): Promise<{ data: Uint8Array; etag: string } | null>;
  // Return false only for a competing write. A timeout has an unknown outcome.
  save(data: Uint8Array, previousEtag?: string): Promise<boolean>;
}

async function migrate(sqlite: DatabaseSync, fresh: boolean) {
  // Snapshots from the original release contain the first two migrations
  // but predate the use of SQLite's user_version field.
  const version = Number(sqlite.prepare("PRAGMA user_version").get()?.user_version);
  if (version >= 6) return;
  const files = fresh ? ["0001_schema.sql", "0002_demo_data.sql"] : [];
  if (version < 3) files.push("0003_search_examples.sql");
  if (version < 4) files.push("0004_accounts.sql");
  if (version < 5) files.push("0005_commerce.sql");
  files.push("0006_recovery.sql");
  for (const file of files) {
    sqlite.exec(await readFile(join(process.cwd(), "migrations", file), "utf8"));
  }
  sqlite.exec("PRAGMA user_version = 6");
}

function changes(sqlite: DatabaseSync) {
  return sqlite.prepare("SELECT total_changes() AS n").get()?.n;
}

export async function serveSnapshot(request: Request, store: SnapshotStore): Promise<Response> {
  if ((request.method === "HEAD" || request.method === "GET") &&
      new URL(request.url).pathname === "/" && !request.headers.get("Cookie")) {
    return signInPage(request.method, new URL(request.url).searchParams.get("notice"));
  }

  const dir = await mkdtemp(join(tmpdir(), "ballykeel-"));
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const file = join(dir, `request-${attempt}.sqlite`);
      const current = await store.read(request.method === "POST");
      if (current) await writeFile(file, current.data, { mode: 0o600 });
      const sqlite = new DatabaseSync(file);
      let response: Response;
      try {
        // Upgrade the isolated copy first. Only a subsequent application write
        // can publish this copy under the snapshot's original version.
        await migrate(sqlite, !current);
        const before = changes(sqlite);
        response = await portal.fetch(request.clone(), { DB: new SqliteDatabase(sqlite) });
        if (response.status >= 500 || changes(sqlite) === before) return response;
      } finally {
        sqlite.close();
      }

      // Re-evaluate the session, CSRF token and catalogue revision on a conflict.
      if (await store.save(await readFile(file), current?.etag)) return response;
    }
    return new Response("The portal is busy. Please try again.", {
      status: 503,
      headers: { "Retry-After": "2", "Cache-Control": "no-store" },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
