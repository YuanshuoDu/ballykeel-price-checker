import { CsvError, parse } from 'csv-parse/browser/esm/sync';
import type { Database } from './database.js';

export type Part = {
  partNumber: string;
  description: string;
  listPriceCents: number;
  stock: number;
};

export type PartChange = {
  part: Part;
  previous: Part | null;
  kind: 'new' | 'updated' | 'unchanged';
};

export type ImportIssue = { line: number; message: string };

export type CataloguePreview = {
  parts: Part[];
  // Physical start lines of valid records, in file order. The last one wins.
  lines: Map<string, number[]>;
  issues: ImportIssue[];
  duplicateCount: number;
  validRows: number;
};

export class CatalogueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogueError';
  }
}

export const MAX_CATALOGUE_BYTES = 128 * 1024;
export const SEARCH_LIMIT = 30;
const MAX_ROWS = 500;
const PREVIEW_TTL_SECONDS = 15 * 60;
export const CSV_HEADERS = ['part_number', 'description', 'list_price', 'stock'] as const;

export type CatalogueRow = { line: number; record: string[] };

export function readRows(
  source: string,
  options: { delimiter?: string; headerOnly?: boolean; skipBlankRows?: boolean } = {},
): CatalogueRow[] {
  try {
    // A CRLF inside a quoted field must count as one line in the import report.
    const records: unknown = parse(source.replace(/\r\n?/g, '\n'), {
      bom: true,
      delimiter: options.delimiter ?? ',',
      trim: true,
      info: true,
      skip_empty_lines: true,
      skip_records_with_empty_values: options.skipBlankRows ?? false,
      // Read the header and one row past the limit so oversized files fail early.
      to: options.headerOnly ? 1 : MAX_ROWS + 2,
      relax_column_count: true,
    });
    // The sync parser's default type omits the metadata requested by info: true.
    const parsed = records as { record: string[]; info: { lines: number } }[];
    return parsed.map(({ record, info }) => {
      // The parser reports the ending line. Count only embedded newlines so
      // skipped blank records don't shift the next record's starting line.
      const breaks = record.reduce((n, field) => n + (field.match(/\n/g)?.length ?? 0), 0);
      return { line: info.lines - breaks, record };
    });
  } catch (error) {
    if (error instanceof CsvError) {
      const location = typeof error.lines === 'number' ? ` near line ${error.lines}` : '';
      throw new CatalogueError(`The CSV format is invalid${location}. Check the file and upload it again.`);
    }
    throw error;
  }
}

export function readPart(fields: string[]): Part | string {
  const [partNumber, description, priceText, stockText] = fields;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,39}$/.test(partNumber)) {
    return 'Enter a part number of up to 40 letters, digits, hyphens, underscores, dots or slashes.';
  }
  if (!description || description.length > 240) {
    return 'Enter a description between 1 and 240 characters.';
  }
  if (description.includes('\0')) {
    return 'Remove the null character from the description.';
  }
  if (!priceText) return `${partNumber} is missing a list price.`;
  if (!stockText) return `${partNumber} is missing a stock quantity.`;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(priceText)) {
    return 'Enter a list price from 0 to 999999.99 with at most two decimal places.';
  }
  if (!/^\d{1,7}$/.test(stockText) || Number(stockText) > 1_000_000) {
    return 'Enter a stock quantity from 0 to 1000000 as a whole number.';
  }

  const [euros, cents = ''] = priceText.split('.');
  return {
    partNumber: partNumber.toUpperCase(),
    description,
    listPriceCents: Number(euros) * 100 + Number(cents.padEnd(2, '0')),
    stock: Number(stockText),
  };
}

export function parseCatalogue(source: string): CataloguePreview {
  if (new TextEncoder().encode(source).length > MAX_CATALOGUE_BYTES) {
    throw new CatalogueError('Use a CSV file no larger than 128 KB.');
  }
  const [header, ...records] = readRows(source);
  const headers = header?.record.map((value) => value.trim().toLowerCase()) ?? [];
  const columnOrder = CSV_HEADERS.map((header) => headers.indexOf(header));
  if (headers.length !== CSV_HEADERS.length || columnOrder.includes(-1)) {
    throw new CatalogueError('Use exactly these columns: part_number, description, list_price, stock.');
  }
  return previewRows(records, record => record.length === CSV_HEADERS.length
    ? readPart(columnOrder.map((position) => record[position].trim()))
    : 'Use four fields for every row.');
}

export function previewRows(records: CatalogueRow[], convert: (record: string[]) => Part | string): CataloguePreview {
  if (records.length > MAX_ROWS) throw new CatalogueError('Use a file with no more than 500 data rows.');
  const parts = new Map<string, Part>();
  const lines = new Map<string, number[]>();
  const issues: ImportIssue[] = [];
  for (const { record, line } of records) {
    const part = convert(record);
    if (typeof part === 'string') {
      issues.push({ line, message: part });
      continue;
    }

    const history = lines.get(part.partNumber);
    if (history) history.push(line);
    else lines.set(part.partNumber, [line]);
    parts.set(part.partNumber, part);
  }

  const validRows = records.length - issues.length;
  return { parts: [...parts.values()], lines, issues, duplicateCount: validRows - parts.size, validRows };
}

export function changeWarnings({ part, previous, kind }: PartChange): string[] {
  if (kind === 'unchanged') return [];
  const warnings: string[] = [];
  if (part.listPriceCents === 0 && previous?.listPriceCents !== 0) {
    warnings.push('Zero list price');
  } else if (previous && previous.listPriceCents > 0) {
    // Compare integer cents so odd-cent prices need no threshold rounding.
    const delta = part.listPriceCents - previous.listPriceCents;
    if (Math.abs(delta) * 2 >= previous.listPriceCents) {
      warnings.push(delta > 0 ? 'Price up 50% or more' : 'Price down 50% or more');
    }
  }
  if (previous && previous.stock > 0 && part.stock === 0) warnings.push('Stock drops to zero');
  return warnings;
}

type CatalogueStatus = { partCount: number; revision: number; undoAvailable: boolean };

export const UPLOAD_HISTORY_LIMIT = 10;

// Photos and discounts can be added without advancing the stock revision.
// Never let an undo silently cascade to these records.
export const UNDO_SAFE = `NOT EXISTS (
  SELECT 1 FROM catalogue_undo u WHERE u.description IS NULL AND (
    EXISTS (SELECT 1 FROM part_images WHERE part_number = u.part_number)
    OR EXISTS (SELECT 1 FROM part_discounts WHERE part_number = u.part_number)
    OR EXISTS (SELECT 1 FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE i.part_number = u.part_number AND o.status IN ('Submitted','Ready'))
  )
)`;

export async function getCatalogueStatus(db: Database): Promise<CatalogueStatus> {
  const state = await db.prepare(`
    SELECT (SELECT count(*) FROM parts) AS partCount, revision, undo_available AND ${UNDO_SAFE} AS undoAvailable
    FROM catalogue_state WHERE id = 1
  `).first<{ partCount: number; revision: number; undoAvailable: number }>();
  if (!state) throw new Error('Catalogue state is missing.');
  return { ...state, undoAvailable: state.undoAvailable === 1 };
}

export async function prepareCataloguePreview(
  db: Database,
  actorId: string,
  parts: Part[],
  source?: {
    filename: string;
    csv?: CataloguePreview;
    checkMapping?: boolean;
    correction?: { from: number; expectedRevision: number };
  },
): Promise<{ previewId: string; changes: PartChange[] }> {
  if (!parts.length) return { previewId: '', changes: [] };

  // Read the revision and matching parts together. The left join keeps the
  // revision even for a file containing only new parts.
  const { results } = await db.prepare(`
    SELECT state.revision, part.part_number AS partNumber, part.description,
      part.list_price_cents AS listPriceCents, part.stock
    FROM catalogue_state AS state
    LEFT JOIN parts AS part ON part.part_number IN (SELECT value FROM json_each(?))
    WHERE state.id = 1
  `).bind(JSON.stringify(parts.map(part => part.partNumber)))
    .all<{ revision: number } & (Part | { partNumber: null })>();
  if (!results.length) throw new Error('Catalogue state is missing.');
  if (source?.correction && source.correction.expectedRevision !== results[0].revision) {
    throw new CatalogueError('The catalogue changed. Open Upload history and review the latest values.');
  }
  const current = new Map<string, Part>();
  for (const { revision, ...part } of results) {
    if (part.partNumber !== null) current.set(part.partNumber, part);
  }
  const changes = parts.map((part): PartChange => {
    const previous = current.get(part.partNumber);
    if (!previous) return { part, previous: null, kind: 'new' };
    const same = previous.description === part.description &&
      previous.listPriceCents === part.listPriceCents && previous.stock === part.stock;
    return { part, previous, kind: same ? 'unchanged' : 'updated' };
  });
  const pending = changes.filter(change => change.kind !== 'unchanged').map(({ part }) => ({
    ...part, line: source?.csv?.lines.get(part.partNumber)?.at(-1),
  }));
  if (!pending.length) return { previewId: '', changes };

  // A competing import between the read and insert must not attach old
  // comparisons to the new revision. Confirmation checks the revision again.
  const previewId = crypto.randomUUID();
  const [, insert] = await db.batch([
    db.prepare('DELETE FROM catalogue_previews WHERE expires_at <= unixepoch() OR applied_at IS NOT NULL'),
    db.prepare(`
      INSERT INTO catalogue_previews (id, actor_id, revision, parts_json, expires_at,
        filename, skipped, duplicates, flagged, correction_of, check_mapping)
      SELECT ?, ?, revision, ?, unixepoch() + ?, ?, ?, ?, ?, ?, ?
      FROM catalogue_state WHERE id = 1 AND revision = ?
    `).bind(previewId, actorId, JSON.stringify(pending), PREVIEW_TTL_SECONDS,
      source?.filename ?? 'Catalogue upload', source?.csv?.issues.length ?? 0, source?.csv?.duplicateCount ?? 0,
      changes.filter(change => changeWarnings(change).length).length, source?.correction?.from ?? null,
      Number(source?.checkMapping ?? false), results[0].revision),
  ]);
  if (insert.meta.changes !== 1) {
    throw new CatalogueError('The catalogue changed during review. Upload the CSV again to check the latest values.');
  }
  return { previewId, changes };
}

export async function cancelCataloguePreview(db: Database, previewId: string, actorId: string): Promise<void> {
  await db.prepare(`
    DELETE FROM catalogue_previews WHERE id = ? AND actor_id = ? AND applied_at IS NULL
  `).bind(previewId, actorId).run();
}

export async function applyCatalogue(
  db: Database,
  previewId: string,
  actorId: string,
  acknowledged = false,
): Promise<{ partCount: number }> {
  // All writes, including retention, are gated by this batch's unique claim.
  const nonce = crypto.randomUUID();
  const claimed = 'SELECT revision + 1 FROM catalogue_previews WHERE id = ? AND apply_nonce = ?';
  const [claim, , , , , , upsert] = await db.batch([
    db.prepare(`
      UPDATE catalogue_previews SET applied_at = unixepoch(), apply_nonce = ?1
      WHERE id = ?2 AND actor_id = ?3 AND expires_at > unixepoch() AND applied_at IS NULL
        AND revision = (SELECT revision FROM catalogue_state WHERE id = 1)
        AND EXISTS (SELECT 1 FROM users WHERE id = ?3 AND role = 'staff' AND status = 'active')
        AND (?4 = 1 OR (skipped = 0 AND duplicates = 0 AND flagged = 0 AND correction_of IS NULL AND check_mapping = 0))
    `).bind(nonce, previewId, actorId, Number(acknowledged)),
    db.prepare(`DELETE FROM catalogue_undo WHERE EXISTS (${claimed})`).bind(previewId, nonce),
    db.prepare(`
      INSERT INTO catalogue_imports (revision, filename, applied_at, applied_by, skipped,
        duplicates, flagged, correction_of, last_movement)
      SELECT p.revision + 1, p.filename, p.applied_at, u.name, p.skipped, p.duplicates, p.flagged, p.correction_of, 0
      FROM catalogue_previews p JOIN users u ON u.id = p.actor_id WHERE p.id = ? AND p.apply_nonce = ?
    `).bind(previewId, nonce),
    db.prepare(`
      INSERT INTO catalogue_changes (revision, part_number, source_line, old_description, old_price,
        old_stock, description, price, stock)
      SELECT p.revision + 1, row.value ->> '$.partNumber', row.value ->> '$.line',
        part.description, part.list_price_cents, part.stock,
        row.value ->> '$.description', row.value ->> '$.listPriceCents', row.value ->> '$.stock'
      FROM catalogue_previews p, json_each(p.parts_json) row
      LEFT JOIN parts part ON part.part_number = row.value ->> '$.partNumber'
      WHERE p.id = ? AND p.apply_nonce = ?
    `).bind(previewId, nonce),
    // Release the large JSON payload before inserting parts and movement records.
    db.prepare("UPDATE catalogue_previews SET parts_json = '[]' WHERE id = ? AND apply_nonce = ?").bind(previewId, nonce),
    db.prepare(`
      INSERT INTO catalogue_undo (part_number, description, list_price_cents, stock)
      SELECT part_number, old_description, old_price, old_stock FROM catalogue_changes WHERE revision = (${claimed})
    `).bind(previewId, nonce),
    db.prepare(`
      INSERT INTO parts (part_number, description, list_price_cents, stock)
      SELECT part_number, description, price, stock FROM catalogue_changes WHERE revision = (${claimed})
      ON CONFLICT(part_number) DO UPDATE SET
        description = excluded.description,
        list_price_cents = excluded.list_price_cents,
        stock = excluded.stock
    `).bind(previewId, nonce),
    db.prepare(`
      UPDATE catalogue_imports SET last_movement = COALESCE((SELECT max(id) FROM inventory_log), 0)
      WHERE revision = (${claimed})
    `).bind(previewId, nonce),
    db.prepare(`
      DELETE FROM catalogue_imports WHERE EXISTS (${claimed}) AND revision IN (
        SELECT revision FROM catalogue_imports ORDER BY revision DESC LIMIT -1 OFFSET ${UPLOAD_HISTORY_LIMIT}
      )
    `).bind(previewId, nonce),
    db.prepare(`
      UPDATE catalogue_state SET revision = revision + 1, undo_available = 1
      WHERE id = 1 AND EXISTS (${claimed})
    `).bind(previewId, nonce),
  ]);
  if (claim.meta.changes !== 1) {
    throw new CatalogueError('This preview is no longer available or needs confirmation. Review the upload again.');
  }
  return { partCount: upsert.meta.changes };
}

export async function undoCatalogue(db: Database, expectedRevision: number, actorId: string): Promise<{ partCount: number }> {
  const nonce = crypto.randomUUID();
  const claimed = 'EXISTS (SELECT 1 FROM catalogue_state WHERE id = 1 AND undo_nonce = ?)';
  const added = 'SELECT part_number FROM catalogue_undo WHERE description IS NULL';
  const [claim, , , remove, restore] = await db.batch([
    db.prepare(`
      UPDATE catalogue_state SET undo_nonce = ? WHERE id = 1 AND revision = ? AND undo_available = 1
        AND EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'staff' AND status = 'active')
        AND ${UNDO_SAFE}
    `).bind(nonce, expectedRevision, actorId),
    db.prepare(`
      DELETE FROM cart_quotes WHERE ${claimed} AND EXISTS (
        SELECT 1 FROM json_each(cart_quotes.items_json) item WHERE item.value ->> '$.partNumber' IN (${added})
      )
    `).bind(nonce),
    db.prepare(`DELETE FROM cart_items WHERE part_number IN (${added}) AND ${claimed}`).bind(nonce),
    db.prepare(`DELETE FROM parts WHERE part_number IN (${added}) AND ${claimed}`).bind(nonce),
    db.prepare(`
      INSERT INTO parts (part_number, description, list_price_cents, stock)
      SELECT part_number, description, list_price_cents, stock
      FROM catalogue_undo WHERE description IS NOT NULL AND ${claimed}
      ON CONFLICT(part_number) DO UPDATE SET
        description = excluded.description,
        list_price_cents = excluded.list_price_cents,
        stock = excluded.stock
    `).bind(nonce),
    db.prepare(`
      UPDATE catalogue_imports SET undone_at = unixepoch(), undone_by = (SELECT name FROM users WHERE id = ?)
      WHERE revision = ? AND ${claimed}
    `).bind(actorId, expectedRevision, nonce),
    db.prepare(`DELETE FROM catalogue_undo WHERE ${claimed}`).bind(nonce),
    db.prepare(`
      UPDATE catalogue_state SET revision = revision + 1, undo_available = 0, undo_nonce = NULL
      WHERE id = 1 AND undo_nonce = ?
    `).bind(nonce),
  ]);
  if (claim.meta.changes !== 1) {
    throw new CatalogueError('This import can no longer be undone. Check Upload history for safe corrections.');
  }
  return { partCount: remove.meta.changes + restore.meta.changes };
}
