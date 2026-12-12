import type { Database } from './database.js';
import { classify } from './classification.js';

export const MAX_STOCK = 1_000_000;
export const LOW_STOCK_MAX = 5;
const PARTS_PER_PAGE = 20;
const EVENTS_PER_PAGE = 15;
const INVENTORY_PATH = '/staff/inventory';

export type StockFilter = 'all' | 'in-stock' | 'low' | 'empty';
type InventoryRow = { partNumber: string; description: string; stock: number; listPriceCents: number; imageId: string | null };
export type InventoryPart = InventoryRow & { partType: string };
export type StockAdjustmentPart = InventoryPart & { version: string };
const SORT_COLUMNS = {
  part: 'partNumber', 'stock-asc': 'stock ASC, partNumber', 'stock-desc': 'stock DESC, partNumber',
  'price-asc': 'listPriceCents ASC, partNumber', 'price-desc': 'listPriceCents DESC, partNumber',
};
export type InventoryFilters = {
  q: string; stock: StockFilter; sort: keyof typeof SORT_COLUMNS; page: number; part: string; historyPage: number;
};
type Pagination = { total: number; page: number; pageCount: number };
type StockCounts = { all: number; inStock: number; low: number; empty: number };
export type InventoryPage = Pagination & { parts: InventoryPart[]; counts: StockCounts };
type StockSource = 'manual' | 'checkout' | 'cancellation' | 'catalogue';

export type InventoryChange = {
  id: number;
  partNumber: string;
  description: string;
  oldStock: number | null;
  newStock: number | null;
  delta: number;
  source: StockSource;
  actorName: string | null;
  reason: string | null;
  reference: string | null;
  createdAt: number;
};
export type InventoryHistory = Pagination & { events: InventoryChange[] };
type StockUpdate = {
  partNumber: string; expectedStock: number; expectedVersion: string;
  mode: 'set' | 'adjust'; quantity: number; reason: string;
};

export const STOCK_FILTERS: Readonly<Record<StockFilter, string>> = {
  all: 'All stock levels',
  'in-stock': 'In stock',
  low: 'Low stock',
  empty: 'Out of stock',
};

const STALE_STOCK = 'Stock changed since you opened this page. Review the current quantity and try again.';
const STOCK_CODE = /^[A-Z0-9][A-Z0-9_.\/-]{0,39}$/;
const STAFF_ACCESS = "person.id = ? AND person.role = 'staff' AND person.status = 'active'";
const PAGE_COLUMNS = 'computed.total, computed.pageCount, computed.page';

export class InventoryError extends Error {
  constructor(public readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
    this.name = 'InventoryError';
  }
}

function pageNumber(value: string | null) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
}

export function readInventoryFilters(params: URLSearchParams): InventoryFilters {
  const stock = params.get('stock');
  const sort = params.get('sort') ?? '';
  const part = (params.get('part') ?? '').trim().toUpperCase();
  return {
    q: (params.get('q') ?? '').trim().slice(0, 100),
    stock: stock === 'in-stock' || stock === 'low' || stock === 'empty' ? stock : 'all',
    sort: Object.hasOwn(SORT_COLUMNS, sort) ? sort as InventoryFilters['sort'] : 'part',
    page: pageNumber(params.get('page')),
    part: STOCK_CODE.test(part) ? part : '',
    historyPage: pageNumber(params.get('historyPage')),
  };
}

export function inventoryUrl(filters: InventoryFilters, overrides: Partial<InventoryFilters> = {}): string {
  const { q, stock, sort, page, part, historyPage } = { ...filters, ...overrides };
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (stock !== 'all') params.set('stock', stock);
  if (sort !== 'part') params.set('sort', sort);
  if (page > 1) params.set('page', String(page));
  if (part) params.set('part', part);
  if (historyPage > 1) params.set('historyPage', String(historyPage));
  const search = params.toString();
  return search ? INVENTORY_PATH + '?' + search : INVENTORY_PATH;
}

const PART_COLUMNS = `p.part_number AS partNumber, p.description, p.stock, p.list_price_cents AS listPriceCents,
  photo.id AS imageId FROM parts p LEFT JOIN part_images photo ON photo.part_number = p.part_number`;

function inventoryPart({ partNumber, description, stock, listPriceCents, imageId }: InventoryRow): InventoryPart {
  return { partNumber, description, stock, listPriceCents, imageId, partType: classify(description).partType };
}

export async function listInventory(db: Database, filters: InventoryFilters): Promise<InventoryPage> {
  type Entry = Pagination & StockCounts & (InventoryRow | { partNumber: null });
  const sort = SORT_COLUMNS[filters.sort];
  const { results } = await db.prepare(`
    WITH options AS (
      SELECT lower(?) AS query, ? AS level, CAST(? AS INTEGER) AS requested, CAST(? AS INTEGER) AS size
    ), matching AS (
      SELECT ${PART_COLUMNS} CROSS JOIN options
      WHERE (query = '' OR instr(lower(p.part_number), query) > 0 OR instr(lower(description), query) > 0)
        AND (level = 'all' OR (level = 'in-stock' AND stock > 0)
          OR (level = 'low' AND stock BETWEEN 1 AND ${LOW_STOCK_MAX}) OR (level = 'empty' AND stock = 0))
    ), counts AS (
      SELECT count(*) AS \"all\", COALESCE(sum(stock > 0), 0) AS inStock,
        COALESCE(sum(stock BETWEEN 1 AND ${LOW_STOCK_MAX}), 0) AS low, COALESCE(sum(stock = 0), 0) AS empty,
        (SELECT count(*) FROM matching) AS total
      FROM parts
    ), computed AS (
      SELECT counts.*, max(1, (total + size - 1) / size) AS pageCount,
        min(requested, max(1, (total + size - 1) / size)) AS page
      FROM counts, options
    ), selected AS (
      SELECT * FROM matching
      ORDER BY (lower(partNumber) = (SELECT query FROM options)) DESC, ${sort}
      LIMIT (SELECT size FROM options) OFFSET (SELECT (computed.page - 1) * options.size FROM computed, options)
    )
    SELECT ${PAGE_COLUMNS}, computed.\"all\", computed.inStock, computed.low, computed.empty, selected.*
    FROM computed LEFT JOIN selected ON true
    ORDER BY (lower(selected.partNumber) = (SELECT query FROM options)) DESC, ${sort}
  `).bind(filters.q, filters.stock, filters.page, PARTS_PER_PAGE).all<Entry>();
  const { total, pageCount, page, all, inStock, low, empty } = results[0];
  const parts = results.flatMap(row => row.partNumber === null ? [] : [inventoryPart(row)]);
  return { parts, total, pageCount, page, counts: { all, inStock, low, empty } };
}

// A cancellation, undo or replacement can bring the visible quantity back to
// the same number. Price and description edits do not create stock movements.
const PART_VERSION = `json_array(p.list_price_cents, p.description,
  (SELECT max(id) FROM inventory_log WHERE part_number = p.part_number))`;

export async function getInventoryPart(db: Database, code: string): Promise<StockAdjustmentPart | null> {
  const row = await db.prepare(`SELECT ${PART_VERSION} AS version, ${PART_COLUMNS} WHERE p.part_number = ?`)
    .bind(code).first<InventoryRow & { version: string }>();
  return row && { ...inventoryPart(row), version: row.version };
}

export async function inventoryHistory(db: Database, part: string, pageNumber: number): Promise<InventoryHistory> {
  type Entry = Pagination & (InventoryChange | { id: null });
  const scope = part ? 'WHERE part_number = ?' : '';
  const { results } = await db.prepare(`
    WITH options AS (
      SELECT CAST(? AS INTEGER) AS requested, CAST(? AS INTEGER) AS size
    ), counts AS (
      SELECT count(*) AS total FROM inventory_log ${scope}
    ), computed AS (
      SELECT total, max(1, (total + size - 1) / size) AS pageCount,
        min(requested, max(1, (total + size - 1) / size)) AS page
      FROM counts, options
    ), selected AS (
      SELECT id, part_number AS partNumber, description, old_stock AS oldStock, new_stock AS newStock,
        delta, source, actor_name AS actorName, reason, reference, created_at AS createdAt
      FROM inventory_log ${scope}
      ORDER BY id DESC
      LIMIT (SELECT size FROM options) OFFSET (SELECT (computed.page - 1) * options.size FROM computed, options)
    )
    SELECT ${PAGE_COLUMNS}, selected.*
    FROM computed LEFT JOIN selected ON true ORDER BY selected.id DESC
  `).bind(pageNumber, EVENTS_PER_PAGE, ...(part ? [part, part] : [])).all<Entry>();
  const { total, pageCount, page } = results[0];
  const events = results.flatMap(row => {
    if (row.id === null) return [];
    const { total: _total, page: _page, pageCount: _pages, ...event } = row;
    return [event];
  });
  return { events, total, pageCount, page };
}

export async function updateStock(db: Database, staffId: string, change: StockUpdate): Promise<void> {
  const code = change.partNumber.trim().toUpperCase();
  const reason = change.reason.trim();
  if (!STOCK_CODE.test(code) || (change.mode !== 'set' && change.mode !== 'adjust')) {
    throw new InventoryError(422, 'Choose a part and a valid adjustment type.');
  }
  if (!Number.isSafeInteger(change.expectedStock) || change.expectedStock < 0) {
    throw new InventoryError(422, 'The previous quantity was invalid. Refresh the inventory page.');
  }
  if (!change.expectedVersion) throw new InventoryError(409, 'Refresh inventory before saving this stock adjustment.');
  if (!reason || reason.length > 240 || reason.includes('\0')) {
    throw new InventoryError(422, 'Enter a stock change reason of 1 to 240 characters.');
  }
  if (!Number.isSafeInteger(change.quantity) || Math.abs(change.quantity) > MAX_STOCK) {
    throw new InventoryError(422, 'Enter a whole quantity from −1,000,000 to 1,000,000.');
  }
  const next = change.mode === 'adjust' ? change.expectedStock + change.quantity : change.quantity;
  if (next < 0 || next > MAX_STOCK) throw new InventoryError(422, 'Stock must be between 0 and 1,000,000 units.');

  const reference = crypto.randomUUID();
  const claimed = 'EXISTS (SELECT 1 FROM inventory_context WHERE id = 1 AND reference = ?)';
  const [claim] = await db.batch([
    db.prepare(`
      INSERT INTO inventory_context (id, source, actor_id, actor_name, reason, reference)
      SELECT 1, 'manual', person.id, person.name, ?, ? FROM users AS person
      JOIN parts AS p ON p.part_number = ? AND p.stock = ? AND p.stock <> ? AND ${PART_VERSION} = ?
      WHERE ${STAFF_ACCESS}
    `).bind(reason, reference, code, change.expectedStock, next, change.expectedVersion, staffId),
    db.prepare(`UPDATE parts SET stock = ? WHERE part_number = ? AND ${claimed}`).bind(next, code, reference),
    db.prepare(`DELETE FROM catalogue_undo WHERE ${claimed}`).bind(reference),
    db.prepare(`
      UPDATE catalogue_state SET revision = revision + 1, undo_available = 0 WHERE id = 1 AND ${claimed}
    `).bind(reference),
    db.prepare('DELETE FROM inventory_context WHERE id = 1 AND reference = ?').bind(reference),
  ]);
  if (claim.meta.changes === 1) return;

  const staff = await db.prepare(`SELECT 1 FROM users AS person WHERE ${STAFF_ACCESS}`).bind(staffId).first();
  if (!staff) throw new InventoryError(403, 'Only active staff can manage stock.');
  const part = await getInventoryPart(db, code);
  if (!part) throw new InventoryError(404, 'That part is no longer in the catalogue.');
  if (part.stock !== change.expectedStock) throw new InventoryError(409, STALE_STOCK);
  if (part.version !== change.expectedVersion) {
    throw new InventoryError(409, 'The part or its stock history changed. Review the current details before saving.');
  }
  if (part.stock === next) throw new InventoryError(422, 'Enter a quantity that changes the current stock.');
  throw new InventoryError(409, STALE_STOCK);
}
