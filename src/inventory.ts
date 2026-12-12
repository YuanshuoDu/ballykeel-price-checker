import type { Database } from './database.js';
import { classify, type Category } from './classification.js';
import { readFilters } from './search.js';

export const MAX_STOCK = 1_000_000;
export const LOW_STOCK_MAX = 5;
const PARTS_PER_PAGE = 20;
const EVENTS_PER_PAGE = 15;
const INVENTORY_PATH = '/staff/inventory';

export type StockFilter = 'all' | 'in-stock' | 'low' | 'empty';
type InventoryRow = { partNumber: string; description: string; stock: number; listPriceCents: number; imageId: string | null };
export type InventoryPart = InventoryRow & { category: Category; partType: string };
export type StockAdjustmentPart = InventoryPart & { version: string };
const SORT_COLUMNS = {
  part: 'partNumber', 'stock-asc': 'stock ASC, partNumber', 'stock-desc': 'stock DESC, partNumber',
  'price-asc': 'listPriceCents ASC, partNumber', 'price-desc': 'listPriceCents DESC, partNumber',
};
export type InventoryFilters = {
  category: Category | ''; partType: string;
  q: string; stock: StockFilter; sort: keyof typeof SORT_COLUMNS; page: number; part: string; historyPage: number;
};
type Pagination = { total: number; page: number; pageCount: number };
type StockCounts = { all: number; inStock: number; low: number; empty: number };
export type InventoryPage = Pagination & {
  parts: InventoryPart[];
  counts: StockCounts;
  categories: Map<string, number>;
  types: Map<string, number>;
};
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
  const { query, category, partType } = readFilters(params);
  const stock = params.get('stock');
  const sort = params.get('sort') ?? '';
  const part = (params.get('part') ?? '').trim().toUpperCase();
  return {
    q: query, category, partType,
    stock: stock === 'in-stock' || stock === 'low' || stock === 'empty' ? stock : 'all',
    sort: Object.hasOwn(SORT_COLUMNS, sort) ? sort as InventoryFilters['sort'] : 'part',
    page: pageNumber(params.get('page')),
    part: STOCK_CODE.test(part) ? part : '',
    historyPage: pageNumber(params.get('historyPage')),
  };
}

export function inventoryUrl(
  filters: InventoryFilters,
  overrides: Partial<InventoryFilters> = {},
  path: '/staff/inventory' | '/staff/inventory/new' | '/staff/inventory/delete' | '/staff/images' = INVENTORY_PATH,
): string {
  const { q, category, stock, sort, page, part, historyPage } = { ...filters, ...overrides };
  const partType = overrides.partType ?? (category === filters.category ? filters.partType : '');
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (category) params.set('category', category);
  if (partType) params.set('type', partType);
  if (stock !== 'all') params.set('stock', stock);
  if (sort !== 'part') params.set('sort', sort);
  if (page > 1) params.set('page', String(page));
  if (part) params.set('part', part);
  if (historyPage > 1) params.set('historyPage', String(historyPage));
  const search = params.toString();
  return search ? path + '?' + search : path;
}

const PART_COLUMNS = `p.part_number AS partNumber, p.description, p.stock, p.list_price_cents AS listPriceCents,
  photo.id AS imageId FROM parts p LEFT JOIN part_images photo ON photo.part_number = p.part_number`;

function inventoryPart({ partNumber, description, stock, listPriceCents, imageId }: InventoryRow): InventoryPart {
  const { category, partType } = classify(description);
  return { partNumber, description, stock, listPriceCents, imageId, category, partType };
}

export async function listInventory(db: Database, filters: InventoryFilters): Promise<InventoryPage> {
  // Read one ordered snapshot so the same classification rules apply to counts and rows.
  const query = filters.q.toLowerCase();
  const { results } = await db.prepare(`
    SELECT ${PART_COLUMNS}
    ORDER BY (lower(p.part_number) = ?) DESC, ${SORT_COLUMNS[filters.sort]}
  `).bind(query).all<InventoryRow>();
  const categories = new Map<string, number>();
  const types = new Map<string, number>();
  const counts = { all: 0, inStock: 0, low: 0, empty: 0 };
  const matches: InventoryPart[] = [];
  for (const row of results) {
    const part = inventoryPart(row);
    const { category, partType, stock } = part;
    categories.set(category, (categories.get(category) ?? 0) + 1);
    types.set(partType, (types.get(partType) ?? 0) + 1);
    if ((filters.category && category !== filters.category) || (filters.partType && partType !== filters.partType)) continue;
    if (query && !part.partNumber.toLowerCase().includes(query) && !part.description.toLowerCase().includes(query)) continue;

    // Stock cards describe the current search before selecting a stock level.
    const low = stock > 0 && stock <= LOW_STOCK_MAX;
    counts.all++;
    if (stock > 0) counts.inStock++;
    else counts.empty++;
    if (low) counts.low++;
    if ((filters.stock === 'in-stock' && !stock) || (filters.stock === 'low' && !low) ||
        (filters.stock === 'empty' && stock > 0)) continue;
    matches.push(part);
  }
  const total = matches.length;
  const pageCount = Math.max(1, Math.ceil(total / PARTS_PER_PAGE));
  const page = Math.min(filters.page, pageCount);
  const start = (page - 1) * PARTS_PER_PAGE;
  return { parts: matches.slice(start, start + PARTS_PER_PAGE), total, pageCount, page, counts, categories, types };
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
