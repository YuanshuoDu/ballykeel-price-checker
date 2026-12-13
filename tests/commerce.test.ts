import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { changeAddress, listAddresses, saveAddress } from '../src/addresses';
import type { Session } from '../src/auth';
import { applyCatalogue, getCatalogueStatus, prepareCataloguePreview, undoCatalogue } from '../src/catalogue';
import {
  cartCount, changeCart, checkout, getCart, getOrder, listOrders, quoteCart, setCoupon, updateCartQuantities, updateOrder,
} from '../src/commerce';
import { cartRoute } from '../src/commerce-routes';
import { createCoupon, listCoupons, setCouponActive } from '../src/coupons';
import { saveDiscount, setDiscountActive } from '../src/discounts';
import type { Database } from '../src/database';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { prepareCorrection } from '../src/upload-history';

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
    for (const migration of ['0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce',
      '0007_addresses', '0008_coupons', '0009_checkout', '0010_inventory',
      '0011_discounts', '0012_images', '0013_sale_prices', '0014_order_vat', '0016_upload_history']) {
      sqlite.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
    }
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  const stock = (part = pads) => sqlite.prepare('SELECT stock FROM parts WHERE part_number = ?').get(part)?.stock;
  const orderCount = () => sqlite.prepare('SELECT count(*) AS total FROM orders').get()?.total;
  const movements = () => sqlite.prepare(`
    SELECT part_number, old_stock, new_stock, delta, source, actor_id, reference FROM inventory_log
    ORDER BY part_number, id
  `).all();

  async function deliveryAddress() {
    const session: Session = {
      user: { id: harbour, name: 'Harbour Motors', role: 'trade', tier: 'Bronze' },
      tokenHash: 'harbour-session', csrf: 'sample-token',
    };
    sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?, unixepoch() + 600)')
      .run(session.tokenHash, harbour, session.csrf);
    await saveAddress(db, session, {
      recipient: 'Casey Example', line1: '2 Example Yard', line2: '', city: 'Cork', county: 'Cork',
      postcode: 'T12 AB34', phone: '021 555 0100',
    });
    const [address] = await listAddresses(db, harbour);
    return { session, address };
  }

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

  function offer(percent = 20, expectedVersion = 0, partNumber = pads) {
    return saveDiscount(db, staff, { partNumber, percent, expectedVersion, startsAt: null, endsAt: null });
  }

  it('checks the displayed part and twice-rounded sale price before a native or quick add', async () => {
    const { session } = await deliveryAddress();
    const url = new URL('https://test.example/cart/add');
    const form = new FormData();
    form.set('partNumber', filter);
    form.set('quantity', '1');
    form.set('previous', '0');
    const description = sqlite.prepare('SELECT description FROM parts WHERE part_number = ?').get(filter)!.description;
    const original = { tier: 'Bronze', description, priceCents: 896 };
    const add = (value: unknown, json = false) => {
      form.set('displayed', JSON.stringify(value));
      return cartRoute(db, session, url, form, json);
    };
    expect((await add({})).status).toBe(422);
    expect((await add({ ...original, priceCents: -1 }, true)).status).toBe(422);
    expect((await add({ ...original, description: 'Former part' })).status).toBe(409);
    expect((await add({ ...original, tier: 'Silver' }, true)).status).toBe(409);
    await offer(20, 0, filter);
    expect((await add(original)).status).toBe(409);
    expect((await add(original, true)).status).toBe(409);
    expect((await getCart(db, harbour)).itemCount).toBe(0);
    const current = { ...original, priceCents: 717 };
    expect((await add(current, true)).status).toBe(200);
    form.set('previous', '1');
    sqlite.prepare('UPDATE parts SET list_price_cents = 1495 WHERE part_number = ?').run(filter);
    expect((await add(current)).status).toBe(409);
    expect((await getCart(db, harbour)).itemCount).toBe(1);
  });

  it('updates all edited cart lines together without overwriting another garage or changing stock', async () => {
    const { session, address } = await deliveryAddress();
    for (const id of [harbour, lee]) {
      await changeCart(db, id, pads, 'add', 1);
      await changeCart(db, id, filter, 'add', 1);
    }
    const before = stock();
    const form = new FormData();
    form.set('edits', JSON.stringify([[pads, 1, 2], [filter, 1, 3]]));
    form.set('fulfilment', 'delivery');
    form.set('addressId', address.id);
    const url = new URL('https://test.example/cart/update');
    const updated = await cartRoute(db, session, url, form);
    expect(updated.headers.get('Location')).toBe('/cart?notice=updated&delivery=' + address.id);
    expect((await getCart(db, harbour)).items.map(item => item.quantity)).toEqual([2, 3]);
    expect((await getCart(db, lee)).items.map(item => item.quantity)).toEqual([1, 1]);
    expect(stock()).toBe(before);
    expect((await cartRoute(db, session, url, form)).status).toBe(409);
    form.set('quantity', '4');
    expect((await cartRoute(db, session, url, form)).status).toBe(422);
    const stale = await cartRoute(db, session, new URL('https://test.example/cart?delivery=deleted'));
    const html = await stale.text();
    expect(html).toContain('<option value="" selected>Choose a delivery address</option>');
    expect(html).toContain('href="/account/addresses?return=cart"');
  });

  it('rejects invalid batches and writes nothing if one line has changed, disappeared or exceeds stock', async () => {
    await changeCart(db, harbour, pads, 'add', 1);
    await changeCart(db, harbour, filter, 'add', 1);
    const edit = [filter, 1, 3];
    for (const invalid of [[pads, 1, 0], [pads, 1, 2.5], [pads, 1, 100], edit]) {
      await expect(updateCartQuantities(db, harbour, [edit, invalid])).rejects.toMatchObject({ code: 'invalid' });
    }
    for (const conflict of [[pads, 2, 3], [pads, 1, 99], [battery, 1, 2]]) {
      await expect(updateCartQuantities(db, harbour, [edit, conflict])).rejects.toMatchObject({ code: 'conflict' });
      expect((await getCart(db, harbour)).items.map(item => item.quantity)).toEqual([1, 1]);
    }
    await expect(updateCartQuantities(db, staff, [edit, [pads, 1, 2]])).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('rounds VAT once on the final net amount and keeps a zero total distinct from a historical order', async () => {
    await changeCart(db, harbour, filter, 'add', 2);
    await setCoupon(db, harbour, 'SAVE10');
    const tax = { totalCents: 1613, vatCents: 371, totalInclVatCents: 1984, vatRatePercent: 23 };
    expect(await getCart(db, harbour)).toMatchObject(tax);
    const review = await quoteCart(db, harbour);
    expect(review).toMatchObject(tax);
    const id = await checkout(db, harbour, review.quoteToken);
    expect((await listOrders(db, staff)).orders[0]).toMatchObject(tax);
    expect(await getOrder(db, harbour, id)).toMatchObject(tax);
    sqlite.prepare('UPDATE orders SET vat_cents = NULL, vat_rate_percent = NULL WHERE id = ?').run(id);
    expect(await getOrder(db, staff, id)).toMatchObject({
      totalCents: 1613, vatCents: null, totalInclVatCents: null, vatRatePercent: null,
    });
    await createCoupon(db, staff, {
      code: 'FREE', kind: 'percent', amount: 100, expiresAt: null, minCents: 0, usageLimit: null,
    });
    await changeCart(db, harbour, pads, 'add', 1);
    await setCoupon(db, harbour, 'FREE');
    const free = await quoteCart(db, harbour);
    const other = await checkout(db, harbour, free.quoteToken);
    expect(await getOrder(db, staff, other)).toMatchObject({
      totalCents: 0, vatCents: 0, totalInclVatCents: 0, vatRatePercent: 23,
    });
  });

  it('rounds each discounted unit before quantity and records both savings even after the rule changes', async () => {
    // €9.95 list → €8.96 Bronze → €7.17 on sale. Three units then qualify for SAVE10.
    await offer(20, 0, filter);
    await changeCart(db, harbour, filter, 'add', 3);
    await changeCart(db, harbour, pads, 'add', 1);
    await setCoupon(db, harbour, 'SAVE10');
    const expected = {
      listTotalCents: 8185, tradeSubtotalCents: 7368, partsSubtotalCents: 6831,
      couponDiscountCents: 683, totalCents: 6148, itemCount: 4,
      vatRatePercent: 23, vatCents: 1414, totalInclVatCents: 7562,
    };
    expect(await getCart(db, harbour)).toMatchObject(expected);
    const quote = await quoteCart(db, harbour);
    expect(quote).toMatchObject(expected);
    const id = await checkout(db, harbour, quote.quoteToken);
    await offer(35, 1, filter);
    for (const actor of [harbour, staff]) {
      const receipt = await getOrder(db, actor, id);
      expect(receipt).toMatchObject(expected);
      expect(receipt?.items).toMatchObject([
        { partNumber: pads, salePercent: null, unitPriceCents: 4680 },
        { partNumber: filter, salePercent: 20, tradeUnitCents: 896, unitPriceCents: 717, lineTotalCents: 2151 },
      ]);
    }
    expect(await checkout(db, harbour, quote.quoteToken)).toBe(id);
    expect(stock(filter)).toBe(137);
  });

  it('uses the post-sale subtotal for minimum spend and blocks stale coupon selections', async () => {
    await changeCart(db, harbour, pads, 'add');
    await setCoupon(db, harbour, 'GARAGE5');
    const old = await quoteCart(db, harbour);
    await offer();
    expect(await getCart(db, harbour)).toMatchObject({
      tradeSubtotalCents: 4680, partsSubtotalCents: 3744, couponDiscountCents: 0, canCheckout: false,
    });
    await expect(setCoupon(db, harbour, 'GARAGE5')).rejects.toMatchObject({ code: 'invalid' });
    await expect(quoteCart(db, harbour)).rejects.toMatchObject({ code: 'conflict' });
    await expect(checkout(db, harbour, old.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    await setCoupon(db, harbour, 'SAVE10');
    expect(await getCart(db, harbour)).toMatchObject({ totalCents: 3370, canCheckout: true });
    expect(movements()).toEqual([]);
  });

  it('guards the final insert against an expired, replaced or paused-and-resumed sale', async () => {
    await offer();
    await changeCart(db, harbour, pads, 'add', 2);
    const first = await quoteCart(db, harbour);
    await setDiscountActive(db, staff, pads, 1, false);
    await setDiscountActive(db, staff, pads, 2, true);
    await expect(checkout(db, harbour, first.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    const second = await quoteCart(db, harbour);
    await expect(checkout(beforeBatch(() => offer(30, 3)), harbour, second.quoteToken))
      .rejects.toMatchObject({ code: 'conflict' });
    const third = await quoteCart(db, harbour);
    const expired = beforeBatch(async () => sqlite.exec("UPDATE part_discounts SET ends_at = unixepoch()"));
    await expect(checkout(expired, harbour, third.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(await getCart(db, harbour)).toMatchObject({ itemCount: 2, totalCents: 9360 });
    expect(orderCount()).toBe(0);
    expect(movements()).toEqual([]);
  });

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
    ['pre-VAT review', () => sqlite.exec('UPDATE cart_quotes SET vat_rate_percent = NULL, vat_cents = NULL')],
    ['VAT rate change', () => sqlite.exec('UPDATE cart_quotes SET vat_rate_percent = 21')],
    ['VAT mismatch', () => sqlite.exec('UPDATE cart_quotes SET vat_cents = vat_cents + 1')],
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
    expect(movements()).toEqual([
      { part_number: pads, old_stock: 22, new_stock: 20, delta: -2, source: 'checkout', actor_id: harbour, reference: orderId },
      { part_number: filter, old_stock: 140, new_stock: 139, delta: -1, source: 'checkout', actor_id: harbour, reference: orderId },
    ]);
    expect(sqlite.prepare('SELECT * FROM inventory_context').get()).toBeUndefined();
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
    expect(movements()).toEqual([]);
    expect(sqlite.prepare('SELECT * FROM inventory_context').get()).toBeUndefined();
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
    expect(movements()).toEqual([
      { part_number: pads, old_stock: 22, new_stock: 20, delta: -2, source: 'checkout', actor_id: harbour, reference: orderId },
      { part_number: pads, old_stock: 20, new_stock: 22, delta: 2, source: 'cancellation', actor_id: staff, reference: orderId },
    ]);
    expect(sqlite.prepare('SELECT * FROM inventory_context').get()).toBeUndefined();
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 2, undoAvailable: false });
  });

  it.each([
    { couponCode: 'SAVE10', couponDiscountCents: 468, totalCents: 4212 },
    { couponCode: 'GARAGE5', couponDiscountCents: 500, totalCents: 4180 },
  ])('applies $couponCode after Bronze pricing and restores one use on cancellation', async discount => {
    await changeCart(db, harbour, pads, 'add');
    await setCoupon(db, harbour, ' ' + discount.couponCode.toLowerCase() + ' ');
    const totals = { tier: 'Bronze', listTotalCents: 5200, tradeSubtotalCents: 4680, ...discount };
    expect(await getCart(db, harbour)).toMatchObject(totals);
    const review = await quoteCart(db, harbour);
    expect(review).toMatchObject(totals);
    const id = await checkout(db, harbour, review.quoteToken);
    expect(await getOrder(db, harbour, id)).toMatchObject(totals);
    const coupon = async () => (await listCoupons(db, harbour)).find(c => c.code === discount.couponCode);
    expect(await coupon()).toMatchObject({ used: 1, redeemed: true });

    await changeCart(db, harbour, pads, 'add');
    await expect(setCoupon(db, harbour, discount.couponCode)).rejects.toMatchObject({ code: 'invalid' });
    expect(await checkout(db, harbour, review.quoteToken)).toBe(id);
    expect(await getCart(db, harbour)).toMatchObject({ itemCount: 1, couponCode: null });
    expect(stock()).toBe(21);
    expect(movements()).toHaveLength(1);
    await updateOrder(db, harbour, id, 'Submitted', 'Cancelled');
    await expect(updateOrder(db, staff, id, 'Submitted', 'Cancelled')).rejects.toMatchObject({ code: 'conflict' });
    expect(await checkout(db, harbour, review.quoteToken)).toBe(id);
    expect(await coupon()).toMatchObject({ used: 0, redeemed: false });
    expect(await getOrder(db, harbour, id)).toMatchObject({ ...totals, status: 'Cancelled' });
    expect(orderCount()).toBe(1);
    expect(stock()).toBe(22);
    expect(movements()).toHaveLength(2);
    await setCoupon(db, harbour, discount.couponCode);
    expect(await quoteCart(db, harbour)).toMatchObject(totals);
  });

  it('keeps a valid coupon after an unknown code and retires a quote when the selection changes', async () => {
    await changeCart(db, harbour, pads, 'add');
    await setCoupon(db, harbour, 'SAVE10');
    const review = await quoteCart(db, harbour);
    await expect(setCoupon(db, harbour, 'UNKNOWN')).rejects.toMatchObject({ code: 'invalid' });
    expect(await getCart(db, harbour)).toMatchObject({ couponCode: 'SAVE10', totalCents: 4212 });
    await setCoupon(db, harbour, 'GARAGE5');
    expect(await getCart(db, harbour)).toMatchObject({ couponCode: 'GARAGE5', totalCents: 4180 });
    await expect(checkout(db, harbour, review.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    const next = await quoteCart(db, harbour);
    await setCoupon(db, harbour, null);
    await expect(checkout(db, harbour, next.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(await getCart(db, harbour)).toMatchObject({ couponCode: null, couponDiscountCents: 0, totalCents: 4680 });
    expect(orderCount()).toBe(0);
    expect(movements()).toEqual([]);
  });

  it('rejects a reviewed coupon after pausing, even if staff enable it again', async () => {
    await changeCart(db, harbour, pads, 'add');
    await setCoupon(db, harbour, 'SAVE10');
    const review = await quoteCart(db, harbour);
    await setCouponActive(db, staff, 'SAVE10', 1, false);
    expect(await getCart(db, harbour)).toMatchObject({ canCheckout: false, couponDiscountCents: 0 });
    await expect(quoteCart(db, harbour)).rejects.toMatchObject({ code: 'conflict' });
    await expect(checkout(db, harbour, review.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    await setCouponActive(db, staff, 'SAVE10', 2, true);
    await expect(checkout(db, harbour, review.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(movements()).toEqual([]);
    const next = await quoteCart(db, harbour);
    const id = await checkout(db, harbour, next.quoteToken);
    expect(await getOrder(db, staff, id)).toMatchObject({ couponCode: 'SAVE10', totalCents: 4212 });
  });

  it('awards the final coupon use only once even when the garages order different parts', async () => {
    await createCoupon(db, staff, {
      code: 'LAST', kind: 'fixed', amount: 100, minCents: 0, usageLimit: 1, expiresAt: null,
    });
    await changeCart(db, harbour, pads, 'add');
    await changeCart(db, lee, battery, 'add', 2);
    await setCoupon(db, harbour, 'LAST');
    await setCoupon(db, lee, 'LAST');
    const losing = await quoteCart(db, harbour);
    const winning = await quoteCart(db, lee);
    let winner = '';
    const competing = beforeBatch(async () => { winner = await checkout(db, lee, winning.quoteToken); });
    await expect(checkout(competing, harbour, losing.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(await checkout(db, lee, winning.quoteToken)).toBe(winner);
    expect(orderCount()).toBe(1);
    expect(stock()).toBe(22);
    expect(stock(battery)).toBe(4);
    expect(await getCart(db, harbour)).toMatchObject({ itemCount: 1, canCheckout: false, couponDiscountCents: 0 });
    expect(movements()).toMatchObject([{ part_number: battery, source: 'checkout', delta: -2, reference: winner }]);
    await updateOrder(db, lee, winner, 'Submitted', 'Cancelled');
    expect(stock(battery)).toBe(6);
    const fresh = await quoteCart(db, harbour);
    const id = await checkout(db, harbour, fresh.quoteToken);
    expect(await getOrder(db, harbour, id)).toMatchObject({ couponCode: 'LAST', totalCents: 4580 });
    expect((await listCoupons(db, lee)).find(c => c.code === 'LAST')).toMatchObject({ used: 1, redeemed: false });
  });

  it('requires an owned, current address at checkout and keeps the historical delivery snapshot', async () => {
    const { session, address } = await deliveryAddress();
    await changeCart(db, harbour, pads, 'add');
    await changeCart(db, lee, battery, 'add');
    await expect(quoteCart(db, lee, address.id)).rejects.toMatchObject({ code: 'invalid' });
    const review = await quoteCart(db, harbour, address.id);
    expect(review.address).toEqual(address);
    const changed = beforeBatch(() => saveAddress(db, session, { ...address, line1: '3 Example Yard' }, address));
    await expect(checkout(changed, harbour, review.quoteToken)).rejects.toMatchObject({ code: 'conflict' });
    expect(orderCount()).toBe(0);
    expect(movements()).toEqual([]);

    const [updated] = await listAddresses(db, harbour);
    expect(updated).toMatchObject({ id: address.id, version: 2, line1: '3 Example Yard' });
    const fresh = await quoteCart(db, harbour, updated.id);
    const id = await checkout(db, harbour, fresh.quoteToken);
    await changeAddress(db, session, updated, 'delete', '');
    expect(await listAddresses(db, harbour)).toEqual([]);
    expect(await getOrder(db, harbour, id)).toMatchObject({ fulfilment: 'Delivery', address: updated });
    expect((await getOrder(db, staff, id))?.address).toEqual(updated);
    expect(await getOrder(db, lee, id)).toBeNull();
    await expect(updateOrder(db, lee, id, 'Submitted', 'Cancelled')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('separates delivery status filters from collection and blocks cancellation after dispatch', async () => {
    const { address } = await deliveryAddress();
    await changeCart(db, harbour, pads, 'add');
    const review = await quoteCart(db, harbour, address.id);
    const delivery = await checkout(db, harbour, review.quoteToken);
    const collection = await place(lee, filter);
    await expect(updateOrder(db, staff, delivery, 'Submitted', 'Ready')).rejects.toMatchObject({ code: 'conflict' });
    await expect(updateOrder(db, staff, collection, 'Submitted', 'Dispatched')).rejects.toMatchObject({ code: 'conflict' });
    await expect(updateOrder(db, harbour, delivery, 'Submitted', 'Dispatched')).rejects.toMatchObject({ code: 'forbidden' });
    await updateOrder(db, staff, delivery, 'Submitted', 'Dispatched');
    await updateOrder(db, staff, collection, 'Submitted', 'Ready');
    expect((await listOrders(db, staff, { status: 'Ready' })).orders).toMatchObject([{ id: collection }]);
    expect((await listOrders(db, staff, { status: 'Dispatched' })).orders).toMatchObject([
      { id: delivery, status: 'Dispatched', fulfilment: 'Delivery' },
    ]);
    expect((await listOrders(db, lee, { status: 'Dispatched' })).orders).toEqual([]);
    await expect(updateOrder(db, staff, delivery, 'Dispatched', 'Cancelled')).rejects.toMatchObject({ code: 'invalid' });
    await expect(updateOrder(db, staff, delivery, 'Ready', 'Cancelled')).rejects.toMatchObject({ code: 'conflict' });
    await expect(updateOrder(db, harbour, delivery, 'Submitted', 'Cancelled')).rejects.toMatchObject({ code: 'conflict' });
    expect(stock()).toBe(21);
    await updateOrder(db, staff, delivery, 'Dispatched', 'Delivered');
    expect((await listOrders(db, harbour, { status: 'Delivered' })).orders).toMatchObject([{ id: delivery }]);
    expect((await listOrders(db, staff, { status: 'Collected' })).orders).toEqual([]);
    expect(await getOrder(db, harbour, delivery)).toMatchObject({ status: 'Delivered', fulfilment: 'Delivery' });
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
    await expect(undoCatalogue(db, 2, 'staff')).rejects.toThrow('can no longer be undone');
    await expect(applyCatalogue(db, next.previewId, staff)).rejects.toThrow('no longer available');
    const beforeCancellation = await prepareCataloguePreview(db, staff, [{ ...currentPart, stock: 29 }]);
    await updateOrder(db, harbour, placed, 'Submitted', 'Cancelled');
    expect(stock()).toBe(20);
    await expect(applyCatalogue(db, beforeCancellation.previewId, staff)).rejects.toThrow('no longer available');
  });

  it('corrects the catalogue without undoing a reservation or rewriting the order receipt', async () => {
    const before = sqlite.prepare('SELECT * FROM parts WHERE part_number = ?').get(pads);
    const upload = await prepareCataloguePreview(db, staff, [
      { partNumber: pads, description: 'Imported pads', listPriceCents: 5600, stock: 12 },
    ]);
    await applyCatalogue(db, upload.previewId, staff);
    const placed = await place(harbour, pads, 2);
    const receipt = await getOrder(db, harbour, placed);
    const correction = await prepareCorrection(db, staff, 1, 2);
    expect(correction.changes[0].part).toMatchObject({ stock: 10, listPriceCents: 5200 });
    await applyCatalogue(db, correction.previewId, staff, true);
    expect(sqlite.prepare('SELECT * FROM parts WHERE part_number = ?').get(pads)).toEqual({ ...before, stock: 10 });
    expect(await getOrder(db, harbour, placed)).toEqual(receipt);
    await updateOrder(db, harbour, placed, 'Submitted', 'Cancelled');
    expect(stock()).toBe(12);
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
