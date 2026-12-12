import { listAddresses, type Address } from './addresses.js';
import { evaluateCoupon, listCoupons, normalizeCouponCode, type Coupon } from './coupons.js';
import type { Database } from './database.js';
import { ACTIVE_DISCOUNT_SQL } from './discounts.js';
import { discount, orderVat, salePriceCents, tradePriceCents, VAT_RATE_PERCENT, type Tier } from './pricing.js';

export const ORDER_STATUSES = ['Submitted', 'Ready', 'Dispatched', 'Collected', 'Delivered', 'Cancelled'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];
type CommerceErrorCode = 'forbidden' | 'not_found' | 'invalid' | 'conflict';

export class CommerceError extends Error {
  readonly code: CommerceErrorCode;

  constructor(code: CommerceErrorCode, message: string) {
    super(message);
    this.name = 'CommerceError';
    this.code = code;
  }
}

export type CartItem = {
  partNumber: string;
  description: string | null;
  quantity: number;
  stock: number | null;
  tradeUnitCents: number | null;
  salePercent: number | null;
  unitPriceCents: number | null;
  lineTotalCents: number | null;
  available: boolean;
};

type RecordedVat = {
  vatRatePercent: number | null;
  vatCents: number | null;
  totalInclVatCents: number | null;
};

export type PriceBreakdown = RecordedVat & {
  listTotalCents: number;
  tradeSubtotalCents: number;
  partsSubtotalCents: number;
  couponCode: string | null;
  couponDiscountCents: number;
  totalCents: number;
  itemCount: number;
  tier: Tier;
};

export type Cart = PriceBreakdown & ReturnType<typeof orderVat> & {
  items: CartItem[];
  canCheckout: boolean;
  coupons: Coupon[];
  couponIssue?: string;
};

export type Review = Cart & {
  quoteToken: string;
  expiresAt: number;
  address: Address | null;
};

export type OrderSummary = RecordedVat & {
  id: string;
  customerName: string;
  customerEmail: string;
  fulfilment: 'Delivery' | 'Collection';
  tier: Tier;
  status: OrderStatus;
  totalCents: number;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
};

type OrderItem = {
  partNumber: string;
  description: string;
  quantity: number;
  tradeUnitCents: number;
  salePercent: number | null;
  unitPriceCents: number;
  lineTotalCents: number;
};
export type Order = OrderSummary & PriceBreakdown & { items: OrderItem[]; address: Address | null };

type CartAction = 'add' | 'set' | 'remove';
type RawLine = Pick<CartItem, 'partNumber' | 'description' | 'quantity' | 'stock'> & {
  listPriceCents: number | null;
  salePercent: number | null;
  saleVersion: number | null;
};
type CartSnapshot = { tier: Tier; lines: RawLine[]; couponCode: string | null };

const MAX_CART_LINES = 100;
const MAX_QUANTITY = 99;
const QUOTE_TTL_SECONDS = 15 * 60;
const DEFAULT_PAGE_SIZE = 20;

const TRADE_SESSION_REQUIRED = 'Sign in with an active trade account to use the cart.';
const REVIEW_AGAIN = 'The order review has changed or expired. Review your cart again before placing the order.';

export function isOrderStatus(value: string): value is OrderStatus {
  return ORDER_STATUSES.some(status => status === value);
}

async function readCartSnapshot(db: Database, userId: string): Promise<CartSnapshot> {
  const { results } = await db.prepare(`
    SELECT customer.tier, selected.code AS couponCode, cart.part_number AS partNumber, cart.quantity,
      part.description, part.list_price_cents AS listPriceCents, part.stock,
      promo.percent AS salePercent, promo.version AS saleVersion
    FROM users AS customer
    LEFT JOIN cart_coupons AS selected ON selected.user_id = customer.id
    LEFT JOIN cart_items AS cart ON cart.user_id = customer.id
    LEFT JOIN parts AS part ON part.part_number = cart.part_number
    LEFT JOIN part_discounts AS promo ON promo.part_number = part.part_number AND ${ACTIVE_DISCOUNT_SQL}
    WHERE customer.id = ? AND customer.role = 'trade' AND customer.status = 'active'
    ORDER BY cart.part_number
  `).bind(userId).all<{ tier: Tier; couponCode: string | null } & (RawLine | { partNumber: null })>();
  if (!results.length) throw new CommerceError('forbidden', TRADE_SESSION_REQUIRED);
  const lines = results.flatMap(row => {
    if (row.partNumber === null) return [];
    const { tier: _, couponCode: _code, ...line } = row;
    return [line];
  });
  return { tier: results[0].tier, couponCode: results[0].couponCode, lines };
}

function priceCart({ tier, lines, couponCode }: CartSnapshot, coupons: Coupon[]): Cart {
  const items = lines.map(({ listPriceCents, saleVersion: _version, salePercent, ...line }): CartItem => {
    const tradeUnitCents = listPriceCents === null ? null : tradePriceCents(listPriceCents, tier);
    const unitPriceCents = tradeUnitCents === null ? null : salePriceCents(tradeUnitCents, salePercent ?? 0);
    return {
      ...line,
      tradeUnitCents,
      salePercent: tradeUnitCents === unitPriceCents ? null : salePercent,
      unitPriceCents,
      lineTotalCents: unitPriceCents === null ? null : unitPriceCents * line.quantity,
      available: line.stock !== null && line.stock >= line.quantity && unitPriceCents !== null,
    };
  });
  const listTotalCents = lines.reduce((sum, line) => sum + (line.listPriceCents ?? 0) * line.quantity, 0);
  const tradeSubtotalCents = items.reduce((sum, item) => sum + (item.tradeUnitCents ?? 0) * item.quantity, 0);
  const partsSubtotalCents = items.reduce((sum, item) => sum + (item.lineTotalCents ?? 0), 0);
  const selected = coupons.find(coupon => coupon.code === couponCode);
  const savings = selected ? evaluateCoupon(selected, partsSubtotalCents) : {
    discountCents: 0, reason: couponCode ? 'This coupon is no longer available.' : undefined,
  };
  const totalCents = partsSubtotalCents - savings.discountCents;
  return {
    items, tier, coupons, couponCode, listTotalCents, tradeSubtotalCents, partsSubtotalCents,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    couponDiscountCents: savings.discountCents,
    couponIssue: savings.reason,
    totalCents, ...orderVat(totalCents),
    canCheckout: items.length > 0 && items.every(item => item.available) && !savings.reason,
  };
}

export async function getCart(db: Database, userId: string): Promise<Cart> {
  const snapshot = await readCartSnapshot(db, userId);
  return priceCart(snapshot, await listCoupons(db, userId));
}

export async function cartQuantities(db: Database, userId: string) {
  const { results } = await db.prepare(`
    SELECT part_number AS partNumber, quantity FROM cart_items
    JOIN users ON users.id = user_id
    WHERE users.id = ? AND users.role = 'trade' AND users.status = 'active'
  `).bind(userId).all<{ partNumber: string; quantity: number }>();
  return {
    itemCount: results.reduce((total, item) => total + item.quantity, 0),
    quantities: new Map(results.map(item => [item.partNumber, item.quantity])),
  };
}

export async function setCoupon(db: Database, userId: string, value: string | null) {
  if (value === null) {
    await db.prepare(`
      DELETE FROM cart_coupons WHERE user_id = ? AND EXISTS (
        SELECT 1 FROM users WHERE id = cart_coupons.user_id AND role = 'trade' AND status = 'active'
      )
    `).bind(userId).run();
    return;
  }
  const cart = await getCart(db, userId);
  if (!cart.items.length || cart.items.some(item => !item.available)) {
    throw new CommerceError('invalid', 'Check the parts and quantities before using a coupon.');
  }
  const code = normalizeCouponCode(value);
  const coupon = cart.coupons.find(c => c.code === code);
  if (!coupon) throw new CommerceError('invalid', 'Check the coupon code and try again.');
  const result = evaluateCoupon(coupon, cart.partsSubtotalCents);
  if (result.reason) throw new CommerceError('invalid', result.reason);

  // The selection is not a reservation. The quote and final order recheck eligibility.
  const saved = await db.prepare(`
    INSERT INTO cart_coupons (user_id, code)
    SELECT actor.id, c.code FROM users actor JOIN coupons c ON c.code = ? AND c.version = ?
    WHERE actor.id = ? AND actor.status = 'active' AND actor.role = 'trade' AND actor.tier = ?
      AND c.active = 1 AND (c.expires_at IS NULL OR c.expires_at > unixepoch())
      AND EXISTS (SELECT 1 FROM cart_items WHERE user_id = actor.id)
    ON CONFLICT(user_id) DO UPDATE SET code = excluded.code
  `).bind(coupon.code, coupon.version, userId, cart.tier).run();
  if (!saved.meta.changes) throw new CommerceError('conflict', 'The cart or coupon changed. Check your cart again.');
}

export async function cartCount(db: Database, userId: string): Promise<number> {
  const row = await db.prepare(`
    SELECT COALESCE(sum(cart.quantity), 0) AS count FROM cart_items AS cart
    JOIN users AS customer ON customer.id = cart.user_id
    WHERE customer.id = ? AND customer.role = 'trade' AND customer.status = 'active'
  `).bind(userId).first<{ count: number }>();
  return row?.count ?? 0;
}

function validQuantity(quantity: number | undefined): quantity is number {
  return quantity !== undefined && Number.isInteger(quantity) && quantity >= 1 && quantity <= MAX_QUANTITY;
}

// Each edit carries [part number, saved quantity, requested quantity].
// The materialized set checks every row before the first write.
export async function updateCartQuantities(db: Database, userId: string, edits: unknown): Promise<void> {
  const invalid = new CommerceError('invalid', 'Check the part numbers and quantities and try again.');
  if (!Array.isArray(edits) || edits.length < 2 || edits.length > MAX_CART_LINES) throw invalid;
  const codes = new Set<string>();
  for (const edit of edits) {
    if (!Array.isArray(edit) || edit.length !== 3) throw invalid;
    const [code, previous, next] = edit;
    if (typeof code !== 'string' || !/^[A-Z0-9][A-Z0-9_.\/-]{0,39}$/.test(code) ||
        codes.has(code) || !validQuantity(previous) || !validQuantity(next)) throw invalid;
    codes.add(code);
  }
  const result = await db.prepare(`
    WITH eligible AS MATERIALIZED (
      SELECT cart.user_id, cart.part_number, edit.value ->> '$[2]' AS requested
      FROM json_each(?) AS edit
      JOIN users AS actor ON actor.id = ? AND actor.role = 'trade' AND actor.status = 'active'
      JOIN cart_items AS cart ON cart.user_id = actor.id AND cart.part_number = edit.value ->> '$[0]'
      JOIN parts AS part ON part.part_number = cart.part_number
      WHERE cart.quantity = edit.value ->> '$[1]' AND part.stock >= (edit.value ->> '$[2]')
    )
    UPDATE cart_items SET quantity = eligible.requested FROM eligible
    WHERE cart_items.user_id = eligible.user_id AND cart_items.part_number = eligible.part_number
      AND (SELECT count(*) FROM eligible) = ?
  `).bind(JSON.stringify(edits), userId, edits.length).run();
  if (result.meta.changes === edits.length) return;
  await getCart(db, userId); // Recheck the account before reporting a conflict.
  throw new CommerceError('conflict', 'Your cart or the available stock changed. No quantities were updated. Check your cart and try again.');
}

export async function changeCart(
  db: Database,
  userId: string,
  partNumber: string,
  action: CartAction,
  quantity?: number,
  expectedQuantity?: number,
  displayed?: { tier: Tier; description: string; priceCents: number },
): Promise<void> {
  const code = partNumber.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_.\/-]{0,39}$/.test(code) ||
      (action !== 'add' && action !== 'set' && action !== 'remove')) {
    throw new CommerceError('invalid', 'Choose a part and a valid cart action.');
  }
  if (expectedQuantity !== undefined && expectedQuantity !== 0 && !validQuantity(expectedQuantity)) {
    throw new CommerceError('invalid', 'The previous quantity was invalid. Refresh your cart.');
  }
  if (action === 'remove') {
    const result = await db.prepare(`
      WITH input (user_id, part_number, expected) AS (VALUES (?, ?, ?))
      DELETE FROM cart_items WHERE EXISTS (
        SELECT 1 FROM input
        JOIN users AS actor ON actor.id = input.user_id AND actor.role = 'trade' AND actor.status = 'active'
        WHERE cart_items.user_id = input.user_id AND cart_items.part_number = input.part_number
          AND (input.expected IS NULL OR cart_items.quantity = input.expected)
      )
    `).bind(userId, code, expectedQuantity ?? null).run();
    if (result.meta.changes === 1) return;
    const current = await getCart(db, userId);
    if (current.items.some(item => item.partNumber === code)) {
      throw new CommerceError('conflict', 'The cart changed. Refresh it before changing this quantity.');
    }
    return;
  }

  const amount = action === 'add' ? quantity ?? 1 : quantity;
  if (!validQuantity(amount)) throw new CommerceError('invalid', 'Enter a whole quantity from 1 to 99.');
  // Check the displayed part inside the write. Prices always come from the database.
  // Match the catalogue's two rounding steps (trade price, then active sale).
  const result = await db.prepare(`
    WITH input (user_id, part_number, action, quantity, expected) AS (VALUES (?, ?, ?, ?, ?)),
    desired AS (
      SELECT actor.id AS user_id, input.part_number, part.stock,
        input.quantity + CASE WHEN input.action = 'add' THEN COALESCE(cart.quantity, 0) ELSE 0 END AS quantity
      FROM input
      JOIN users AS actor ON actor.id = input.user_id AND actor.role = 'trade' AND actor.status = 'active'
      JOIN parts AS part ON part.part_number = input.part_number
      LEFT JOIN part_discounts AS promo ON promo.part_number = part.part_number AND ${ACTIVE_DISCOUNT_SQL}
      LEFT JOIN cart_items AS cart ON cart.user_id = actor.id AND cart.part_number = input.part_number
      WHERE (input.expected IS NULL OR COALESCE(cart.quantity, 0) = input.expected)
        AND (? IS NULL OR (actor.tier = ? AND part.description = ?
          AND CAST((CAST((part.list_price_cents * ? + 50) / 100 AS INTEGER)
            * (100 - COALESCE(promo.percent, 0)) + 50) / 100 AS INTEGER) = ?))
        AND (input.action = 'add' OR cart.part_number IS NOT NULL)
        AND (cart.part_number IS NOT NULL OR (
          SELECT count(*) FROM cart_items WHERE user_id = actor.id
        ) < ?)
    )
    INSERT INTO cart_items (user_id, part_number, quantity)
    SELECT user_id, part_number, quantity FROM desired WHERE quantity <= min(?, stock)
    ON CONFLICT(user_id, part_number) DO UPDATE SET quantity = excluded.quantity
  `).bind(userId, code, action, amount, expectedQuantity ?? null,
    displayed?.tier ?? null, displayed?.tier ?? null, displayed?.description ?? null,
    displayed ? 100 - discount[displayed.tier] : null, displayed?.priceCents ?? null,
    MAX_CART_LINES, MAX_QUANTITY).run();
  if (result.meta.changes === 1) return;

  const cart = await getCart(db, userId);
  const item = cart.items.find(line => line.partNumber === code);
  if ((expectedQuantity !== undefined && (item?.quantity ?? 0) !== expectedQuantity) || (action === 'set' && !item)) {
    throw new CommerceError('conflict', 'The cart changed. Refresh it before changing this quantity.');
  }
  if (!item && cart.items.length >= MAX_CART_LINES) {
    throw new CommerceError('invalid', 'The cart can hold up to 100 different parts.');
  }
  const desiredQuantity = amount + (action === 'add' ? item?.quantity ?? 0 : 0);
  if (desiredQuantity > MAX_QUANTITY) throw new CommerceError('invalid', 'The maximum per part is 99.');
  if (displayed) {
    throw new CommerceError('conflict', 'The part, price or stock changed. Check the latest details before adding it.');
  }
  throw new CommerceError('conflict', 'That quantity is unavailable. Check the latest stock and try again.');
}

// Both review and checkout compare the full quote inside their write
// statement. A concurrent change can never slip between the check and claim.
const QUOTE_MATCHES_CART = `
  quote.vat_rate_percent = ${VAT_RATE_PERCENT}
  AND quote.vat_cents = CAST((quote.total_cents * quote.vat_rate_percent + 50) / 100 AS INTEGER)
  AND quote.coupon_code IS (SELECT code FROM cart_coupons WHERE user_id = quote.user_id)
  AND (quote.coupon_code IS NULL OR EXISTS (
    SELECT 1 FROM coupons c
    WHERE c.code = quote.coupon_code AND c.version = quote.coupon_version AND c.active = 1
      AND c.min_cents <= quote.total_cents + quote.coupon_discount_cents
      AND (c.expires_at IS NULL OR c.expires_at > unixepoch())
      AND NOT EXISTS (
        SELECT 1 FROM orders WHERE coupon_code = c.code AND customer_id = quote.user_id AND status <> 'Cancelled'
      )
      AND (c.usage_limit IS NULL OR c.usage_limit > (
        SELECT count(*) FROM orders WHERE coupon_code = c.code AND status <> 'Cancelled'
      ))
  ))
  AND (quote.address_json IS NULL OR EXISTS (
    SELECT 1 FROM addresses a WHERE a.id = (quote.address_json ->> '$.id')
      AND a.user_id = quote.user_id AND a.version = (quote.address_json ->> '$.version')
  ))
  AND (SELECT count(*) FROM cart_items WHERE user_id = quote.user_id) = json_array_length(quote.items_json)
  AND NOT EXISTS (
    SELECT 1 FROM json_each(quote.items_json) AS item
    LEFT JOIN cart_items AS cart ON cart.user_id = quote.user_id AND cart.part_number = item.value ->> '$.partNumber'
    LEFT JOIN parts AS part ON part.part_number = cart.part_number
    LEFT JOIN part_discounts AS promo ON promo.part_number = part.part_number AND ${ACTIVE_DISCOUNT_SQL}
    WHERE cart.quantity IS NOT (item.value ->> '$.quantity')
      OR promo.version IS NOT (item.value ->> '$.saleVersion')
      OR promo.percent IS NOT (item.value ->> '$.salePercent')
      OR part.description IS NOT (item.value ->> '$.description')
      OR part.list_price_cents IS NOT (item.value ->> '$.listPriceCents')
      OR part.stock IS NOT (item.value ->> '$.stock')
      OR part.stock < cart.quantity
  )
`;

export async function quoteCart(
  db: Database,
  userId: string,
  addressId?: string,
): Promise<Review> {
  const snapshot = await readCartSnapshot(db, userId);
  const cart = priceCart(snapshot, await listCoupons(db, userId));
  if (!cart.canCheckout) {
    throw new CommerceError('conflict', cart.couponIssue ?? 'Add available parts and check all quantities before reviewing your order.');
  }
  const coupon = cart.coupons.find(c => c.code === cart.couponCode);
  const address = addressId === undefined ? null : (await listAddresses(db, userId)).find(a => a.id === addressId);
  if (address === undefined) {
    throw new CommerceError('invalid', 'Choose a saved delivery address for your garage or select collection.');
  }
  const quoteToken = crypto.randomUUID();
  const items = snapshot.lines.map((line, index) => ({
    ...line, tradeUnitCents: cart.items[index].tradeUnitCents, unitPriceCents: cart.items[index].unitPriceCents,
  }));
  const inserted = await db.prepare(`
    WITH quote (user_id, token, tier, items_json, total_cents, item_count,
                coupon_code, coupon_version, coupon_discount_cents, address_json, vat_rate_percent, vat_cents) AS (
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    )
    INSERT INTO cart_quotes (user_id, token, tier, items_json, total_cents, item_count,
                             coupon_code, coupon_version, coupon_discount_cents, address_json, vat_rate_percent, vat_cents, expires_at)
    SELECT quote.*, unixepoch() + ?
    FROM quote
    JOIN users AS actor ON actor.id = quote.user_id AND actor.role = 'trade'
      AND actor.status = 'active' AND actor.tier = quote.tier
    WHERE ${QUOTE_MATCHES_CART}
    ON CONFLICT(user_id) DO UPDATE SET token = excluded.token, tier = excluded.tier,
      items_json = excluded.items_json, total_cents = excluded.total_cents,
      item_count = excluded.item_count, expires_at = excluded.expires_at,
      coupon_code = excluded.coupon_code, coupon_version = excluded.coupon_version,
      coupon_discount_cents = excluded.coupon_discount_cents, address_json = excluded.address_json,
      vat_rate_percent = excluded.vat_rate_percent, vat_cents = excluded.vat_cents
    RETURNING expires_at AS expiresAt
  `).bind(userId, quoteToken, cart.tier, JSON.stringify(items), cart.totalCents, cart.itemCount,
    cart.couponCode, coupon?.version ?? null, cart.couponDiscountCents, address ? JSON.stringify(address) : null,
    cart.vatRatePercent, cart.vatCents, QUOTE_TTL_SECONDS)
    .first<{ expiresAt: number }>();
  if (!inserted) throw new CommerceError('conflict', REVIEW_AGAIN);
  return { ...cart, address, quoteToken, expiresAt: inserted.expiresAt };
}

function invalidateImportUndo(db: Database, orderId: string, nonce?: string) {
  const claim = nonce
    ? 'EXISTS (SELECT 1 FROM orders WHERE id = ? AND mutation_nonce = ?)'
    : 'EXISTS (SELECT 1 FROM orders WHERE id = ?)';
  const args = nonce ? [orderId, nonce] : [orderId];
  return [
    db.prepare(`DELETE FROM catalogue_undo WHERE ${claim}`).bind(...args),
    db.prepare(`
      UPDATE catalogue_state SET revision = revision + 1, undo_available = 0 WHERE id = 1 AND ${claim}
    `).bind(...args),
  ];
}

// A batch is atomic. Only the successful order transition may label a stock change.
function stockContext(db: Database, actorId: string, orderId: string, nonce?: string) {
  return db.prepare(`
    INSERT INTO inventory_context (id, source, actor_id, actor_name, reference)
    SELECT 1, ?, actor.id, CASE WHEN actor.role = 'staff' THEN actor.name END, placed.id
    FROM orders AS placed JOIN users AS actor ON actor.id = ?
    WHERE placed.id = ? AND placed.mutation_nonce IS ?
  `).bind(nonce ? 'cancellation' : 'checkout', actorId, orderId, nonce ?? null);
}

function clearStockContext(db: Database, orderId: string) {
  return db.prepare('DELETE FROM inventory_context WHERE id = 1 AND reference = ?').bind(orderId);
}

export async function checkout(db: Database, userId: string, quoteToken: string): Promise<string> {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(quoteToken)) {
    throw new CommerceError('conflict', REVIEW_AGAIN);
  }
  const orderId = crypto.randomUUID();
  const [claim] = await db.batch([
    db.prepare(`
      INSERT INTO orders (id, customer_id, customer_name, customer_email, tier, status,
        total_cents, item_count, quote_token, created_at, updated_at, coupon_code, coupon_discount_cents, address_json,
        vat_rate_percent, vat_cents)
      SELECT ?, actor.id, actor.name, actor.email, quote.tier, 'Submitted', quote.total_cents,
        quote.item_count, quote.token, unixepoch(), unixepoch(), quote.coupon_code, quote.coupon_discount_cents, quote.address_json,
        quote.vat_rate_percent, quote.vat_cents
      FROM cart_quotes AS quote
      JOIN users AS actor ON actor.id = quote.user_id AND actor.role = 'trade'
        AND actor.status = 'active' AND actor.tier = quote.tier
      WHERE quote.user_id = ? AND quote.token = ? AND quote.expires_at > unixepoch()
        AND ${QUOTE_MATCHES_CART}
      ON CONFLICT(quote_token) DO NOTHING
    `).bind(orderId, userId, quoteToken),
    db.prepare(`
      INSERT INTO order_items (order_id, part_number, description, quantity, list_price_cents, unit_price_cents,
        trade_unit_cents, sale_percent)
      SELECT placed.id, item.value ->> '$.partNumber', item.value ->> '$.description',
        item.value ->> '$.quantity', item.value ->> '$.listPriceCents', item.value ->> '$.unitPriceCents',
        item.value ->> '$.tradeUnitCents',
        CASE WHEN item.value ->> '$.tradeUnitCents' > item.value ->> '$.unitPriceCents' THEN item.value ->> '$.salePercent' END
      FROM orders AS placed
      JOIN cart_quotes AS quote ON quote.token = placed.quote_token, json_each(quote.items_json) AS item
      WHERE placed.id = ?
    `).bind(orderId),
    stockContext(db, userId, orderId),
    db.prepare(`
      UPDATE parts SET stock = parts.stock - item.quantity FROM order_items AS item
      WHERE item.order_id = ? AND parts.part_number = item.part_number
    `).bind(orderId),
    clearStockContext(db, orderId),
    db.prepare('DELETE FROM cart_items WHERE user_id = (SELECT customer_id FROM orders WHERE id = ?)').bind(orderId),
    db.prepare('DELETE FROM cart_quotes WHERE token = (SELECT quote_token FROM orders WHERE id = ?)').bind(orderId),
    ...invalidateImportUndo(db, orderId),
  ]);
  if (claim.meta.changes === 1) return orderId;

  // A retry can recover a successful checkout whose response was lost.
  const existing = await db.prepare(`
    SELECT placed.id FROM orders AS placed JOIN users AS actor ON actor.id = placed.customer_id
    WHERE placed.quote_token = ? AND actor.id = ? AND actor.role = 'trade' AND actor.status = 'active'
  `).bind(quoteToken, userId).first<{ id: string }>();
  if (existing) return existing.id;
  throw new CommerceError('conflict', REVIEW_AGAIN);
}

// The original schema stores one processing stage for both fulfilment methods.
// Project it consistently into separate delivery and collection states.
const ORDER_STATUS = `CASE
  WHEN placed.address_json IS NOT NULL AND placed.status = 'Ready' THEN 'Dispatched'
  WHEN placed.address_json IS NOT NULL AND placed.status = 'Collected' THEN 'Delivered'
  ELSE placed.status END`;

const ORDER_SUMMARY = `
  placed.id, placed.customer_name AS customerName, placed.customer_email AS customerEmail,
  placed.tier, ${ORDER_STATUS} AS status, placed.total_cents AS totalCents,
  placed.vat_rate_percent AS vatRatePercent, placed.vat_cents AS vatCents,
  placed.total_cents + placed.vat_cents AS totalInclVatCents,
  CASE WHEN placed.address_json IS NULL THEN 'Collection' ELSE 'Delivery' END AS fulfilment, placed.item_count AS itemCount,
  placed.created_at AS createdAt, placed.updated_at AS updatedAt
`;
const ORDER_VISIBLE = `
  actor.status = 'active' AND (
    actor.role = 'staff' OR (actor.role = 'trade' AND actor.id = placed.customer_id)
  )
`;

export async function listOrders(
  db: Database,
  actorId: string,
  options: { status?: OrderStatus; page?: number; pageSize?: number } = {},
): Promise<{ orders: OrderSummary[]; page: number; pageCount: number; total: number }> {
  if (options.status !== undefined && !isOrderStatus(options.status)) {
    throw new CommerceError('invalid', 'Choose a valid order status.');
  }
  const size = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const pageNumber = options.page ?? 1;
  const pageSize = Number.isSafeInteger(size) ? Math.min(50, Math.max(1, size)) : DEFAULT_PAGE_SIZE;
  const requestedPage = Number.isSafeInteger(pageNumber) ? Math.max(1, pageNumber) : 1;
  const { results } = await db.prepare(`
    WITH options AS (
      SELECT ? AS actor_id, ? AS status, CAST(? AS INTEGER) AS page, CAST(? AS INTEGER) AS page_size
    ),
    matched AS (
      SELECT ${ORDER_SUMMARY} FROM orders AS placed
      JOIN options ON options.status IS NULL OR (${ORDER_STATUS}) = options.status
      JOIN users AS actor ON actor.id = options.actor_id AND ${ORDER_VISIBLE}
    ),
    counts AS (
      SELECT count(*) AS total FROM matched
    ),
    count_and_pages AS (
      SELECT total, max(1, (total + page_size - 1) / page_size) AS pageCount FROM counts, options
    ),
    pagination AS (
      SELECT total, pageCount, min(options.page, pageCount) AS page
      FROM count_and_pages, options
    ),
    selected AS (
      SELECT * FROM matched ORDER BY createdAt DESC, id DESC
      LIMIT (SELECT page_size FROM options)
      OFFSET (SELECT (pagination.page - 1) * options.page_size FROM pagination, options)
    )
    SELECT pagination.*, selected.* FROM pagination LEFT JOIN selected ON true
    ORDER BY selected.createdAt DESC, selected.id DESC
  `).bind(actorId, options.status ?? null, requestedPage, pageSize)
    .all<{ total: number; pageCount: number; page: number } & (OrderSummary | { id: null })>();
  const { total = 0, pageCount = 1, page = 1 } = results[0] ?? {};
  const orders = results.flatMap(row => {
    if (row.id === null) return [];
    const { total: _, pageCount: _pages, page: _page, ...order } = row;
    return [order];
  });
  return { orders, page, pageCount, total };
}

export async function getOrder(db: Database, actorId: string, orderId: string): Promise<Order | null> {
  const { results } = await db.prepare(`
    SELECT ${ORDER_SUMMARY}, placed.coupon_code AS couponCode, placed.coupon_discount_cents AS couponDiscountCents,
      placed.address_json AS addressJson, item.list_price_cents AS listPriceCents, item.part_number AS partNumber, item.description, item.quantity,
      COALESCE(item.trade_unit_cents, item.unit_price_cents) AS tradeUnitCents, item.sale_percent AS salePercent,
      item.unit_price_cents AS unitPriceCents, item.unit_price_cents * item.quantity AS lineTotalCents
    FROM orders AS placed
    JOIN users AS actor ON actor.id = ? AND ${ORDER_VISIBLE}
    JOIN order_items AS item ON item.order_id = placed.id
    WHERE placed.id = ? ORDER BY item.part_number
  `).bind(actorId, orderId).all<OrderSummary & OrderItem & {
    addressJson: string | null; listPriceCents: number; couponCode: string | null; couponDiscountCents: number;
  }>();
  if (!results.length) return null;
  const { partNumber: _, description: _description, quantity: _quantity, unitPriceCents: _price,
    tradeUnitCents: _trade, salePercent: _sale, lineTotalCents: _total, addressJson, listPriceCents: _list, ...summary } = results[0];
  const address: Address | null = addressJson ? JSON.parse(addressJson) : null;
  const listTotalCents = results.reduce((sum, item) => sum + item.listPriceCents * item.quantity, 0);
  const tradeSubtotalCents = results.reduce((sum, item) => sum + item.tradeUnitCents * item.quantity, 0);
  const items = results.map(({ partNumber, description, quantity, tradeUnitCents, salePercent, unitPriceCents, lineTotalCents }) => ({
    partNumber, description, quantity, tradeUnitCents, salePercent, unitPriceCents, lineTotalCents,
  }));
  return { ...summary, items, address, listTotalCents, tradeSubtotalCents,
    partsSubtotalCents: summary.totalCents + summary.couponDiscountCents };
}

export async function updateOrder(
  db: Database,
  actorId: string,
  orderId: string,
  expectedStatus: OrderStatus,
  targetStatus: OrderStatus,
): Promise<void> {
  const buyerCancel = expectedStatus === 'Submitted' && targetStatus === 'Cancelled';
  const dispatch = targetStatus === 'Dispatched' || targetStatus === 'Delivered';
  const staffTransition = (expectedStatus === 'Submitted' && (targetStatus === 'Ready' || targetStatus === 'Dispatched')) ||
    (expectedStatus === 'Ready' && (targetStatus === 'Cancelled' || targetStatus === 'Collected')) ||
    (expectedStatus === 'Dispatched' && targetStatus === 'Delivered');
  if (!buyerCancel && !staffTransition) throw new CommerceError('invalid', 'That order status change is unavailable.');

  const next = targetStatus === 'Dispatched' ? 'Ready' : targetStatus === 'Delivered' ? 'Collected' : targetStatus;
  const previous = expectedStatus === 'Dispatched' ? 'Ready' : expectedStatus;
  const nonce = crypto.randomUUID();
  const claim = db.prepare(`
    UPDATE orders SET status = ?, updated_at = unixepoch(), mutation_nonce = ?
    WHERE id = ? AND status = ? AND (? = 1 OR (address_json IS NOT NULL) = ?) AND EXISTS (
      SELECT 1 FROM users AS actor WHERE actor.id = ? AND actor.status = 'active'
        AND (actor.role = 'staff' OR (actor.role = 'trade' AND actor.id = orders.customer_id AND ? = 1))
    )
  `).bind(next, nonce, orderId, previous, buyerCancel ? 1 : 0, dispatch ? 1 : 0, actorId, buyerCancel ? 1 : 0);
  const changes = targetStatus === 'Cancelled'
    ? (await db.batch([
        claim,
        stockContext(db, actorId, orderId, nonce),
        db.prepare(`
          INSERT INTO parts (part_number, description, list_price_cents, stock)
          SELECT item.part_number, item.description, item.list_price_cents, item.quantity
          FROM order_items AS item JOIN orders AS placed ON placed.id = item.order_id
          WHERE placed.id = ? AND placed.mutation_nonce = ?
          ON CONFLICT(part_number) DO UPDATE SET stock = parts.stock + excluded.stock
        `).bind(orderId, nonce),
        clearStockContext(db, orderId),
        ...invalidateImportUndo(db, orderId, nonce),
      ]))[0].meta.changes
    : (await claim.run()).meta.changes;
  if (changes === 1) return;

  const visible = await db.prepare(`
    SELECT actor.role FROM orders AS placed
    JOIN users AS actor ON actor.id = ? AND ${ORDER_VISIBLE} WHERE placed.id = ?
  `).bind(actorId, orderId).first<{ role: 'staff' | 'trade' }>();
  if (!visible) throw new CommerceError('not_found', 'That order could not be found.');
  if (visible.role !== 'staff' && !buyerCancel) {
    throw new CommerceError('forbidden', 'Only staff can make that order status change.');
  }
  throw new CommerceError('conflict', 'The order status has changed. Check the latest order before trying again.');
}
