import { ORDER_STATUSES, type Cart, type CartItem, type Order, type OrderStatus, type OrderSummary } from './commerce.js';
import { euros, h } from './html.js';
import { icon } from './icons.js';
import { csrfField, feedback, page, type SignedIn } from './views.js';

const dateFormat = new Intl.DateTimeFormat('en-IE', {
  timeZone: 'Europe/Dublin', dateStyle: 'medium', timeStyle: 'short',
});

function date(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `<time datetime="${d.toISOString()}">${h(dateFormat.format(d))}</time>`;
}

function units(count: number) {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

type Line = Pick<CartItem, 'partNumber' | 'description' | 'quantity' | 'unitPriceCents' | 'lineTotalCents'>;

function itemName(item: Line): string {
  return `<div class="line-name">
    <span class="part-code">${h(item.partNumber)}</span>
    <strong>${h(item.description ?? 'No longer listed')}</strong>
    ${item.unitPriceCents !== null ? `<span>${euros(item.unitPriceCents)} each</span>` : ''}
  </div>`;
}

function lines(items: Line[]): string {
  return `<ul class="portal-list">${items.map(item => `<li class="receipt-line">
    ${itemName(item)}
    <span>× ${item.quantity}</span><strong>${euros(item.lineTotalCents!)}</strong>
  </li>`).join('')}</ul>`;
}

function summary(count: number, total: number | null): string {
  return `<div class="order-total"><span>${units(count)} · ex VAT</span>
    <strong>${total === null ? '—' : euros(total)}</strong></div>`;
}

function editableLine(item: CartItem, csrf: string): string {
  const { partNumber, quantity, stock, available, lineTotalCents } = item;
  const issue = !stock ? 'Unavailable. Remove this part to continue.' : 'Insufficient stock. Reduce the quantity or remove this part.';
  return `<li class="cart-row">
    ${itemName(item)}
    <form method="post" action="/cart/update" class="cart-edit">
      ${csrfField(csrf)}
      <input type="hidden" name="partNumber" value="${h(partNumber)}">
      <input type="hidden" name="previous" value="${quantity}">
      <label class="sr-only" for="qty-${h(partNumber)}">Quantity for ${h(partNumber)}</label>
      <input id="qty-${h(partNumber)}" type="number" inputmode="numeric" name="quantity" min="1" max="99"
        step="1" value="${quantity}" required${!stock ? ' disabled' : ''}>
      <button class="button button-secondary" type="submit"${!stock ? ' disabled' : ''}>Update</button>
      <button class="text-action" type="submit" formaction="/cart/remove" formnovalidate>Remove</button>
    </form>
    <strong class="line-total">${lineTotalCents === null ? '—' : euros(lineTotalCents)}</strong>
    ${available ? '' : `<p class="line-problem">${issue}</p>`}
  </li>`;
}

export function cartView(user: SignedIn, cart: Cart, message: { notice?: string; error?: string } = {}) {
  return page('Cart', `
    <div class="page-heading heading-with-detail">
      <div><h1>Your cart</h1><p>${h(user.name)} · ${cart.tier} trade prices, ex VAT</p></div>
      <a class="back-link" href="/trade">Continue shopping →</a>
    </div>
    ${message.error ? feedback(message.error, 'error') : ''}
    ${message.notice ? feedback(message.notice, 'success') : ''}
    ${cart.items.length ? `<div class="basket-layout">
      <section class="panel portal-panel">
        <h2>Parts in your cart</h2>
        <p class="muted">Select Update after changing a quantity.</p>
        <ul class="portal-list">${cart.items.map(item => editableLine(item, user.csrf)).join('')}</ul>
      </section>
      <section class="panel portal-panel order-side">
        <h2>Order summary</h2>
        ${summary(cart.itemCount, cart.canCheckout ? cart.totalCents : null)}
        <p class="muted">Collect at Ballykeel. Stock is reserved when you place the order. No online payment is taken.</p>
        <p class="line-problem" role="status" id="unsaved-cart" hidden>Update your quantities before reviewing the order.</p>
        ${cart.canCheckout ? '' : '<p class="line-problem">Resolve unavailable items before review.</p>'}
        <form action="/cart/review" method="post">
          ${csrfField(user.csrf)}
          <button type="submit" class="button button-primary"${cart.canCheckout ? '' : ' disabled'}>Review order ${icon('arrow')}</button>
        </form>
      </section>
    </div><script src="/cart.js" defer></script>` : `<div class="panel empty-state"><h2>Your cart is empty</h2>
      <p>Add a part from the catalogue to start a collection order.</p>
      <a class="button button-primary" href="/trade">Browse catalogue ${icon('arrow')}</a></div>`}`, user);
}

export function reviewView(user: SignedIn, cart: Cart & { quoteToken: string; expiresAt: number }) {
  return page('Review order', `
    <div class="page-heading"><h1>Review order</h1>
      <p>Check your parts and prices. The order has not been placed yet.</p></div>
    <div class="basket-layout">
      <section class="panel portal-panel">
        <h2>${h(user.name)} · ${cart.tier}</h2>
        ${lines(cart.items)}
        <a class="back-link" href="/cart">← Edit cart</a>
      </section>
      <section class="panel portal-panel order-side">
        <h2>Collect at Ballykeel</h2>
        ${summary(cart.itemCount, cart.totalCents)}
        <p class="muted">This demo order reserves stock. No payment will be taken.</p>
        <p class="help">Review expires ${date(cart.expiresAt)} (Dublin time). Prices and availability are checked again on submission.</p>
        <form method="post" action="/cart/checkout">
          ${csrfField(user.csrf)}
          <input type="hidden" name="quote" value="${h(cart.quoteToken)}">
          <button class="button button-primary" type="submit">Place order ${icon('arrow')}</button>
        </form>
      </section>
    </div>`, user);
}

const descriptions: Record<OrderStatus, string> = {
  Submitted: 'The order is with Ballykeel staff. Stock has been reserved.',
  Ready: 'The parts are ready for collection at Ballykeel.',
  Collected: 'Collection complete.',
  Cancelled: 'The order was cancelled and the items returned to stock.',
};

function badge(status: OrderStatus): string {
  return `<span class="state state-${status.toLowerCase()}">${status}</span>`;
}

export function ordersView(user: SignedIn, data: {
  orders: OrderSummary[]; page: number; pageCount: number; total: number;
}, status?: OrderStatus) {
  const staff = user.current === '/staff/orders';
  const base = staff ? '/staff/orders' : '/orders';
  const title = staff ? 'Collection orders' : 'My orders';
  const link = (n: number) => h(base + '?page=' + n + (status ? '&status=' + status : ''));
  return page(title, `
    <div class="page-heading"><h1>${title}</h1>
      <p>${staff ? 'Prepare submitted orders and confirm collection.' : 'Track orders for your garage. You can cancel before an order is marked ready.'}</p>
    </div>
    <div class="panel portal-panel">
      <nav class="status-tabs" aria-label="Order status">
        ${['', ...ORDER_STATUSES].map(item => `<a href="${base}${item ? '?status=' + item : ''}"
          ${(status ?? '') === item ? 'aria-current="page"' : ''}>${item || 'All orders'}</a>`).join('')}
      </nav>
      ${data.orders.length ? `<ul class="portal-list">
        ${data.orders.map(order => `<li class="order-row">
          <div class="order-reference">
            <strong>${staff ? h(order.customerName) : date(order.createdAt)}</strong>
            <span>${h(order.id)}</span>
            ${staff ? date(order.createdAt) : ''}
          </div>
          ${badge(order.status)}
          <span class="order-cost"><strong>${euros(order.totalCents)}</strong> ${units(order.itemCount)}</span>
          <a class="button button-secondary" href="${base}/${h(order.id)}">View order ${icon('arrow')}</a>
        </li>`).join('')}
      </ul>` : '<div class="empty-state"><h2>No orders here yet</h2></div>'}
      ${data.pageCount > 1 ? `<nav class="pagination" aria-label="Order pages">
        ${data.page > 1 ? `<a href="${link(data.page - 1)}">Previous page</a>` : ''}
        <span>Page ${data.page} of ${data.pageCount}</span>
        ${data.page < data.pageCount ? `<a href="${link(data.page + 1)}">Next page</a>` : ''}
      </nav>` : ''}
    </div>`, user);
}

export function orderView(user: SignedIn, order: Order, error?: string) {
  const staff = user.current === '/staff/orders';
  const { id, status } = order;
  const base = staff ? '/staff/orders' : '/orders';
  const cancel = status === 'Submitted' || (staff && status === 'Ready');
  const next = staff && status === 'Submitted' ? 'Ready' : staff && status === 'Ready' ? 'Collected' : null;
  return page('Order ' + id, `
    <div class="page-heading">
      <a class="back-link" href="${base}">← All orders</a>
      <h1 class="order-title">Order <span>${h(id)}</span></h1>
      <p>Placed ${date(order.createdAt)} · Dublin time</p>
    </div>
    ${error ? feedback(error, 'error') : ''}
    <div class="basket-layout">
      <section class="panel portal-panel">
        <h2>${h(order.customerName)}</h2>
        <p class="muted">${h(order.customerEmail)} · ${order.tier} at checkout</p>
        ${lines(order.items)}
        ${summary(order.itemCount, order.totalCents)}
      </section>
      <section class="panel portal-panel order-side">
        <h2>Collection status</h2>
        ${badge(status)}
        <p>${descriptions[status]}</p>
        <p class="help">Updated ${date(order.updatedAt)} (Dublin time)</p>
        ${cancel || next ? `<form action="${base}/${h(id)}/status" method="post" class="stack">
          ${csrfField(user.csrf)}
          <input type="hidden" name="previousStatus" value="${status}">
          ${next ? `<button type="submit" name="status" value="${next}" class="button button-primary">Mark ${next.toLowerCase()}</button>` : ''}
          ${cancel ? '<button type="submit" name="status" value="Cancelled" class="button button-danger">Cancel order</button>' : ''}
        </form>` : ''}
      </section>
    </div>`, user);
}
