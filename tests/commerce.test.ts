import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyCatalogue, getCatalogueStatus, prepareCataloguePreview, undoCatalogue } from '../src/catalogue';
import {
  cartCount, changeCart, checkout, getCart, getOrder, listOrders, quoteCart, updateOrder,
} from '../src/commerce';
import type { Database } from '../src/database';
import { SqliteDatabase } from '../src/hosting/sqlite';

const pads = 'BRK-1042';
const filter = 'FLT-0310';
const battery = 'BAT-0075';
const harbour = 'harbour';
const lee = 'lee';
const staff = 'staff';

describe('trade ordering', () => {
  let sqlite: DatabaseSync;
  let db: Database;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const migration of ['0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce']) {
      sqlite.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
    }
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  const stock = (part = pads) => sqlite.prepare('SELECT stock FROM parts WHERE part_number = ?').get(part)?.stock;
  const orderCount = () => sqlite.prepare('SELECT count(*) AS total FROM orders').get()?.total;

  async function place(userId = harbour, part = pads, quantity = 1) {
    await changeCart(db, userId, part, 'add', quantity);
    const quote = await quoteCart(db, userId);
    return checkout(db, userId, quote.quoteToken);
  }

  // Commit a competing transaction immediately before the tested batch starts.
  // The actual statements still use the host's SQLite transaction adapter.
  function beforeBatch(action: () => Promise<unknown>): Database {
    return {
      prepare: query => db.prepare(query),
      async batch(statements) {
        await action();
        return db.batch(statements);
      },
    };
  }

  it('keeps carts separate, re-prices by tier, and allows unavailable items to be removed', async () => {
    await changeCart(db, harbour, ' brk-1042 ', 'add', 2);
    await changeCart(db, harbour, filter, 'add');
    await changeCart(db, harbour, filter, 'add', 2);
    await changeCart(db, lee, pads, 'add');
    await expect(changeCart(db, harbour, pads, 'set', 4, 1)).rejects.toMatchObject({ code: 'conflict' });
    await changeCart(db, harbour, pads, 'set', 3, 2);
    expect(await cartCount(db, harbour)).toBe(6);
    expect(await cartCount(db, lee)).toBe(1);
    expect(await getCart(db, harbour)).toMatchObject({
      tier: 'Bronze', canCheckout: true, itemCount: 6, totalCents: 16728,
    });
    expect((await getCart(db, lee)).items[0]).toMatchObject({ quantity: 1, unitPriceCents: 4420 });
    sqlite.prepare("UPDATE users SET tier = 'Gold' WHERE id = ?").run(harbour);
    expect((await getCart(db, harbour)).items[0]).toMatchObject({ unitPriceCents: 4160 });
    expect((await getCart(db, harbour)).items[0]).not.toHaveProperty('listPriceCents');
    sqlite.prepare('UPDATE parts SET stock = 0 WHERE part_number = ?').run(filter);
    sqlite.prepare('DELETE FROM parts WHERE part_number = ?').run(pads);
    expect((await getCart(db, harbour)).items).toMatchObject([
      { partNumber: pads, available: false, description: null, stock: null, unitPriceCents: null },
      { partNumber: filter, available: false, stock: 0 },
    ]);
    await expect(quoteCart(db, harbour)).rejects.toMatchObject({ code: 'conflict' });
    await changeCart(db, harbour, pads, 'remove', undefined, 3);
    await changeCart(db, harbour, filter, 'remove');
    expect(await cartCount(db, harbour)).toBe(0);
    expect(await cartCount(db, lee)).toBe(1);
  });

  it('validates input and account role even when the data layer is called directly', async () => {
    await expect(changeCart(db, harbour, pads, 'add', 1.5)).rejects.toMatchObject({ code: 'invalid' });
    await expect(changeCart(db, harbour, filter, 'add', 100)).rejects.toMatchObject({ code: 'invalid' });
    await expect(changeCart(db, harbour, pads, 'add', 23)).rejects.toMatchObject({ code: 'conflict' });
    await changeCart(db, harbour, filter, 'add', 99);
    await expect(changeCart(db, harbour, filter, 'add', 1)).rejects.toMatchObject({ code: 'invalid' });
    await expect(changeCart(db, staff, pads, 'add')).rejects.toMatchObject({ code: 'forbidden' });
    sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(harbour);
    await expect(getCart(db, harbour)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(quoteCart(db, harbour)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(changeCart(db, harbour, filter, 'remove')).rejects.toMatchObject({ code: 'forbidden' });
    expect(await cartCount(db, harbour)).toBe(0);
  });

  const quoteChanges: Array<[string, () => Promise<unknown> | unknown]> = [
    ['price', () => sqlite.prepare('UPDATE parts SET list_price_cents = 6000 WHERE part_number = ?').run(pads)],
    ['description', () => sqlite.prepare("UPDATE parts SET description = 'Updated part' WHERE part_number = ?").run(pads)],
    ['stock even when plenty remains', () => sqlite.prepare('UPDATE parts SET stock = 21 WHERE part_number = ?').run(pads)],
    ['tier', () => sqlite.prepare("UPDATE users SET tier = 'Silver' WHERE id = ?").run(harbour)],
    ['quantity', () => changeCart(db, harbour, pads, 'set', 3)],
    ['cart contents', () => changeCart(db, harbour, filter, 'add')],
    ['catalogue availability', () => sqlite.prepare('DELETE FROM parts WHERE part_number = ?').run(pads)],
    ['account access', () => sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(harbour)],
    ['quote expiry', () => sqlite.prepare('UPDATE cart_quotes SET expires_at = 0 WHERE user_id = ?').run(harbour)],
  ];

  it.each(quoteChanges)('rejects a stale quote after a change to %s', async (_label, applyChange) => {
    await changeCart(db, harbour, pads, 'add', 2);
    const quote = await quoteCart(db, harbour);
    await applyChange();
    const availableBefore = stock();
    await expect(checkout(db, harbour, quote.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(orderCount()).toBe(0);
    expect(stock()).toBe(availableBefore);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 0 });
  });

  it('blocks another account using a token and makes a same-token retry return the existing order', async () => {
    await changeCart(db, harbour, pads, 'add', 2);
    await changeCart(db, harbour, filter, 'add');
    await changeCart(db, lee, pads, 'add', 2);
    const oldQuote = await quoteCart(db, harbour);
    const quote = await quoteCart(db, harbour);
    await expect(checkout(db, harbour, oldQuote.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    await expect(checkout(db, lee, quote.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    let orderId = '';
    const racingCheckout = beforeBatch(async () => { orderId = await checkout(db, harbour, quote.quoteToken); });
    expect(await checkout(racingCheckout, harbour, quote.quoteToken)).toBe(orderId);
    expect(orderCount()).toBe(1);
    expect(stock()).toBe(20);
    expect(stock(filter)).toBe(139);
    expect(await cartCount(db, harbour)).toBe(0);
    expect(await cartCount(db, lee)).toBe(2);
    expect(await getOrder(db, lee, orderId)).toBeNull();
    await expect(checkout(db, lee, quote.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(await getOrder(db, harbour, orderId)).toMatchObject({
      id: orderId, status: 'Submitted', tier: 'Bronze', totalCents: 10256, itemCount: 3,
      items: [
        { partNumber: pads, unitPriceCents: 4680, lineTotalCents: 9360 },
        { partNumber: filter, unitPriceCents: 896, lineTotalCents: 896 },
      ],
    });
    expect((await getOrder(db, harbour, orderId))?.items[0]).not.toHaveProperty('listPriceCents');
  });

  it('cannot oversell or partially reserve stock when another customer wins the checkout race', async () => {
    sqlite.prepare('UPDATE parts SET stock = 1 WHERE part_number = ?').run(pads);
    await changeCart(db, harbour, pads, 'add');
    await changeCart(db, harbour, filter, 'add', 2);
    await changeCart(db, lee, pads, 'add');
    const losingQuote = await quoteCart(db, harbour);
    const winningQuote = await quoteCart(db, lee);
    const racingCheckout = beforeBatch(() => checkout(db, lee, winningQuote.quoteToken));
    await expect(checkout(racingCheckout, harbour, losingQuote.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(orderCount()).toBe(1);
    expect(stock()).toBe(0);
    expect(stock(filter)).toBe(140);
    expect(await cartCount(db, harbour)).toBe(3);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 1, undoAvailable: false });
  });

  it('rolls back the order and keeps the reviewed cart if the stock write fails', async () => {
    await changeCart(db, harbour, pads, 'add', 2);
    const quote = await quoteCart(db, harbour);
    sqlite.exec(`
      CREATE TRIGGER reject_test_stock_write BEFORE UPDATE OF stock ON parts
      BEGIN
        SELECT RAISE(ABORT, 'Test stock write failed');
      END;
    `);
    await expect(checkout(db, harbour, quote.quoteToken)).rejects.toThrow('Test stock write failed');
    expect(orderCount()).toBe(0);
    expect(stock()).toBe(22);
    expect(await cartCount(db, harbour)).toBe(2);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 0 });

    sqlite.exec('DROP TRIGGER reject_test_stock_write');
    const orderId = await checkout(db, harbour, quote.quoteToken);
    expect(await getOrder(db, harbour, orderId)).toMatchObject({ status: 'Submitted', itemCount: 2 });
  });

  it('returns stock exactly once if buyer and staff both try to cancel the same order', async () => {
    const orderId = await place(harbour, pads, 2);
    await expect(updateOrder(db, lee, orderId, 'Submitted', 'Cancelled')).rejects.toMatchObject({ code: 'not_found' });
    await expect(updateOrder(db, harbour, orderId, 'Submitted', 'Ready')).rejects.toMatchObject({ code: 'forbidden' });
    const racingCancel = beforeBatch(() => updateOrder(db, staff, orderId, 'Submitted', 'Cancelled'));
    await expect(updateOrder(racingCancel, harbour, orderId, 'Submitted', 'Cancelled'))
      .rejects.toMatchObject({ code: 'conflict' });
    expect(await getOrder(db, staff, orderId)).toMatchObject({ status: 'Cancelled' });
    expect(stock()).toBe(22);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 2, undoAvailable: false });
  });

  it('enforces pickup transitions, keeps snapshots, and restores stock to a removed part', async () => {
    const collection = await place(harbour, pads);
    const cancellation = await place(harbour, filter, 3);
    await expect(updateOrder(db, staff, collection, 'Submitted', 'Collected')).rejects.toMatchObject({ code: 'invalid' });
    await updateOrder(db, staff, collection, 'Submitted', 'Ready');
    await expect(updateOrder(db, harbour, collection, 'Ready', 'Cancelled')).rejects.toMatchObject({ code: 'forbidden' });
    await updateOrder(db, staff, collection, 'Ready', 'Collected');
    await expect(updateOrder(db, staff, collection, 'Collected', 'Cancelled')).rejects.toMatchObject({ code: 'invalid' });
    expect(stock()).toBe(21);
    sqlite.prepare('UPDATE parts SET list_price_cents = 9999 WHERE part_number = ?').run(pads);
    sqlite.prepare("UPDATE users SET tier = 'Silver' WHERE id = ?").run(harbour);
    expect(await getOrder(db, harbour, collection)).toMatchObject({
      tier: 'Bronze', status: 'Collected', totalCents: 4680,
    });
    sqlite.prepare('DELETE FROM parts WHERE part_number = ?').run(filter);
    await updateOrder(db, staff, cancellation, 'Submitted', 'Ready');
    await updateOrder(db, staff, cancellation, 'Ready', 'Cancelled');
    expect(stock(filter)).toBe(3);
    expect(sqlite.prepare('SELECT list_price_cents FROM parts WHERE part_number = ?').get(filter)?.list_price_cents)
      .toBe(995);
  });

  it('invalidates staged catalogue imports and undo after reservation and cancellation', async () => {
    const currentPart = { partNumber: pads, description: 'Brake pads', listPriceCents: 5200, stock: 20 };
    const previous = await prepareCataloguePreview(db, staff, [currentPart]);
    await applyCatalogue(db, previous.previewId, staff);
    const next = await prepareCataloguePreview(db, staff, [{ ...currentPart, stock: 29 }]);
    const placed = await place();
    expect(stock()).toBe(19);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 2, undoAvailable: false });
    expect(sqlite.prepare('SELECT count(*) AS rows FROM catalogue_undo').get()?.rows).toBe(0);
    await expect(undoCatalogue(db, 2)).rejects.toThrow('can no longer be undone');
    await expect(applyCatalogue(db, next.previewId, staff)).rejects.toThrow('no longer available');
    const beforeCancellation = await prepareCataloguePreview(db, staff, [{ ...currentPart, stock: 29 }]);
    await updateOrder(db, harbour, placed, 'Submitted', 'Cancelled');
    expect(stock()).toBe(20);
    await expect(applyCatalogue(db, beforeCancellation.previewId, staff)).rejects.toThrow('no longer available');
  });

  it('paginates visible orders and filters by pickup status', async () => {
    const first = await place();
    const second = await place(lee, filter);
    const third = await place(harbour, battery);
    await updateOrder(db, staff, first, 'Submitted', 'Ready');
    await updateOrder(db, staff, third, 'Submitted', 'Cancelled');
    const setCreated = sqlite.prepare('UPDATE orders SET created_at = ? WHERE id = ?');
    [first, second, third].forEach((id, index) => setCreated.run(index + 1, id));

    expect(await listOrders(db, staff, { page: 2, pageSize: 1 })).toMatchObject({
      orders: [{ id: second }], page: 2, pageCount: 3, total: 3,
    });
    expect(await listOrders(db, harbour, { page: 999, pageSize: 1 })).toMatchObject({
      orders: [{ id: first }], page: 2, pageCount: 2, total: 2,
    });
    expect(await listOrders(db, staff, { status: 'Ready' })).toMatchObject({
      orders: [{ id: first, status: 'Ready' }], page: 1, pageCount: 1, total: 1,
    });
    expect(await listOrders(db, harbour, { status: 'Submitted' })).toEqual({
      orders: [], page: 1, pageCount: 1, total: 0,
    });
    sqlite.prepare("UPDATE users SET status = 'pending' WHERE id = ?").run(lee);
    expect((await listOrders(db, lee)).orders).toEqual([]);
    expect(await getOrder(db, lee, second)).toBeNull();
  });
});
