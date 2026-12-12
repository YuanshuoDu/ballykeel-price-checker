import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../src/auth';
import { couponAdmin } from '../src/coupon-admin';
import { createCoupon, evaluateCoupon, listCoupons, setCouponActive, type Coupon } from '../src/coupons';
import { SqliteDatabase } from '../src/hosting/sqlite';

const staffId = 'staff';
const tradeId = 'harbour';
const url = new URL('http://localhost/staff/coupons');
const staff: Session = {
  user: { id: staffId, name: 'Ballykeel Staff', role: 'staff', tier: null },
  csrf: 'staff-csrf-token',
  tokenHash: 'staff-session-token',
};
const trade: Session = {
  user: { id: tradeId, name: 'Harbour Motors', role: 'trade', tier: 'Bronze' },
  csrf: 'trade-csrf-token',
  tokenHash: 'trade-session-token',
};

const demo: Coupon = {
  code: 'SAVE10', kind: 'percent', amount: 10, active: true, minCents: 0,
  expiresAt: null, usageLimit: null, version: 1, used: 0, redeemed: false,
};

describe('coupon evaluation', () => {
  it('rounds a percentage to the nearest cent and never charges a negative total', () => {
    expect(evaluateCoupon(demo, 4_685)).toEqual({ discountCents: 469 });
    expect(evaluateCoupon({ ...demo, amount: 100 }, Number.MAX_SAFE_INTEGER))
      .toEqual({ discountCents: Number.MAX_SAFE_INTEGER });
    expect(evaluateCoupon({ ...demo, kind: 'fixed', amount: 500 }, 320)).toEqual({ discountCents: 320 });
    expect(evaluateCoupon(demo, 0)).toEqual({ discountCents: 0, reason: expect.stringContaining('does not reduce') });
  });

  it('requires the minimum on the trade subtotal and accepts the exact threshold', () => {
    const coupon: Coupon = { ...demo, kind: 'fixed', amount: 500, minCents: 4000 };
    expect(evaluateCoupon(coupon, 3999)).toEqual({
      discountCents: 0, reason: expect.stringContaining('€40.00 ex VAT after trade pricing'),
    });
    expect(evaluateCoupon(coupon, 4000)).toEqual({ discountCents: 500 });
  });

  it('explains why paused, expired, used and exhausted codes do not apply', () => {
    expect(evaluateCoupon({ ...demo, active: false }, 10000).reason).toMatch(/paused/);
    expect(evaluateCoupon({ ...demo, expiresAt: 500 }, 10000, 499)).toEqual({ discountCents: 1000 });
    expect(evaluateCoupon({ ...demo, expiresAt: 500 }, 10000, 500).reason).toMatch(/expired/);
    expect(evaluateCoupon({ ...demo, redeemed: true }, 10000).reason).toMatch(/already used/);
    expect(evaluateCoupon({ ...demo, usageLimit: 2, used: 2 }, 10000).reason).toMatch(/redemption limit/);
  });
});

describe('coupon records and staff administration', () => {
  let sqlite: DatabaseSync;
  let db: SqliteDatabase;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    for (const migration of ['0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce', '0008_coupons']) {
      sqlite.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
    }
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  function recordOrder(id: string, userId: string, status: string, couponCode: string | null) {
    sqlite.prepare(`
      INSERT INTO orders (id, customer_id, customer_name, customer_email, tier, status, total_cents,
        item_count, quote_token, created_at, updated_at, coupon_code)
      SELECT ?, id, name, email, tier, ?, 4500, 1, ?, 123, 123, ? FROM users WHERE id = ?
    `).run(id, status, id, couponCode, userId);
  }

  async function save10(userId = tradeId) {
    return (await listCoupons(db, userId)).find(coupon => coupon.code === 'SAVE10');
  }

  it('loads seeded rules with ex-VAT minimums and no redemption history', async () => {
    expect(await listCoupons(db, tradeId)).toEqual([
      { ...demo, code: 'GARAGE5', kind: 'fixed', amount: 500, minCents: 4000 }, demo,
    ]);
  });

  it('uses the database to prevent more than one live redemption per garage and counts cancellations correctly', async () => {
    recordOrder('harbour-first', tradeId, 'Submitted', 'SAVE10');
    recordOrder('lee-first', 'lee', 'Collected', 'SAVE10');
    recordOrder('oak-first', 'oak', 'Submitted', null);
    expect(await save10()).toMatchObject({ redeemed: true, used: 2 });
    expect(await save10(staffId)).toMatchObject({ redeemed: false, used: 2 });
    expect(() => recordOrder('harbour-second', tradeId, 'Submitted', 'SAVE10')).toThrow(/UNIQUE/);

    sqlite.prepare("UPDATE orders SET status = 'Cancelled' WHERE id = 'harbour-first'").run();
    expect(await save10()).toMatchObject({ redeemed: false, used: 1 });
    expect((await db.prepare("SELECT coupon_code AS code FROM orders WHERE id = 'harbour-first'").first()))
      .toEqual({ code: 'SAVE10' });
    recordOrder('harbour-second', tradeId, 'Ready', 'SAVE10');
    expect(await save10()).toMatchObject({ redeemed: true, used: 2 });
    expect(() => recordOrder('invalid-coupon', 'oak', 'Submitted', 'UNKNOWN')).toThrow(/FOREIGN KEY/);
  });

  it('validates creation and keeps code, activation and version consistent under a stale update', async () => {
    const input = {
      code: ' winter_10 ', kind: 'percent' as const, amount: 10, minCents: 3000, expiresAt: null, usageLimit: 4,
    };
    await expect(createCoupon(db, staffId, { ...input, code: 'bad code' })).rejects.toMatchObject({ status: 422 });
    await expect(createCoupon(db, staffId, { ...input, amount: 101 })).rejects.toMatchObject({ status: 422 });
    await expect(createCoupon(db, staffId, { ...input, usageLimit: 0 })).rejects.toMatchObject({ status: 422 });
    await expect(createCoupon(db, staffId, { ...input, expiresAt: 123 })).rejects.toMatchObject({ status: 422 });
    await createCoupon(db, staffId, input);
    await expect(createCoupon(db, staffId, { ...input, code: 'WINTER_10' })).rejects.toMatchObject({ status: 409 });

    await setCouponActive(db, staffId, 'winter_10', 1, false);
    await expect(setCouponActive(db, staffId, 'WINTER_10', 1, true)).rejects.toMatchObject({ status: 409 });
    await setCouponActive(db, staffId, 'WINTER_10', 2, true);
    expect((await listCoupons(db, tradeId)).find(coupon => coupon.code === 'WINTER_10')).toMatchObject({
      amount: 10, minCents: 3000, usageLimit: 4, active: true, version: 3,
    });
  });

  it('rejects writes from trade and suspended staff accounts', async () => {
    const input = { code: 'NOT-AUTHORISED', kind: 'fixed' as const, amount: 500, minCents: 0, expiresAt: null, usageLimit: null };
    await expect(createCoupon(db, tradeId, input)).rejects.toMatchObject({ status: 403 });
    await expect(setCouponActive(db, tradeId, 'SAVE10', 1, false)).rejects.toMatchObject({ status: 403 });
    await expect(couponAdmin(db, trade, url)).rejects.toMatchObject({ status: 403 });
    sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(staffId);
    await expect(createCoupon(db, staffId, input)).rejects.toMatchObject({ status: 403 });
    await expect(setCouponActive(db, staffId, 'SAVE10', 1, false)).rejects.toMatchObject({ status: 403 });
    expect(await save10()).toMatchObject({ active: true, version: 1 });
  });

  it('shows the rule and exact usage, and handles a coupon creation and pause through the admin form', async () => {
    const form = new FormData();
    const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    for (const [field, value] of Object.entries({
      action: 'create', code: 'demo-25', kind: 'fixed', amount: '2.50',
      minSpend: '12.30', usageLimit: '2', expiresDate: day,
    })) form.append(field, value);

    const creation = await couponAdmin(db, staff, url, form);
    expect(creation.status).toBe(303);
    expect(creation.headers.get('Location')).toBe('/staff/coupons?notice=created');
    const coupons = await listCoupons(db, tradeId);
    expect(coupons.find(coupon => coupon.code === 'DEMO-25')).toMatchObject({
      amount: 250, minCents: 1230, expiresAt: Date.parse(day + 'T00:00:00Z') / 1000 + 86400,
      usageLimit: 2,
    });
    recordOrder('use-1', tradeId, 'Ready', 'DEMO-25');
    const html = await (await couponAdmin(db, staff, new URL(creation.headers.get('Location')!, url))).text();
    expect(html).toContain('Coupon created.');
    expect(html).toContain('DEMO-25');
    expect(html).toContain('1 of 2 used');
    expect(html).toContain('€12.30 minimum ex VAT');
    expect(html).toContain('staff-csrf-token');

    const pause = new FormData();
    pause.set('action', 'pause');
    pause.set('code', 'DEMO-25');
    pause.set('version', '1');
    expect((await couponAdmin(db, staff, url, pause)).status).toBe(303);
    expect((await couponAdmin(db, staff, url, pause)).status).toBe(409);
  });

  it('rejects invalid dates and escapes form values after an error', async () => {
    const form = new FormData();
    for (const [field, value] of Object.entries({
      action: 'create', code: '\"<p>bad code</p>', kind: 'percent', amount: '10', expiresDate: '9999-02-31',
    })) form.append(field, value);
    const response = await couponAdmin(db, staff, url, form);
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain('Enter a valid expiry date');
    expect(html).toContain('&quot;&lt;p&gt;bad code&lt;/p&gt;');
    expect(html).not.toContain('<p>bad code</p>');
  });
});
