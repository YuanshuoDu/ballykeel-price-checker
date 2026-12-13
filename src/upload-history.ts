import { CatalogueError, prepareCataloguePreview, UNDO_SAFE, UPLOAD_HISTORY_LIMIT, type Part, type PartChange } from './catalogue.js';
import type { Database } from './database.js';

export type UploadSummary = {
  revision: number; filename: string; appliedAt: number; appliedBy: string;
  skipped: number; duplicates: number; flagged: number;
  correctionOf: number | null; undoneAt: number | null; undoneBy: string | null;
  added: number; updated: number; canUndo: number; protectedParts: number;
};

export type UploadLine = PartChange & {
  line: number | null;
  note: string;
  correction?: Part;
};

const summaryQuery = `
  SELECT i.revision, i.filename, i.applied_at AS appliedAt, i.applied_by AS appliedBy,
    i.skipped, i.duplicates, i.flagged, i.correction_of AS correctionOf,
    i.undone_at AS undoneAt, i.undone_by AS undoneBy,
    (SELECT count(*) FROM catalogue_changes WHERE revision = i.revision AND old_description IS NULL) AS added,
    (SELECT count(*) FROM catalogue_changes WHERE revision = i.revision AND old_description IS NOT NULL) AS updated,
    (s.revision = i.revision AND s.undo_available AND ${UNDO_SAFE}) AS canUndo,
    (s.revision = i.revision AND s.undo_available AND NOT ${UNDO_SAFE}) AS protectedParts
  FROM catalogue_imports i CROSS JOIN catalogue_state s WHERE s.id = 1`;

export async function listUploads(db: Database, limit = UPLOAD_HISTORY_LIMIT) {
  return (await db.prepare(`${summaryQuery} ORDER BY i.revision DESC LIMIT ?`).bind(limit).all<UploadSummary>()).results;
}

type HistoryRow = Part & {
  line: number | null; currentRevision: number; oldDescription: string | null; oldPrice: number; oldStock: number;
  liveDescription: string | null; livePrice: number; liveStock: number;
  replaced: number; moved: number; edited: number;
};

function compare(row: HistoryRow): UploadLine {
  const { partNumber, description, listPriceCents, stock, line } = row;
  const part = { partNumber, description, listPriceCents, stock };
  if (row.oldDescription === null) {
    return { part, line, previous: null, kind: 'new', note: 'New part · review in Inventory' };
  }
  const previous = { partNumber, description: row.oldDescription, listPriceCents: row.oldPrice, stock: row.oldStock };
  const entry = { part, line, previous, kind: 'updated' as const };
  if (row.liveDescription === null || row.replaced) return { ...entry, note: 'Removed or replaced · skipped' };
  if (row.edited || row.liveDescription !== description || row.livePrice !== listPriceCents) {
    return { ...entry, note: 'Newer catalogue edit · skipped' };
  }
  // An order and a later cancellation can return stock to exactly the imported number.
  // Compare movement IDs, not just quantities or second-resolution timestamps.
  const keepStock = row.moved || row.liveStock !== stock;
  const correction = { ...previous, stock: keepStock ? row.liveStock : previous.stock };
  if (correction.stock === row.liveStock && previous.description === description && previous.listPriceCents === listPriceCents) {
    return { ...entry, note: 'Later stock movement · skipped' };
  }
  return { ...entry, correction, note: keepStock ? 'Keep current stock · restore details' : 'Restore previous values' };
}

export async function uploadDetail(db: Database, revision: number) {
  // Read the eligibility and live values in one transaction on both hosting targets.
  const [header, rows] = await db.batch<UploadSummary | HistoryRow>([
    db.prepare(`${summaryQuery} AND i.revision = ?`).bind(revision),
    db.prepare(`
      SELECT c.part_number AS partNumber, c.source_line AS line, c.description, c.price AS listPriceCents, c.stock,
        c.old_description AS oldDescription, c.old_price AS oldPrice, c.old_stock AS oldStock,
        p.description AS liveDescription, p.list_price_cents AS livePrice, p.stock AS liveStock,
        s.revision AS currentRevision,
        EXISTS (SELECT 1 FROM inventory_log l WHERE l.part_number = c.part_number
          AND l.id > i.last_movement AND l.new_stock IS NULL) AS replaced,
        EXISTS (SELECT 1 FROM inventory_log l WHERE l.part_number = c.part_number AND l.id > i.last_movement) AS moved,
        EXISTS (SELECT 1 FROM catalogue_changes later WHERE later.part_number = c.part_number
          AND later.revision > c.revision) AS edited
      FROM catalogue_changes c JOIN catalogue_imports i ON i.revision = c.revision
      CROSS JOIN catalogue_state s LEFT JOIN parts p ON p.part_number = c.part_number
      WHERE c.revision = ? AND s.id = 1 ORDER BY c.source_line, c.part_number
    `).bind(revision),
  ]);
  const upload = header.results[0] as UploadSummary | undefined;
  const raw = rows.results as HistoryRow[];
  if (!upload || !raw.length) return null;
  const lines = raw.map(compare);
  const corrections = upload.undoneAt || upload.canUndo ? [] : lines.flatMap(line => line.correction ?? []);
  return { upload, lines, corrections, currentRevision: raw[0].currentRevision };
}

export async function prepareCorrection(db: Database, actor: string, revision: number, expected: number) {
  const detail = await uploadDetail(db, revision);
  if (!detail || detail.currentRevision !== expected || !detail.corrections.length) {
    throw new CatalogueError('This correction is no longer available. Review Upload history again.');
  }
  const filename = `Correction for upload #${revision}`;
  const preview = await prepareCataloguePreview(db, actor, detail.corrections, {
    filename, correction: { from: revision, expectedRevision: expected },
  });
  return { ...preview, filename, excluded: detail.lines.length - detail.corrections.length };
}
