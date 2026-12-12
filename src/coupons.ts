import type { Database } from './database.js';
import { euros } from './html.js';

export type Coupon = {
  code: string;
  kind: 'percent' | 'fixed';
  amount: number;
  minCents: number;
  active: boolean;
  expiresAt: number | null;
  usageLimit: number | null;
  version: number;
  used: number;
  redeemed: boolean;
};

type NewCoupon = Pick<Coupon, 'code' | 'kind' | 'amount' | 'minCents' | 'expiresAt' | 'usageLimit'>;
type CouponRow = Omit<Coupon, 'active' | 'redeemed'> & { active: number; redeemed: number };

export class CouponError extends Error {
  constructor(public readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
    this.name = 'CouponError';
  }
}

export const MAX_COUPON_CENTS = 99_999_999;

const CODE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;
const ACTIVE_STAFF = "person.id = ? AND person.role = 'staff' AND person.status = 'active'";

export function normalizeCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

export async function listCoupons(db: Database, userId: string): Promise<Coupon[]> {
  const { results } = await db.prepare(`
    WITH redemptions AS (
      SELECT coupon_code, count(*) AS used, max(customer_id = ?) AS redeemed
      FROM orders
      WHERE coupon_code IS NOT NULL AND status <> 'Cancelled'
      GROUP BY coupon_code
    )
    SELECT coupon.code, coupon.kind, coupon.amount, coupon.min_cents AS minCents, coupon.active,
      coupon.expires_at AS expiresAt, coupon.usage_limit AS usageLimit, coupon.version,
      COALESCE(redemptions.used, 0) AS used, COALESCE(redemptions.redeemed, 0) AS redeemed
    FROM coupons AS coupon LEFT JOIN redemptions ON redemptions.coupon_code = coupon.code
    ORDER BY coupon.code
  `).bind(userId).all<CouponRow>();
  return results.map(({ active, redeemed, ...coupon }) => ({
    ...coupon, active: active === 1, redeemed: redeemed === 1,
  }));
}

export function evaluateCoupon(
  coupon: Coupon,
  subtotalCents: number,
  now = Math.floor(Date.now() / 1000),
): { discountCents: number; reason?: string } {
  if (!coupon.active) return { discountCents: 0, reason: 'This coupon is paused.' };
  if (coupon.expiresAt !== null && coupon.expiresAt <= now) {
    return { discountCents: 0, reason: 'This coupon has expired.' };
  }
  if (coupon.redeemed) return { discountCents: 0, reason: 'Your account has already used this coupon.' };
  if (coupon.usageLimit !== null && coupon.used >= coupon.usageLimit) {
    return { discountCents: 0, reason: 'This coupon has reached its redemption limit.' };
  }
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 0) {
    return { discountCents: 0, reason: 'There is no eligible subtotal for this coupon.' };
  }
  if (subtotalCents < coupon.minCents) {
    return {
      discountCents: 0,
      reason: `Spend at least ${euros(coupon.minCents)} ex VAT after trade pricing and part discounts to use this coupon.`,
    };
  }
  // Split whole euros from remaining cents before multiplying to keep the arithmetic exact.
  const discount = coupon.kind === 'percent'
    ? Math.floor(subtotalCents / 100) * coupon.amount + Math.floor(((subtotalCents % 100) * coupon.amount + 50) / 100)
    : coupon.amount;
  const discountCents = Math.min(subtotalCents, discount);
  return discountCents > 0
    ? { discountCents }
    : { discountCents: 0, reason: 'This coupon does not reduce your current subtotal.' };
}

async function assertActiveStaff(db: Database, staffId: string) {
  const staff = await db.prepare(`SELECT 1 FROM users AS person WHERE ${ACTIVE_STAFF}`).bind(staffId).first();
  if (!staff) throw new CouponError(403, 'Only active staff can manage coupons.');
}

export async function createCoupon(db: Database, staffId: string, input: NewCoupon): Promise<void> {
  const { kind, amount, minCents, expiresAt, usageLimit } = input;
  const code = normalizeCouponCode(input.code);
  const now = Math.floor(Date.now() / 1000);
  if (!CODE.test(code)) {
    throw new CouponError(422, 'Use 1 to 32 letters, numbers, hyphens or underscores. Start with a letter or number.');
  }
  if ((kind !== 'percent' && kind !== 'fixed') || !Number.isSafeInteger(amount) ||
      amount < 1 || amount > (kind === 'percent' ? 100 : MAX_COUPON_CENTS)) {
    throw new CouponError(422, 'Enter a whole percentage from 1 to 100 or a valid positive euro amount.');
  }
  if (!Number.isSafeInteger(minCents) || minCents < 0 || minCents > MAX_COUPON_CENTS) {
    throw new CouponError(422, 'Enter a valid minimum spend from €0 to €999,999.99.');
  }
  if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > 253402300800)) {
    throw new CouponError(422, 'Choose today or a later date for the expiry.');
  }
  if (usageLimit !== null && (!Number.isSafeInteger(usageLimit) || usageLimit < 1)) {
    throw new CouponError(422, 'Enter a positive whole number for the total redemption limit.');
  }

  const result = await db.prepare(`
    INSERT INTO coupons (code, kind, amount, min_cents, expires_at, usage_limit)
    SELECT ?, ?, ?, ?, ?, ? FROM users AS person WHERE ${ACTIVE_STAFF}
    ON CONFLICT(code) DO NOTHING
  `).bind(code, kind, amount, minCents, expiresAt, usageLimit, staffId).run();
  if (result.meta.changes === 1) return;
  await assertActiveStaff(db, staffId);
  throw new CouponError(409, 'That coupon code already exists.');
}

export async function setCouponActive(
  db: Database,
  staffId: string,
  value: string,
  expectedVersion: number,
  active: boolean,
): Promise<void> {
  const code = normalizeCouponCode(value);
  if (!CODE.test(code) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new CouponError(422, 'Refresh the coupons page before updating this code.');
  }
  const flag = active ? 1 : 0;
  const result = await db.prepare(`
    UPDATE coupons SET active = ?, version = version + 1
    WHERE code = ? AND version = ? AND active <> ?
      AND EXISTS (SELECT 1 FROM users AS person WHERE ${ACTIVE_STAFF})
  `).bind(flag, code, expectedVersion, flag, staffId).run();
  if (result.meta.changes === 1) return;
  await assertActiveStaff(db, staffId);
  const coupon = await db.prepare('SELECT 1 FROM coupons WHERE code = ?').bind(code).first();
  if (!coupon) throw new CouponError(404, 'That coupon could not be found.');
  throw new CouponError(409, 'This coupon has changed. Check the latest details and try again.');
}
