import { DatabaseSync } from "node:sqlite";
import type { Database, Parameter, Statement } from "../database.js";

// Each request owns a separate database file. The calling code publishes it
// only after the whole request has completed successfully.
export class SqliteDatabase implements Database {
  constructor(private readonly sqlite: DatabaseSync) {}

  prepare(query: string): Statement {
    const prepared = this.sqlite.prepare(query);
    const bind = (...values: Parameter[]): Statement => ({
      bind,
      first: async <T>() => (prepared.get(...values) as T | undefined) ?? null,
      run: async () => ({
        results: [],
        meta: { changes: Number(prepared.run(...values).changes) },
      }),
      all: async <T>() => {
        // Batch writes can use RETURNING as well as a changed-row count.
        const results = prepared.all(...values) as T[];
        const changes = Number(this.sqlite.prepare("SELECT changes() AS n").get()?.n);
        return { results, meta: { changes } };
      },
    });
    return bind();
  }

  async batch<T>(statements: Statement[]) {
    this.sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all<T>());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}
