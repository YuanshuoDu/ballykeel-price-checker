import type { Database } from './database.js';
import { tradePriceCents, type Tier } from './pricing.js';

export const ORDER_STATUSES = ['Submitted', 'Ready', 'Collected', 'Cancelled'] as const;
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
  unitPriceCents: number | null;
  lineTotalCents: number | null;
  available: boolean;
};

export type Cart = {
  items: CartItem[];
  itemCount: number;
  totalCents: number;
  tier: Tier;
  canCheckout: boolean;
};

export type OrderSummary = {
  id: string;
  customerName: string;
  customerEmail: string;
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
  unitPriceCents: number;
  lineTotalCents: number;
};
export type Order = OrderSummary & { items: OrderItem[] };

type CartAction = 'add' | 'set' | 'remove';
type RawLine = Pick<CartItem, 'partNumber' | 'description' | 'quantity' | 'stock'> & {
  listPriceCents: number | null;
};
type CartSnapshot = { tier: Tier; lines: RawLine[] };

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
    SELECT customer.tier, cart.part_number AS partNumber, cart.quantity,
      part.description, part.list_price_cents AS listPriceCents, part.stock
    FROM users AS customer
    LEFT JOIN cart_items AS cart ON cart.user_id = customer.id
    LEFT JOIN parts AS part ON part.part_number = cart.part_number
    WHERE customer.id = ? AND customer.role = 'trade' AND customer.status = 'active'
    ORDER BY cart.part_number
  `).bind(userId).all<{ tier: Tier } & (RawLine | { partNumber: null })>();
  if (!results.length) throw new CommerceError('forbidden', TRADE_SESSION_REQUIRED);
  const lines = results.flatMap(row => {
    if (row.partNumber === null) return [];
    const { tier: _, ...line } = row;
    return [line];
  });
  return { tier: results[0].tier, lines };
}

function priceCart({ tier, lines }: CartSnapshot): Cart {
  const items = lines.map(({ listPriceCents, ...line }): CartItem => {
    const unitPriceCents = listPriceCents === null ? null : tradePriceCents(listPriceCents, tier);
    return {
      ...line,
      unitPriceCents,
      lineTotalCents: unitPriceCents === null ? null : unitPriceCents * line.quantity,
      available: line.stock !== null && line.stock >= line.quantity && unitPriceCents !== null,
    };
  });
  return {
    items, tier,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    totalCents: items.reduce((sum, item) => sum + (item.lineTotalCents ?? 0), 0),
    canCheckout: items.length > 0 && items.every(item => item.available),
  };
}

export async function getCart(db: Database, userId: string): Promise<Cart> {
  return priceCart(await readCartSnapshot(db, userId));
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

export async function changeCart(
  db: Database,
  userId: string,
  partNumber: string,
  action: CartAction,
  quantity?: number,
  expectedQuantity?: number,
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
  const result = await db.prepare(`
    WITH input (user_id, part_number, action, quantity, expected) AS (VALUES (?, ?, ?, ?, ?)),
    desired AS (
      SELECT actor.id AS user_id, input.part_number, part.stock,
        input.quantity + CASE WHEN input.action = 'add' THEN COALESCE(cart.quantity, 0) ELSE 0 END AS quantity
      FROM input
      JOIN users AS actor ON actor.id = input.user_id AND actor.role = 'trade' AND actor.status = 'active'
      JOIN parts AS part ON part.part_number = input.part_number
      LEFT JOIN cart_items AS cart ON cart.user_id = actor.id AND cart.part_number = input.part_number
      WHERE (input.expected IS NULL OR COALESCE(cart.quantity, 0) = input.expected)
        AND (input.action = 'add' OR cart.part_number IS NOT NULL)
        AND (cart.part_number IS NOT NULL OR (
          SELECT count(*) FROM cart_items WHERE user_id = actor.id
        ) < ?)
    )
    INSERT INTO cart_items (user_id, part_number, quantity)
    SELECT user_id, part_number, quantity FROM desired WHERE quantity <= min(?, stock)
    ON CONFLICT(user_id, part_number) DO UPDATE SET quantity = excluded.quantity
  `).bind(userId, code, action, amount, expectedQuantity ?? null, MAX_CART_LINES, MAX_QUANTITY).run();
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
  throw new CommerceError('conflict', 'That quantity is unavailable. Check the latest stock and try again.');
}

// Both review and checkout compare the full quote inside their write
// statement. A concurrent change can never slip between the check and claim.
const QUOTE_MATCHES_CART = `
  (SELECT count(*) FROM cart_items WHERE user_id = quote.user_id) = json_array_length(quote.items_json)
  AND NOT EXISTS (
    SELECT 1 FROM json_each(quote.items_json) AS item
    LEFT JOIN cart_items AS cart ON cart.user_id = quote.user_id AND cart.part_number = item.value ->> '$.partNumber'
    LEFT JOIN parts AS part ON part.part_number = cart.part_number
    WHERE cart.quantity IS NOT (item.value ->> '$.quantity')
      OR part.description IS NOT (item.value ->> '$.description')
      OR part.list_price_cents IS NOT (item.value ->> '$.listPriceCents')
      OR part.stock IS NOT (item.value ->> '$.stock')
      OR part.stock < cart.quantity
  )
`;

export async function quoteCart(
  db: Database,
  userId: string,
): Promise<Cart & { quoteToken: string; expiresAt: number }> {
  const snapshot = await readCartSnapshot(db, userId);
  const cart = priceCart(snapshot);
  if (!cart.canCheckout) {
    throw new CommerceError('conflict', 'Add available parts and check all quantities before reviewing your order.');
  }
  const quoteToken = crypto.randomUUID();
  const items = snapshot.lines.map((line, index) => ({ ...line, unitPriceCents: cart.items[index].unitPriceCents }));
  const inserted = await db.prepare(`
    WITH quote (user_id, token, tier, items_json, total_cents, item_count) AS (
      VALUES (?, ?, ?, ?, ?, ?)
    )
    INSERT INTO cart_quotes (user_id, token, tier, items_json, total_cents, item_count, expires_at)
    SELECT quote.user_id, quote.token, quote.tier, quote.items_json, quote.total_cents,
      quote.item_count, unixepoch() + ?
    FROM quote
    JOIN users AS actor ON actor.id = quote.user_id AND actor.role = 'trade'
      AND actor.status = 'active' AND actor.tier = quote.tier
    WHERE ${QUOTE_MATCHES_CART}
    ON CONFLICT(user_id) DO UPDATE SET token = excluded.token, tier = excluded.tier,
      items_json = excluded.items_json, total_cents = excluded.total_cents,
      item_count = excluded.item_count, expires_at = excluded.expires_at
    RETURNING expires_at AS expiresAt
  `).bind(userId, quoteToken, cart.tier, JSON.stringify(items), cart.totalCents, cart.itemCount, QUOTE_TTL_SECONDS)
    .first<{ expiresAt: number }>();
  if (!inserted) throw new CommerceError('conflict', REVIEW_AGAIN);
  return { ...cart, quoteToken, expiresAt: inserted.expiresAt };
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

export async function checkout(db: Database, userId: string, quoteToken: string): Promise<string> {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(quoteToken)) {
    throw new CommerceError('conflict', REVIEW_AGAIN);
  }
  const orderId = crypto.randomUUID();
  const [claim] = await db.batch([
    db.prepare(`
      INSERT INTO orders (id, customer_id, customer_name, customer_email, tier, status,
        total_cents, item_count, quote_token, created_at, updated_at)
      SELECT ?, actor.id, actor.name, actor.email, quote.tier, 'Submitted', quote.total_cents,
        quote.item_count, quote.token, unixepoch(), unixepoch()
      FROM cart_quotes AS quote
      JOIN users AS actor ON actor.id = quote.user_id AND actor.role = 'trade'
        AND actor.status = 'active' AND actor.tier = quote.tier
      WHERE quote.user_id = ? AND quote.token = ? AND quote.expires_at > unixepoch()
        AND ${QUOTE_MATCHES_CART}
      ON CONFLICT(quote_token) DO NOTHING
    `).bind(orderId, userId, quoteToken),
    db.prepare(`
      INSERT INTO order_items (order_id, part_number, description, quantity, list_price_cents, unit_price_cents)
      SELECT placed.id, item.value ->> '$.partNumber', item.value ->> '$.description',
        item.value ->> '$.quantity', item.value ->> '$.listPriceCents', item.value ->> '$.unitPriceCents'
      FROM orders AS placed
      JOIN cart_quotes AS quote ON quote.token = placed.quote_token, json_each(quote.items_json) AS item
      WHERE placed.id = ?
    `).bind(orderId),
    db.prepare(`
      UPDATE parts SET stock = parts.stock - item.quantity FROM order_items AS item
      WHERE item.order_id = ? AND parts.part_number = item.part_number
    `).bind(orderId),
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

const ORDER_SUMMARY = `
  placed.id, placed.customer_name AS customerName, placed.customer_email AS customerEmail,
  placed.tier, placed.status, placed.total_cents AS totalCents, placed.item_count AS itemCount,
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
      JOIN options ON options.status IS NULL OR placed.status = options.status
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
    SELECT ${ORDER_SUMMARY}, item.part_number AS partNumber, item.description, item.quantity,
      item.unit_price_cents AS unitPriceCents, item.unit_price_cents * item.quantity AS lineTotalCents
    FROM orders AS placed
    JOIN users AS actor ON actor.id = ? AND ${ORDER_VISIBLE}
    JOIN order_items AS item ON item.order_id = placed.id
    WHERE placed.id = ? ORDER BY item.part_number
  `).bind(actorId, orderId).all<OrderSummary & OrderItem>();
  if (!results.length) return null;
  const { partNumber: _, description: _description, quantity: _quantity, unitPriceCents: _price,
    lineTotalCents: _total, ...summary } = results[0];
  const items = results.map(({ partNumber, description, quantity, unitPriceCents, lineTotalCents }) => ({
    partNumber, description, quantity, unitPriceCents, lineTotalCents,
  }));
  return { ...summary, items };
}

export async function updateOrder(
  db: Database,
  actorId: string,
  orderId: string,
  expectedStatus: OrderStatus,
  targetStatus: OrderStatus,
): Promise<void> {
  const buyerCancel = expectedStatus === 'Submitted' && targetStatus === 'Cancelled';
  const staffTransition = (expectedStatus === 'Submitted' && targetStatus === 'Ready') ||
    (expectedStatus === 'Ready' && (targetStatus === 'Cancelled' || targetStatus === 'Collected'));
  if (!buyerCancel && !staffTransition) throw new CommerceError('invalid', 'That order status change is unavailable.');

  const nonce = crypto.randomUUID();
  const claim = db.prepare(`
    UPDATE orders SET status = ?, updated_at = unixepoch(), mutation_nonce = ?
    WHERE id = ? AND status = ? AND EXISTS (
      SELECT 1 FROM users AS actor WHERE actor.id = ? AND actor.status = 'active'
        AND (actor.role = 'staff' OR (actor.role = 'trade' AND actor.id = orders.customer_id AND ? = 1))
    )
  `).bind(targetStatus, nonce, orderId, expectedStatus, actorId, buyerCancel ? 1 : 0);
  const changes = targetStatus === 'Cancelled'
    ? (await db.batch([
        claim,
        db.prepare(`
          INSERT INTO parts (part_number, description, list_price_cents, stock)
          SELECT item.part_number, item.description, item.list_price_cents, item.quantity
          FROM order_items AS item JOIN orders AS placed ON placed.id = item.order_id
          WHERE placed.id = ? AND placed.mutation_nonce = ?
          ON CONFLICT(part_number) DO UPDATE SET stock = parts.stock + excluded.stock
        `).bind(orderId, nonce),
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
