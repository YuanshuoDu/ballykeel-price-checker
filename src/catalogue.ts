import { CsvError, parse } from 'csv-parse/browser/esm/sync';

export type Part = {
  partNumber: string;
  description: string;
  listPriceCents: number;
  stock: number;
};

export type ImportIssue = { line: number; message: string };

export type CataloguePreview = {
  parts: Part[];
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
const MAX_ROWS = 500;
const PREVIEW_TTL_SECONDS = 15 * 60;
const CSV_HEADERS = ['part_number', 'description', 'list_price', 'stock'] as const;

type ParsedRow = { record: string[]; raw: string; info: { lines: number } };

function readRows(source: string): ParsedRow[] {
  if (new TextEncoder().encode(source).length > MAX_CATALOGUE_BYTES) {
    throw new CatalogueError('Use a CSV file no larger than 128 KB.');
  }
  try {
    // A CRLF inside a quoted field must count as one line in the import report.
    const records: unknown = parse(source.replace(/\r\n?/g, '\n'), {
      bom: true,
      trim: true,
      raw: true,
      info: true,
      relax_column_count: true,
    });
    // The parser adds the raw and info fields when those two options are enabled.
    return records as ParsedRow[];
  } catch (error) {
    if (error instanceof CsvError) {
      const location = typeof error.lines === 'number' ? ` near line ${error.lines}` : '';
      throw new CatalogueError(`The CSV format is invalid${location}. Check the file and upload it again.`);
    }
    throw error;
  }
}

function readPart(fields: string[]): Part | string {
  const [partNumber, description, priceText, stockText] = fields;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,39}$/.test(partNumber)) {
    return 'Enter a part number of up to 40 letters, digits, hyphens, underscores, dots or slashes.';
  }
  if (!description || description.length > 240) {
    return 'Enter a description between 1 and 240 characters.';
  }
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
  const records = readRows(source);
  const headerRow = records.findIndex(({ raw }) => raw.trim() !== '');
  const headers = records[headerRow]?.record.map((header) => header.trim().toLowerCase()) ?? [];
  const columnOrder = CSV_HEADERS.map((header) => headers.indexOf(header));
  if (headers.length !== CSV_HEADERS.length || columnOrder.includes(-1)) {
    throw new CatalogueError('Use exactly these columns: part_number, description, list_price, stock.');
  }

  const parts = new Map<string, Part>();
  const issues: ImportIssue[] = [];
  let validRows = 0;
  let duplicateCount = 0;
  let dataRows = 0;
  let previousEnd = records[headerRow].info.lines;
  for (const { record, raw, info } of records.slice(headerRow + 1)) {
    const line = previousEnd + 1;
    previousEnd = info.lines;
    if (!raw.trim()) continue;
    dataRows += 1;
    if (dataRows > MAX_ROWS) throw new CatalogueError('Use a CSV with no more than 500 data rows.');

    const part = record.length === CSV_HEADERS.length
      ? readPart(columnOrder.map((position) => record[position].trim()))
      : 'Use four fields for every row.';
    if (typeof part === 'string') {
      issues.push({ line, message: part });
      continue;
    }

    validRows += 1;
    if (parts.has(part.partNumber)) duplicateCount += 1;
    parts.set(part.partNumber, part);
  }

  return { parts: [...parts.values()], issues, duplicateCount, validRows };
}

export async function searchCatalogue(db: D1Database, query: string): Promise<Part[]> {
  const needle = query.trim();
  if (!needle) return [];
  const { results } = await db.prepare(`
    SELECT part_number AS partNumber, description, list_price_cents AS listPriceCents, stock
    FROM parts
    WHERE instr(lower(part_number), lower(?1)) > 0 OR instr(lower(description), lower(?1)) > 0
    ORDER BY (part_number = upper(?1)) DESC, part_number
    LIMIT 30
  `).bind(needle).all<Part>();
  return results;
}

type CatalogueStatus = { partCount: number; revision: number; undoAvailable: boolean };

export async function getCatalogueStatus(db: D1Database): Promise<CatalogueStatus> {
  const state = await db.prepare(`
    SELECT (SELECT count(*) FROM parts) AS partCount, revision, undo_available AS undoAvailable
    FROM catalogue_state WHERE id = 1
  `).first<{ partCount: number; revision: number; undoAvailable: number }>();
  if (!state) throw new Error('Catalogue state is missing.');
  return { ...state, undoAvailable: state.undoAvailable === 1 };
}

export async function createCataloguePreview(db: D1Database, actorId: string, parts: Part[]): Promise<string> {
  if (parts.length === 0) throw new CatalogueError('There are no valid parts to import.');
  const previewId = crypto.randomUUID();
  await db.batch([
    db.prepare('DELETE FROM catalogue_previews WHERE expires_at <= unixepoch() OR applied_at IS NOT NULL'),
    db.prepare(`
      INSERT INTO catalogue_previews (id, actor_id, revision, parts_json, expires_at)
      SELECT ?, ?, revision, ?, unixepoch() + ? FROM catalogue_state WHERE id = 1
    `).bind(previewId, actorId, JSON.stringify(parts), PREVIEW_TTL_SECONDS),
  ]);
  return previewId;
}

export async function applyCatalogue(
  db: D1Database,
  previewId: string,
  actorId: string,
): Promise<{ partCount: number }> {
  // The nonce links every statement to the successful claim within this batch.
  const nonce = crypto.randomUUID();
  const [claim, , , upsert] = await db.batch([
    db.prepare(`
      UPDATE catalogue_previews SET applied_at = unixepoch(), apply_nonce = ?1
      WHERE id = ?2 AND actor_id = ?3 AND expires_at > unixepoch() AND applied_at IS NULL
        AND revision = (SELECT revision FROM catalogue_state WHERE id = 1)
    `).bind(nonce, previewId, actorId),
    db.prepare(`
      DELETE FROM catalogue_undo
      WHERE EXISTS (SELECT 1 FROM catalogue_previews WHERE id = ? AND apply_nonce = ?)
    `).bind(previewId, nonce),
    db.prepare(`
      INSERT INTO catalogue_undo (part_number, description, list_price_cents, stock)
      SELECT row.value ->> '$.partNumber', part.description, part.list_price_cents, part.stock
      FROM catalogue_previews AS preview, json_each(preview.parts_json) AS row
      LEFT JOIN parts AS part ON part.part_number = row.value ->> '$.partNumber'
      WHERE preview.id = ? AND preview.apply_nonce = ?
    `).bind(previewId, nonce),
    db.prepare(`
      INSERT INTO parts (part_number, description, list_price_cents, stock)
      SELECT row.value ->> '$.partNumber', row.value ->> '$.description',
        row.value ->> '$.listPriceCents', row.value ->> '$.stock'
      FROM catalogue_previews AS preview, json_each(preview.parts_json) AS row
      WHERE preview.id = ? AND preview.apply_nonce = ?
      ON CONFLICT(part_number) DO UPDATE SET
        description = excluded.description,
        list_price_cents = excluded.list_price_cents,
        stock = excluded.stock
    `).bind(previewId, nonce),
    db.prepare(`
      UPDATE catalogue_state SET revision = revision + 1, undo_available = 1
      WHERE id = 1 AND EXISTS (SELECT 1 FROM catalogue_previews WHERE id = ? AND apply_nonce = ?)
    `).bind(previewId, nonce),
  ]);
  if (claim.meta.changes !== 1) {
    throw new CatalogueError('This preview is no longer available. Upload the CSV again to get a new preview.');
  }
  return { partCount: upsert.meta.changes };
}

export async function undoCatalogue(db: D1Database, expectedRevision: number): Promise<{ partCount: number }> {
  const available = 'EXISTS (SELECT 1 FROM catalogue_state WHERE id = 1 AND revision = ? AND undo_available = 1)';
  const [remove, restore, , consume] = await db.batch([
    db.prepare(`
      DELETE FROM parts WHERE part_number IN (
        SELECT part_number FROM catalogue_undo WHERE description IS NULL
      ) AND ${available}
    `).bind(expectedRevision),
    db.prepare(`
      INSERT INTO parts (part_number, description, list_price_cents, stock)
      SELECT part_number, description, list_price_cents, stock
      FROM catalogue_undo WHERE description IS NOT NULL AND ${available}
      ON CONFLICT(part_number) DO UPDATE SET
        description = excluded.description,
        list_price_cents = excluded.list_price_cents,
        stock = excluded.stock
    `).bind(expectedRevision),
    db.prepare(`DELETE FROM catalogue_undo WHERE ${available}`).bind(expectedRevision),
    db.prepare(`
      UPDATE catalogue_state SET revision = revision + 1, undo_available = 0
      WHERE id = 1 AND revision = ? AND undo_available = 1
    `).bind(expectedRevision),
  ]);
  if (consume.meta.changes !== 1) {
    throw new CatalogueError('This import can no longer be undone. Check the latest catalogue status.');
  }
  return { partCount: remove.meta.changes + restore.meta.changes };
}
