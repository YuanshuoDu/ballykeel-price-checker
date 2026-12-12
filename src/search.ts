import { SEARCH_LIMIT, type Part } from './catalogue.js';
import type { Database } from './database.js';

type SearchPage = { parts: Part[]; total: number; page: number; pages: number };

export async function findParts(
  db: Database,
  query: string,
  inStockOnly: boolean,
  page: number,
): Promise<SearchPage> {
  const text = query.trim().toLowerCase();
  const terms = text.match(/\S+/g) ?? [];
  const requested = Number.isSafeInteger(page) && page > 0 ? page : 1;

  // Match every word somewhere on the same part. Keep the original code for
  // literal punctuation searches and a compact copy for entries like BRK1042.
  // Compute the count and clamp the offset in the same catalogue snapshot.
  const { results } = await db.prepare(`
    WITH searchable AS (
      SELECT *, lower(part_number) AS code,
        lower(replace(replace(replace(replace(part_number, '-', ''), '_', ''), '.', ''), '/', '')) AS compact
      FROM parts
      WHERE ?1 = 0 OR stock > 0
    ), matches AS MATERIALIZED (
      SELECT * FROM searchable
      WHERE NOT EXISTS (
        SELECT 1 FROM json_each(?2) AS term
        WHERE instr(code, term.value) = 0 AND instr(compact, term.value) = 0
          AND instr(lower(description), term.value) = 0
      )
    ), summary AS (
      SELECT count(*) AS total FROM matches
    )
    SELECT part_number AS partNumber, description, list_price_cents AS listPriceCents, stock, total
    FROM matches CROSS JOIN summary
    ORDER BY CASE
      WHEN code = ?3 THEN 0
      WHEN compact = ?4 THEN 1
      WHEN instr(code, ?3) = 1 OR instr(compact, ?4) = 1 THEN 2
      ELSE 3
    END, part_number
    LIMIT ${SEARCH_LIMIT}
    OFFSET min(?5, (SELECT (total - 1) / ${SEARCH_LIMIT} FROM summary)) * ${SEARCH_LIMIT}
  `).bind(Number(inStockOnly), JSON.stringify(terms), text, terms.join(''), requested - 1)
    .all<Part & { total: number }>();

  const total = results[0]?.total ?? 0;
  const pages = Math.ceil(total / SEARCH_LIMIT);
  return {
    parts: results.map(({ total, ...part }) => part),
    total,
    page: Math.min(requested, pages || 1),
    pages,
  };
}
