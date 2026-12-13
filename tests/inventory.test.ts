import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../src/auth';
import { applyCatalogue, getCatalogueStatus, prepareCataloguePreview, undoCatalogue } from '../src/catalogue';
import type { Database } from '../src/database';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { getInventoryPart, inventoryHistory, inventoryUrl, listInventory, readInventoryFilters, updateStock } from '../src/inventory';
import { inventoryRoute } from '../src/inventory-routes';

const staffId = 'staff';
const code = 'BRK-1042';
const url = new URL('http://localhost/staff/inventory');
const staff: Session = {
  user: { id: staffId, name: 'Ballykeel Staff', role: 'staff', tier: null },
  tokenHash: 'staff-session-token',
  csrf: 'staff-csrf-token',
};
const buyer: Session = {
  user: { id: 'harbour', name: 'Harbour Motors', role: 'trade', tier: 'Bronze' },
  tokenHash: 'buyer-session-token',
  csrf: 'buyer-csrf-token',
};

const filters = (search = '') => readInventoryFilters(new URLSearchParams(search));

describe('stock management', () => {
  let sqlite: DatabaseSync;
  let db: Database;

  let initialChange: Parameters<typeof updateStock>[2];
  const version = async () => (await getInventoryPart(db, code))!.version;

  beforeEach(async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    for (const migration of ['0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce',
      '0010_inventory', '0011_discounts', '0012_images', '0016_upload_history']) {
      sqlite.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
    }
    db = new SqliteDatabase(sqlite);
    initialChange = {
      partNumber: code, expectedStock: 22, expectedVersion: await version(), mode: 'set', quantity: 3, reason: 'Stock count',
    };
    return () => sqlite.close();
  });

  it('searches and filters part stock, including low stock within the exact in-stock total', async () => {
    const all = await listInventory(db, filters());
    expect(all).toMatchObject({ total: 5, counts: { all: 5, inStock: 4, low: 1, empty: 1 } });
    expect(await listInventory(db, filters('stock=low'))).toMatchObject({
      total: 1, parts: [{ partNumber: 'CLT-5531', stock: 3 }],
    });
    expect(await listInventory(db, filters('stock=in-stock'))).toMatchObject({ total: 4 });
    expect(await listInventory(db, filters('q=BaT-0075'))).toMatchObject({
      total: 1, parts: [{ partNumber: 'BAT-0075', stock: 6 }],
    });
    expect(await listInventory(db, filters('q=wiper&stock=empty'))).toMatchObject({
      total: 1, parts: [{ partNumber: 'WPR-2400', stock: 0 }],
    });
    expect(await listInventory(db, filters('q=%25&page=9'))).toMatchObject({
      total: 0, page: 1, pageCount: 1, parts: [],
    });
  });

  it('uses trade categories, infers a type parent and discards invalid or conflicting options', () => {
    expect(filters('type=Brake+pads')).toMatchObject({ category: 'Brakes', partType: 'Brake pads' });
    expect(filters('category=Unknown&type=Cabin+filters')).toMatchObject({ category: 'Filters', partType: 'Cabin filters' });
    expect(filters('category=Filters&type=Brake+pads')).toMatchObject({ category: 'Filters', partType: '' });
    expect(filters('category=constructor&type=unknown')).toMatchObject({ category: '', partType: '' });
    const selected = filters('q=Focus&type=Brake+pads&sort=price-asc');
    const link = inventoryUrl(selected, { stock: 'low', page: 2, part: code, historyPage: 3 });
    expect(readInventoryFilters(new URL(link, url).searchParams)).toEqual({
      ...selected, stock: 'low', page: 2, part: code, historyPage: 3,
    });
    expect(inventoryUrl(selected, { category: '' })).toBe('/staff/inventory?q=Focus&sort=price-asc');
  });

  it('counts stock inside the search and type while keeping all catalogue options available', async () => {
    sqlite.exec(`INSERT INTO parts VALUES
      ('LOW-PAD', 'Rear brake pads Ford Focus', 1200, 5),
      ('NO-PAD', 'Rear brake pads Ford Focus', 1500, 0),
      ('NO-DISC', 'Rear brake discs Ford Focus', 1500, 0),
      ('OTHER-PAD', 'Front brake pads Opel Astra', 1500, 1),
      ('FLT-CAB', 'Cabin air filter Ford Focus', 1500, 1)`);
    const query = 'q=fOCus&category=Brakes&type=Brake+pads';
    const low = await listInventory(db, filters(query + '&stock=low'));
    expect(low).toMatchObject({
      total: 1, parts: [{ partNumber: 'LOW-PAD', category: 'Brakes', partType: 'Brake pads', stock: 5 }],
      counts: { all: 3, inStock: 2, low: 1, empty: 1 },
    });
    expect(low.categories.get('Brakes')).toBe(5);
    expect(low.categories.get('Filters')).toBe(2);
    expect(low.types.get('Brake pads')).toBe(4);
    expect(low.types.get('Cabin filters')).toBe(1);
    expect(await getInventoryPart(db, 'FLT-CAB')).toMatchObject({ category: 'Filters', partType: 'Cabin filters' });
    const stocked = await listInventory(db, filters(query + '&stock=in-stock'));
    expect(stocked.total).toBe(2);
    expect(stocked.counts).toEqual(low.counts);
    const empty = await listInventory(db, filters('q=focus&type=Cabin+filters&stock=empty'));
    expect(empty).toMatchObject({ total: 0, page: 1, pageCount: 1, counts: { all: 1, inStock: 1, low: 1, empty: 0 } });
    expect(empty.categories).toEqual(low.categories);
    expect(empty.types).toEqual(low.types);
  });

  it('applies classification before slicing a sorted page and still prioritises an exact part number', async () => {
    const insert = sqlite.prepare('INSERT INTO parts VALUES (?, ?, ?, ?)');
    for (let i = 1; i <= 25; i++) {
      insert.run('PAD-' + i, 'Brake pads for BRK-1042', i, 4);
      insert.run('DISC-' + i, 'Brake discs for BRK-1042', i, 4);
    }
    const query = 'q=brk-1042&type=Brake+pads&sort=price-asc';
    const first = await listInventory(db, filters(query));
    expect(first.parts[0].partNumber).toBe(code);
    expect(first.parts[1].listPriceCents).toBe(1);
    const second = await listInventory(db, filters(query + '&page=9'));
    expect(second).toMatchObject({ total: 26, page: 2, pageCount: 2, counts: { all: 26, low: 25 } });
    expect(second.parts.map(p => p.listPriceCents)).toEqual([20, 21, 22, 23, 24, 25]);
  });

  it('updates classification counts on an import and its undo, even with no visible rows', async () => {
    const preview = await prepareCataloguePreview(db, staffId, [
      { partNumber: code, description: 'Unspecified accessory', listPriceCents: 5200, stock: 22 },
    ]);
    await applyCatalogue(db, preview.previewId, staffId);
    const after = await listInventory(db, filters('category=Brakes'));
    expect(after.counts).toEqual({ all: 0, inStock: 0, low: 0, empty: 0 });
    expect(after.categories.has('Brakes')).toBe(false);
    expect(after.types.get('Other parts')).toBe(1);
    await undoCatalogue(db, 1, 'staff');
    const restored = await listInventory(db, filters('category=Brakes'));
    expect(restored.total).toBe(1);
    expect(restored.types.get('Brake pads')).toBe(1);
    expect(restored.categories.has('Other')).toBe(false);
  });

  it('returns exact totals across result pages and prefers an exact part code', async () => {
    const insert = sqlite.prepare('INSERT INTO parts (part_number, description, list_price_cents, stock) VALUES (?, ?, 1200, 3)');
    for (let index = 1; index <= 42; index++) insert.run(`TST-${String(index).padStart(3, '0')}`, 'Demo bearing');
    insert.run('AAA-123', 'Demo bearing replacement for TST-010');
    const page3 = await listInventory(db, filters('q=demo%20bearing&page=999'));
    expect(page3).toMatchObject({ total: 43, page: 3, pageCount: 3 });
    expect(page3.parts).toHaveLength(3);
    const exact = await listInventory(db, filters('q=tst-010'));
    expect(exact.parts.map(part => part.partNumber)).toEqual(['TST-010', 'AAA-123']);
  });

  it('sorts across pages, keeps the sort with filters and never treats query text as a column', async () => {
    const data = await listInventory(db, filters('sort=stock-asc'));
    expect(data.parts.map(p => p.stock)).toEqual([0, 3, 6, 22, 140]);
    expect(data.parts[3]).toMatchObject({ listPriceCents: 5200, partType: 'Brake pads', imageId: null });
    const sorted = await listInventory(db, filters('sort=price-desc'));
    const prices = sorted.parts.map(p => p.listPriceCents);
    expect(prices).toEqual([...prices].sort((a, b) => b - a));
    expect(filters('sort=constructor').sort).toBe('part');
    const link = inventoryUrl(filters('q=brake&sort=stock-desc'), { page: 2 });
    expect(link).toBe('/staff/inventory?q=brake&sort=stock-desc&page=2');
    const insert = sqlite.prepare('INSERT INTO parts VALUES (?, ?, 1200, ?)');
    for (let i = 1; i < 32; i++) insert.run('STK-' + i, 'Sort sample', i);
    const second = await listInventory(db, filters('q=STK-&sort=stock-desc&page=2'));
    expect(second.parts.map(p => p.stock)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });

  it('sets stock, adjusts by negative quantities and logs the employee, reason and delta', async () => {
    expect((await inventoryHistory(db, '', 1)).total).toBe(0);
    await updateStock(db, staffId, initialChange);
    await updateStock(db, staffId, {
      ...initialChange, expectedStock: 3, expectedVersion: await version(), mode: 'adjust', quantity: -2, reason: ' Damaged package ',
    });
    expect(await getInventoryPart(db, code)).toMatchObject({ stock: 1 });
    const history = await inventoryHistory(db, code, 1);
    expect(history).toMatchObject({
      total: 2,
      events: [
        { partNumber: code, oldStock: 3, newStock: 1, delta: -2, actorName: 'Ballykeel Staff', source: 'manual', reason: 'Damaged package' },
        { partNumber: code, oldStock: 22, newStock: 3, delta: -19, actorName: 'Ballykeel Staff', source: 'manual', reason: 'Stock count' },
      ],
    });
    expect(history.events[0].createdAt).toBeGreaterThan(0);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 2, undoAvailable: false });
    expect(sqlite.prepare('SELECT count(*) AS total FROM inventory_context').get()?.total).toBe(0);
  });

  it('rejects concurrent stale counts and preserves only the winning stock change history', async () => {
    const racing: Database = {
      prepare: sql => db.prepare(sql),
      async batch(statements) {
        await updateStock(db, staffId, { ...initialChange, quantity: 6, reason: 'Winning count' });
        return db.batch(statements);
      },
    };
    await expect(updateStock(racing, staffId, initialChange)).rejects.toMatchObject({
      status: 409, message: expect.stringContaining('Stock changed since you opened this page.'),
    });
    expect(await getInventoryPart(db, code)).toMatchObject({ stock: 6 });
    expect((await inventoryHistory(db, code, 1)).events.map(event => event.reason)).toEqual(['Winning count']);
  });

  it('lets counts for other parts proceed and detects a stock change followed by an import undo', async () => {
    const filter = (await getInventoryPart(db, 'FLT-0310'))!;
    const preview = await prepareCataloguePreview(db, staffId, [
      { partNumber: code, description: 'Brake pads', listPriceCents: 5200, stock: 15 },
    ]);
    await applyCatalogue(db, preview.previewId, staffId);
    await undoCatalogue(db, 1, 'staff');
    await expect(updateStock(db, staffId, initialChange)).rejects.toMatchObject({ status: 409 });
    await updateStock(db, staffId, {
      ...initialChange, partNumber: filter.partNumber, expectedStock: filter.stock, expectedVersion: filter.version,
    });
    expect(await getInventoryPart(db, code)).toMatchObject({ stock: 22 });
    expect(await getInventoryPart(db, filter.partNumber)).toMatchObject({ stock: 3 });
  });

  it('rejects invalid quantities, blank reasons and mutations by trade or suspended staff', async () => {
    for (const fields of [
      { quantity: -1 }, { quantity: 1_000_001 }, { quantity: 0.5 }, { quantity: 22 },
      { expectedStock: -1 }, { reason: ' ' }, { reason: 'a'.repeat(241) }, { reason: '\0' },
    ]) await expect(updateStock(db, staffId, { ...initialChange, ...fields })).rejects.toMatchObject({ status: 422 });
    await expect(updateStock(db, staffId, { ...initialChange, partNumber: 'MISSING' })).rejects.toMatchObject({ status: 404 });
    await expect(updateStock(db, buyer.user.id, initialChange)).rejects.toMatchObject({ status: 403 });
    sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(staffId);
    await expect(updateStock(db, staffId, initialChange)).rejects.toMatchObject({ status: 403 });
    expect(await getInventoryPart(db, code)).toMatchObject({ stock: 22 });
    expect((await inventoryHistory(db, code, 1)).total).toBe(0);
  });

  it('keeps audit, stock, and revision consistent when an inventory write fails', async () => {
    sqlite.exec(`CREATE TRIGGER reject_test_stock BEFORE UPDATE OF stock ON parts
      BEGIN SELECT RAISE(ABORT, 'Test stock write failed'); END;`);
    await expect(updateStock(db, staffId, initialChange)).rejects.toThrow('Test stock write failed');
    expect(await getInventoryPart(db, code)).toMatchObject({ stock: 22 });
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 0, undoAvailable: false });
    expect((await inventoryHistory(db, code, 1)).total).toBe(0);
    expect(sqlite.prepare('SELECT count(*) AS total FROM inventory_context').get()?.total).toBe(0);
  });

  it('makes a prior catalogue preview and undo stale after a manual stock adjustment', async () => {
    const first = await prepareCataloguePreview(db, staffId, [
      { partNumber: code, description: 'Brake pads', listPriceCents: 5200, stock: 23 },
    ]);
    await applyCatalogue(db, first.previewId, staffId);
    const stale = await prepareCataloguePreview(db, staffId, [
      { partNumber: code, description: 'Brake pads', listPriceCents: 5200, stock: 40 },
    ]);
    await updateStock(db, staffId, { ...initialChange, expectedStock: 23, expectedVersion: await version() });
    await expect(applyCatalogue(db, stale.previewId, staffId)).rejects.toThrow(/no longer available/);
    await expect(undoCatalogue(db, 2, 'staff')).rejects.toThrow(/can no longer be undone/);
    expect(sqlite.prepare('SELECT count(*) AS total FROM catalogue_undo').get()?.total).toBe(0);
    expect((await inventoryHistory(db, code, 1)).events.map(event => event.source)).toEqual(['manual', 'catalogue']);
  });

  it('identifies checkout and cancellation sources only for parts changed in that batch', async () => {
    for (const [source, next] of [['checkout', 20], ['cancellation', 22]] as const) {
      await db.batch([
        db.prepare(`
          INSERT INTO inventory_context (id, source, actor_id, actor_name, reference)
          VALUES (1, ?, 'harbour', NULL, 'test-order')
        `).bind(source),
        db.prepare('UPDATE parts SET stock = ? WHERE part_number = ?').bind(next, code),
        db.prepare('DELETE FROM inventory_context WHERE id = 1'),
      ]);
    }
    sqlite.prepare('UPDATE parts SET list_price_cents = 5100, stock = stock WHERE part_number = ?').run(code);
    const history = await inventoryHistory(db, code, 1);
    expect(history).toMatchObject({
      total: 2,
      events: [
        { source: 'cancellation', delta: 2, actorName: null, reference: 'test-order' },
        { source: 'checkout', delta: -2, actorName: null, reference: 'test-order' },
      ],
    });
  });

  it('records a 500-part import and its undo, keeping the SQLite snapshot growth bounded', async () => {
    const size = () => Number(sqlite.prepare('PRAGMA page_count').get()?.page_count) *
      Number(sqlite.prepare('PRAGMA page_size').get()?.page_size);
    const before = size();
    const rows = Array.from({ length: 500 }, (_, index) => ({
      partNumber: `AUD-${String(index).padStart(3, '0')}`,
      description: 'Audit sample ' + 'part description '.repeat(11),
      listPriceCents: 875,
      stock: 4,
    }));
    const preview = await prepareCataloguePreview(db, staffId, rows);
    expect(await applyCatalogue(db, preview.previewId, staffId)).toEqual({ partCount: 500 });
    expect(await undoCatalogue(db, 1, 'staff')).toEqual({ partCount: 500 });
    expect((await inventoryHistory(db, '', 1)).total).toBe(1000);
    const last = await inventoryHistory(db, '', 999);
    expect(last).toMatchObject({ page: 67, pageCount: 67, total: 1000 });
    expect(last.events).toHaveLength(10);
    expect((await inventoryHistory(db, 'AUD-000', 1)).events).toMatchObject([
      { source: 'catalogue', oldStock: 4, newStock: null, delta: -4 },
      { source: 'catalogue', oldStock: null, newStock: 4, delta: 4 },
    ]);
    expect(size() - before).toBeLessThan(512 * 1024);
  });

  it('renders the adjustment form, retains the selected part on success and displays a stale write response', async () => {
    await expect(inventoryRoute(db, buyer, url)).rejects.toMatchObject({ status: 403 });
    const selectedUrl = new URL('?part=BRK-1042', url);
    const start = await (await inventoryRoute(db, staff, selectedUrl)).text();
    expect(start).toContain('data-testid="adjustment-stock">22');
    expect(start).toContain('name="expectedVersion"');
    expect(start).toContain('List price €52.00 ex VAT');
    expect(start).toContain('staff-csrf-token');
    const form = new FormData();
    for (const [name, value] of Object.entries({
      partNumber: code, mode: 'set', expectedStock: '22', expectedVersion: initialChange.expectedVersion,
      q: 'Focus', category: 'Brakes', type: 'Brake pads', stock: 'in-stock', sort: 'stock-desc',
      quantity: '4', reason: 'Recount <loading bay>',
    })) form.append(name, value);

    const response = await inventoryRoute(db, staff, url, form);
    expect(response.status).toBe(303);
    const returned = new URL(response.headers.get('Location')!, url);
    expect(returned.searchParams.get('part')).toBe(code);
    expect(Object.fromEntries(returned.searchParams)).toMatchObject({
      q: 'Focus', category: 'Brakes', type: 'Brake pads', stock: 'in-stock', sort: 'stock-desc',
    });
    const saved = await (await inventoryRoute(db, staff, returned)).text();
    expect(saved).toContain('Stock updated.');
    expect(saved).toContain('Recount &lt;loading bay&gt;');
    const stale = await inventoryRoute(db, staff, url, form);
    expect(stale.status).toBe(409);
    expect(await stale.text()).toContain('Stock changed since you opened this page.');
  });
});
