import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../src/auth';
import { applyCatalogue, getCatalogueStatus, prepareCataloguePreview, undoCatalogue } from '../src/catalogue';
import { changeCart, checkout, getCart, getOrder, quoteCart, setCoupon, updateOrder } from '../src/commerce';
import type { Database } from '../src/database';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { getInventoryPart, inventoryHistory, updateStock } from '../src/inventory';
import { inventoryPartRoute } from '../src/inventory-part-form';
import { createInventoryPart, deleteInventoryPart } from '../src/inventory-parts';
import { findParts, readFilters } from '../src/search';

const schema = [
  '0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce', '0007_addresses', '0008_coupons',
  '0009_checkout', '0010_inventory', '0011_discounts', '0012_images', '0013_sale_prices', '0014_order_vat',
  '0016_upload_history',
].map(file => readFileSync(`migrations/${file}.sql`, 'utf8')).join('\n');

const staff = 'staff';
const buyer = 'harbour';
const code = 'BRK-1042';
const input = {
  partNumber: ' air-2026/a ', description: ' Air filter Ford Focus ', price: '12.3', stock: '8', reason: ' New range ',
};
const remove = { partNumber: code, reason: 'Discontinued' };
const session: Session = {
  user: { id: staff, name: 'Ballykeel Staff', role: 'staff', tier: null },
  tokenHash: 'staff-session', csrf: 'sample-token',
};
const path = '/staff/inventory';

function fields(values: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return form;
}

describe('manual inventory additions and removals', () => {
  let sqlite: DatabaseSync;
  let db: Database;
  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    sqlite.exec(schema);
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  it('carries list filters through add, validation and cancel without accepting an external return path', async () => {
    const query = '?q=brake+%26+pads&category=Brakes&type=Brake+pads&stock=low&sort=stock-asc&page=2';
    const url = new URL(path + '/new' + query + '&part=BAT-0075&historyPage=2&return=https://elsewhere.example', 'https://test.example');
    const form = fields({ ...input, revision: '0', price: '-1' });
    const initial = await inventoryPartRoute(db, session, url);
    const invalid = await inventoryPartRoute(db, session, url, form);
    expect(invalid.status).toBe(422);
    for (const html of [await initial.text(), await invalid.text()]) {
      const escaped = query.replaceAll('&', '&amp;');
      expect(html).toContain(`href="${path}${escaped}">Cancel`);
      expect(html).toContain(`href="${path}${escaped}">← Back to inventory`);
      expect(html).toContain(`action="${path}/new${escaped}"`);
      expect(html).not.toContain('elsewhere.example');
    }
    form.set('price', input.price);
    const created = await inventoryPartRoute(db, session, url, form);
    expect(created.headers.get('Location')).toBe(path + query + '&notice=created&part=AIR-2026%2FA#stock-adjustment');
  });

  it('retains the filtered list across deletion and never uses a query part as the posted target', async () => {
    const query = '?q=pad&category=Brakes&type=Brake+pads&stock=low&sort=price-desc&page=3';
    const url = new URL(path + '/delete' + query + '&part=' + code, 'https://test.example');
    const initial = await inventoryPartRoute(db, session, url);
    const form = fields({ ...remove, revision: '0' });
    const invalid = await inventoryPartRoute(db, session, url, form);
    expect(invalid.status).toBe(422);
    for (const html of [await initial.text(), await invalid.text()]) {
      const escaped = query.replaceAll('&', '&amp;');
      expect(html).toContain(`href="${path}${escaped}">Cancel`);
      expect(html).toContain(`action="${path}/delete${escaped}"`);
      expect(html).toContain(`name="partNumber" value="${code}"`);
    }
    form.set('confirm', code);
    url.searchParams.set('part', 'FLT-0310');
    const deleted = await inventoryPartRoute(db, session, url, form);
    expect(deleted.headers.get('Location')).toBe(path + query + '&notice=deleted');
    expect(await getInventoryPart(db, code)).toBeNull();
    expect(await getInventoryPart(db, 'FLT-0310')).not.toBeNull();
  });

  it('keeps the original add and delete destinations without valid filters', async () => {
    const add = new URL(path + '/new?stock=unknown&sort=invalid&page=0&category=invalid', 'https://test.example');
    const cancelAdd = await inventoryPartRoute(db, session, add);
    expect(await cancelAdd.text()).toContain(`href="${path}">Cancel`);
    const created = await inventoryPartRoute(db, session, add, fields({ ...input, revision: '0' }));
    expect(created.headers.get('Location')).toBe(path + '?notice=created&part=AIR-2026%2FA#stock-adjustment');
    const del = new URL(path + '/delete?part=' + code, add);
    const cancelDelete = await inventoryPartRoute(db, session, del);
    expect(await cancelDelete.text()).toContain(`href="${path}?q=${code}">Cancel`);
    const deleted = await inventoryPartRoute(db, session, del, fields({ ...remove, confirm: code, revision: '1' }));
    expect(deleted.headers.get('Location')).toBe(path + '?notice=deleted');
  });

  it('uses the import rules, updates trade search and logs both changes under the staff name', async () => {
    const filters = readFilters(new URLSearchParams({ q: 'AIR-2026/A' }));
    await createInventoryPart(db, staff, input, 0);
    expect(await findParts(db, filters, 'Bronze')).toMatchObject({
      total: 1, parts: [{ partNumber: 'AIR-2026/A', description: 'Air filter Ford Focus', stock: 8,
        category: 'Filters', partType: 'Air filters', priceCents: 1107 }],
    });
    await deleteInventoryPart(db, staff, { ...remove, partNumber: input.partNumber }, 1);
    expect((await findParts(db, filters, 'Bronze')).total).toBe(0);
    expect((await inventoryHistory(db, 'AIR-2026/A', 1)).events).toMatchObject([
      { source: 'manual', actorName: 'Ballykeel Staff', oldStock: 8, newStock: null, delta: -8, reason: 'Discontinued' },
      { source: 'manual', actorName: 'Ballykeel Staff', oldStock: null, newStock: 8, delta: 8, reason: 'New range' },
    ]);
    expect(await getCatalogueStatus(db)).toEqual({ partCount: 5, revision: 2, undoAvailable: false });
    expect(sqlite.prepare('SELECT * FROM inventory_context').get()).toBeUndefined();
  });

  it('rejects invalid fields, duplicate codes and missing parts without changing inventory', async () => {
    for (const change of [
      { partNumber: '' }, { partNumber: 'BAD CODE' }, { description: ' ' }, { description: 'x'.repeat(241) },
      { price: '-1' }, { price: '0.001' }, { price: '1e2' }, { stock: '1.5' }, { stock: '1000001' },
      { reason: '  ' }, { reason: 'a\0b' }, { reason: 'x'.repeat(241) },
    ]) await expect(createInventoryPart(db, staff, { ...input, ...change }, 0)).rejects.toMatchObject({ status: 422 });
    for (const change of [{ partNumber: '?' }, { reason: '' }]) {
      await expect(deleteInventoryPart(db, staff, { ...remove, ...change }, 0)).rejects.toMatchObject({ status: 422 });
    }
    await expect(deleteInventoryPart(db, staff, remove, -1)).rejects.toMatchObject({ status: 422 });
    await expect(createInventoryPart(db, staff, input, NaN)).rejects.toMatchObject({ status: 422 });
    await expect(createInventoryPart(db, staff, { ...input, partNumber: code.toLowerCase() }, 0))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('already exists') });
    await expect(deleteInventoryPart(db, staff, input, 0)).rejects.toMatchObject({ status: 404 });
    expect(await getCatalogueStatus(db)).toEqual({ partCount: 5, revision: 0, undoAvailable: false });
    expect((await inventoryHistory(db, '', 1)).total).toBe(0);
  });

  it('checks the staff role and active status in the write itself', async () => {
    sqlite.exec("UPDATE users SET status = 'suspended' WHERE id = 'staff'");
    for (const actor of [buyer, staff, 'missing']) {
      await expect(createInventoryPart(db, actor, input, 0)).rejects.toMatchObject({ status: 403 });
      await expect(deleteInventoryPart(db, actor, remove, 0)).rejects.toMatchObject({ status: 403 });
    }
    expect(await getCatalogueStatus(db)).toMatchObject({ partCount: 5, revision: 0 });
    expect((await inventoryHistory(db, '', 1)).total).toBe(0);
  });

  it('rejects a stale revision without discarding carts, staged imports or undo', async () => {
    const replacement = { partNumber: code, description: 'Front brake pads', listPriceCents: 5000, stock: 21 };
    const first = await prepareCataloguePreview(db, staff, [replacement]);
    await applyCatalogue(db, first.previewId, staff);
    const second = await prepareCataloguePreview(db, staff, [{ ...replacement, stock: 15 }]);
    await changeCart(db, buyer, code, 'add');
    await expect(deleteInventoryPart(db, staff, remove, 0)).rejects.toMatchObject({ status: 409 });
    await expect(createInventoryPart(db, staff, input, 0)).rejects.toMatchObject({ status: 409 });
    expect((await getCart(db, buyer)).itemCount).toBe(1);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 1, undoAvailable: true });
    await applyCatalogue(db, second.previewId, staff);
    const third = await prepareCataloguePreview(db, staff, [replacement]);
    await createInventoryPart(db, staff, input, 2);
    await expect(applyCatalogue(db, third.previewId, staff)).rejects.toThrow(/no longer available/);
    await expect(undoCatalogue(db, 3, 'staff')).rejects.toThrow(/no longer be undone/);
    expect(sqlite.prepare('SELECT * FROM catalogue_undo').get()).toBeUndefined();
  });

  it('checks the revision inside the batch when a stock adjustment wins the race', async () => {
    const original = (await getInventoryPart(db, code))!;
    const racing: Database = {
      prepare: sql => db.prepare(sql),
      async batch(statements) {
        await updateStock(db, staff, {
          partNumber: code, expectedStock: 22, expectedVersion: original.version, mode: 'set', quantity: 3, reason: 'Count',
        });
        return db.batch(statements);
      },
    };
    await expect(deleteInventoryPart(racing, staff, remove, 0)).rejects.toMatchObject({ status: 409 });
    expect((await inventoryHistory(db, code, 1)).events.map(event => event.reason)).toEqual(['Count']);
    expect(await getCatalogueStatus(db)).toMatchObject({ partCount: 5, revision: 1 });
  });

  it('blocks deletion on open orders and preserves completed receipts after deletion', async () => {
    await changeCart(db, buyer, code, 'add');
    const id = await checkout(db, buyer, (await quoteCart(db, buyer)).quoteToken);
    const blocked = { status: 409, message: expect.stringContaining('open order') };
    await expect(deleteInventoryPart(db, staff, remove, 1)).rejects.toMatchObject(blocked);
    await updateOrder(db, staff, id, 'Submitted', 'Ready');
    await expect(deleteInventoryPart(db, staff, remove, 1)).rejects.toMatchObject(blocked);
    await updateOrder(db, staff, id, 'Ready', 'Collected');
    const receipt = await getOrder(db, staff, id);
    expect(receipt?.items).toMatchObject([{ partNumber: code, unitPriceCents: 4680 }]);
    await deleteInventoryPart(db, staff, remove, 1);
    expect(await getOrder(db, buyer, id)).toEqual(receipt);
    expect(await getOrder(db, staff, id)).toEqual(receipt);
  });

  it('rejects a count for a deleted part even if a replacement has the same code and quantity', async () => {
    const original = (await getInventoryPart(db, code))!;
    await deleteInventoryPart(db, staff, remove, 0);
    await createInventoryPart(db, staff, { ...input, partNumber: code, stock: '22' }, 1);
    await expect(updateStock(db, staff, {
      partNumber: code, expectedStock: original.stock, expectedVersion: original.version,
      mode: 'set', quantity: 3, reason: 'Count from the previous shelf',
    })).rejects.toMatchObject({ status: 409 });
    expect(await getInventoryPart(db, code)).toMatchObject({ stock: 22, listPriceCents: 1230 });
    expect((await inventoryHistory(db, code, 1)).total).toBe(2);
  });

  it('rejects stale counts after checkout and cancellation return the stock to its starting value', async () => {
    const original = (await getInventoryPart(db, code))!;
    await changeCart(db, buyer, code, 'add', 2);
    const id = await checkout(db, buyer, (await quoteCart(db, buyer)).quoteToken);
    await updateOrder(db, buyer, id, 'Submitted', 'Cancelled');
    await expect(updateStock(db, staff, {
      partNumber: code, expectedStock: original.stock, expectedVersion: original.version,
      mode: 'adjust', quantity: 2, reason: 'Returned units',
    })).rejects.toMatchObject({ status: 409 });
    expect((await getInventoryPart(db, code))?.stock).toBe(22);
    expect((await inventoryHistory(db, code, 1)).total).toBe(2);
  });

  it('keeps the import undo available when a pre-import count is submitted after a price-only change', async () => {
    const original = (await getInventoryPart(db, code))!;
    const preview = await prepareCataloguePreview(db, staff, [{ ...original, listPriceCents: 5600 }]);
    await applyCatalogue(db, preview.previewId, staff);
    await expect(updateStock(db, staff, {
      partNumber: code, expectedStock: original.stock, expectedVersion: original.version,
      mode: 'set', quantity: 20, reason: 'Earlier count',
    })).rejects.toMatchObject({ status: 409 });
    await undoCatalogue(db, 1, 'staff');
    expect(await getInventoryPart(db, code)).toMatchObject({ stock: 22, listPriceCents: 5200 });
  });

  it('removes associated photos, discounts, cart lines and reviews while retaining unrelated carts', async () => {
    sqlite.exec(`
      INSERT INTO part_images VALUES ('BRK-1042', 'sample', 'image/png', 1, 1, 1, 'AA==');
      INSERT INTO part_discounts (part_number, percent) VALUES ('BRK-1042', 20);
    `);
    await changeCart(db, buyer, code, 'add');
    await setCoupon(db, buyer, 'SAVE10');
    await quoteCart(db, buyer);
    await changeCart(db, 'lee', code, 'add');
    await changeCart(db, 'lee', 'FLT-0310', 'add');
    await quoteCart(db, 'lee');
    await changeCart(db, 'lee', code, 'remove');
    await changeCart(db, 'oak', 'FLT-0310', 'add');
    const unrelated = await quoteCart(db, 'oak');
    await deleteInventoryPart(db, staff, remove, 0);
    expect(await getCart(db, buyer)).toMatchObject({ items: [], couponCode: null });
    expect((await getCart(db, 'lee')).items).toMatchObject([{ partNumber: 'FLT-0310' }]);
    expect(sqlite.prepare('SELECT token FROM cart_quotes').all()).toEqual([{ token: unrelated.quoteToken }]);
    expect(sqlite.prepare('SELECT * FROM part_images').get()).toBeUndefined();
    expect(sqlite.prepare('SELECT * FROM part_discounts').get()).toBeUndefined();
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('rolls back the cart, review, audit log and part when a late statement fails', async () => {
    await changeCart(db, buyer, code, 'add');
    const quote = await quoteCart(db, buyer);
    sqlite.exec(`CREATE TRIGGER reject_revision BEFORE UPDATE ON catalogue_state
      BEGIN SELECT RAISE(ABORT, 'Revision failed'); END;`);
    await expect(deleteInventoryPart(db, staff, remove, 0)).rejects.toThrow('Revision failed');
    await expect(createInventoryPart(db, staff, input, 0)).rejects.toThrow('Revision failed');
    expect(sqlite.prepare('SELECT token FROM cart_quotes').get()?.token).toBe(quote.quoteToken);
    expect((await getCart(db, buyer)).items).toMatchObject([{ partNumber: code }]);
    expect(await getCatalogueStatus(db)).toMatchObject({ partCount: 5, revision: 0 });
    expect((await inventoryHistory(db, '', 1)).total).toBe(0);
    expect(sqlite.prepare('SELECT * FROM inventory_context').get()).toBeUndefined();
  });
});
