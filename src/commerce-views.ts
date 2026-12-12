import { addressLimit, type Address } from './addresses.js';
import { addressText } from './address-views.js';
import { evaluateCoupon } from './coupons.js';
import { discount } from './pricing.js';
import { ORDER_STATUSES, type PriceBreakdown, type Review, type Cart, type CartItem, type Order, type OrderStatus, type OrderSummary } from './commerce.js';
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

type Line = Pick<CartItem, 'partNumber' | 'description' | 'quantity' | 'tradeUnitCents' | 'salePercent'
  | 'unitPriceCents' | 'lineTotalCents'>;

function itemName(item: Line): string {
  return `<div class="line-name">
    <span class="part-code">${h(item.partNumber)}</span>
    <strong>${h(item.description ?? 'No longer listed')}</strong>
    ${'stock' in item && typeof item.stock === 'number' ? `<span class="available-units">${item.stock} in stock</span>` : ''}
    ${item.salePercent && item.tradeUnitCents !== null
      ? `<span class="line-sale"><s>${euros(item.tradeUnitCents)}</s> · ${item.salePercent}% off</span>` : ''}
    ${item.unitPriceCents !== null ? `<span>${euros(item.unitPriceCents)} each</span>` : ''}
  </div>`;
}

function lines(items: Line[]): string {
  return `<ul class="portal-list">${items.map(item => `<li class="receipt-line">
    ${itemName(item)}
    <span>× ${item.quantity}</span><strong>${euros(item.lineTotalCents!)}</strong>
  </li>`).join('')}</ul>`;
}

function summary(data: PriceBreakdown, valid = true, editable = false): string {
  const { itemCount, tier, listTotalCents, tradeSubtotalCents, partsSubtotalCents, couponCode, couponDiscountCents, totalCents } = data;
  const preview = editable && valid;
  const savings = valid
    ? `<div class="total-saving">${icon('coupon')} Total saved <strong>${euros(listTotalCents - totalCents)}</strong></div>`
    : '';
  return `<div class="price-breakdown">
    ${preview ? `<p class="cart-saved">Saved cart · ${units(itemCount)}</p>` : ''}
    <dl>
      <div><dt>List subtotal</dt><dd>${euros(listTotalCents)}</dd></div>
      <div class="saving"><dt>${tier} discount (${discount[tier]}%)</dt><dd>−${euros(listTotalCents - tradeSubtotalCents)}</dd></div>
      <div><dt>Trade subtotal</dt><dd>${euros(tradeSubtotalCents)}</dd></div>
      ${tradeSubtotalCents > partsSubtotalCents ? `
        <div class="saving"><dt>Part discounts</dt><dd>−${euros(tradeSubtotalCents - partsSubtotalCents)}</dd></div>
        <div><dt>After discounts</dt><dd>${euros(partsSubtotalCents)}</dd></div>` : ''}
      ${couponCode && couponDiscountCents ? `<div class="saving"><dt>Coupon ${h(couponCode)}</dt><dd>−${euros(couponDiscountCents)}</dd></div>` : ''}
    </dl>
    ${preview ? savings + '<p id="cart-preview" role="status">Saved totals</p>' : ''}
    <div class="order-total" aria-live="polite" aria-atomic="true">
      ${data.vatCents !== null && data.vatRatePercent !== null && data.totalInclVatCents !== null
        ? `<div><span>Subtotal ex VAT</span><b data-net>${valid ? euros(totalCents) : '—'}</b></div>
          <div><span>VAT (${data.vatRatePercent}%)</span><b data-vat="${data.vatRatePercent}">${valid ? euros(data.vatCents) : '—'}</b></div>
          <div class="order-payable"><span>Total incl. VAT<small data-units>${units(itemCount)}</small></span>
            <strong data-gross>${valid ? euros(data.totalInclVatCents) : '—'}</strong></div>`
        : `<div class="order-payable"><span>Total ex VAT<small>${units(itemCount)}</small></span>
            <strong>${euros(totalCents)}</strong></div><small>VAT was not recorded for this order.</small>`}
    </div>
    ${preview ? '' : savings}
  </div>`;
}

function offers(cart: Cart, csrf: string): string {
  const now = Math.floor(Date.now() / 1000);
  const ready = !!cart.items.length && cart.items.every(item => item.available);
  const choices = cart.coupons
    .filter(c => c.active && !c.redeemed && (c.expiresAt === null || c.expiresAt > now)
      && (c.usageLimit === null || c.used < c.usageLimit))
    .map(c => ({ ...c, ...evaluateCoupon(c, cart.partsSubtotalCents, now) }))
    .sort((a, b) => b.discountCents - a.discountCents);
  if (!choices.length && !cart.items.length) return '';
  return `<section class="panel portal-panel offers">
    <h2>${icon('coupon')} Coupons</h2>
    <p class="muted">Use one coupon after your ${cart.tier} and part discounts. Each code can be used once per garage.</p>
    ${cart.couponCode && cart.couponIssue ? `<form class="chosen-coupon" action="/cart/coupon/remove" method="post">
      ${csrfField(csrf)}
      <strong>${h(cart.couponCode)} · Unavailable</strong>
      <button class="text-action" type="submit">Remove coupon</button>
      <p class="line-problem">${h(cart.couponIssue)} Remove or replace this coupon to continue.</p>
    </form>` : ''}
    ${choices.length ? `<ul class="offer-list">${choices.map((c, i) => {
      const value = c.kind === 'percent' ? c.amount + '%' : euros(c.amount);
      const min = c.minCents ? 'Min. ' + euros(c.minCents) : 'No minimum';
      const expiry = c.expiresAt ? ' · Until ' + new Date((c.expiresAt - 1) * 1000).toLocaleDateString('en-IE', {
        timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
      }) + ' UTC' : '';
      const applied = cart.couponCode === c.code && !cart.couponIssue;
      const hint = c.minCents > cart.partsSubtotalCents
        ? `Spend ${euros(c.minCents - cart.partsSubtotalCents)} more`
        : c.discountCents ? `Save ${euros(c.discountCents)}` : c.reason;
      return `<li class="coupon-option${applied ? ' is-selected' : ''}">
        <div><strong>${h(c.code)}</strong>${ready && !i && c.discountCents && choices.length > 1 ? '<span class="best-offer">Best saving</span>' : ''}
          <p>${value} off · ${min}${expiry}</p></div>
        ${applied ? `<form method="post" action="/cart/coupon/remove">
          ${csrfField(csrf)}<strong>Applied</strong>
          <button type="submit" class="text-action">Remove coupon</button>
        </form>` : ready ? `<form method="post" action="/cart/coupon">
          ${csrfField(csrf)}<input type="hidden" name="coupon" value="${h(c.code)}">
          <span>${h(hint ?? '')}</span>
          <button type="submit" class="button button-secondary"${c.reason ? ' disabled' : ''}>Use coupon</button>
        </form>` : ''}
      </li>`;
    }).join('')}</ul>` : ''}
    ${cart.items.length ? `<form class="coupon-entry" action="/cart/coupon" method="post">
      ${csrfField(csrf)}
      <div class="field"><label for="coupon">Coupon code</label>
        <input id="coupon" type="text" name="coupon" autocomplete="off" maxlength="32" placeholder="Enter code" required></div>
      <button type="submit" class="button button-secondary"${ready ? '' : ' disabled'}>Apply coupon</button>
    </form>` : ''}
  </section>`;
}

type CartOptions = { addresses: Address[]; addressId?: string; notice?: string; error?: string };

function fulfilment({ addresses, addressId }: CartOptions) {
  const delivery = addressId !== undefined;
  const missing = delivery && !addresses.some(address => address.id === addressId);
  return `<fieldset class="fulfilment">
    <legend>Receive your parts</legend>
    <div class="receive-options">
      <label><input type="radio" name="fulfilment" value="collection"${delivery ? '' : ' checked'}>Collection</label>
      <label><input type="radio" name="fulfilment" value="delivery"${delivery ? ' checked' : ''}>Delivery</label>
    </div>
    <p class="help collect-info">Collect at Ballykeel.</p>
    <div class="delivery-info">
      ${addresses.length ? `<label for="delivery-address">Delivery address</label>
        <select id="delivery-address" name="addressId">
          ${missing ? '<option value="" selected>Choose a delivery address</option>' : ''}
          ${addresses.map(a => `<option value="${h(a.id)}"${a.id === addressId ? ' selected' : ''}>${a.isDefault ? 'Default · ' : ''}${h(addressText(a))}</option>`).join('')}
        </select>
        <p id="address-preview" aria-live="polite">${missing ? 'The previous address is unavailable. Select another address.' : ''}</p>` : '<p class="help">Add an address to choose delivery.</p>'}
      <p class="help">Demo delivery is free. Use fictional details only.</p>
    </div>
    <div class="address-links">
      ${addresses.length < addressLimit ? '<a href="/account/addresses/new?return=cart">Add address</a>' : ''}
      ${addresses.length ? '<a href="/account/addresses?return=cart">Address book</a>' : ''}
    </div>
  </fieldset>`;
}

function destination(address: Address | null) {
  return `<div class="destination">${icon('pin')}<div><strong>${address ? 'Delivery' : 'Collect at Ballykeel'}</strong>
    ${address ? `<p>${h(addressText(address))}</p><small>No delivery fee</small>` : ''}</div></div>`;
}

function editableLine(item: CartItem, csrf: string): string {
  const { partNumber, quantity, stock, available, lineTotalCents } = item;
  const issue = !stock ? 'Unavailable. Remove this part to continue.' : 'Insufficient stock. Reduce the quantity or remove this part.';
  return `<li class="cart-row">
    ${itemName(item)}
    <form method="post" action="/cart/update" enctype="multipart/form-data" class="cart-edit" data-unit="${item.unitPriceCents ?? ''}">
      ${csrfField(csrf)}
      <input type="hidden" name="partNumber" value="${h(partNumber)}">
      <input type="hidden" name="previous" value="${quantity}">
      <label class="sr-only" for="qty-${h(partNumber)}">Quantity for ${h(partNumber)}</label>
      <input id="qty-${h(partNumber)}" type="number" inputmode="numeric" name="quantity" min="1" max="${Math.min(stock || 99, 99)}"
        step="1" value="${quantity}" required${!stock ? ' disabled' : ''}>
      <button class="button button-secondary" type="submit"${!stock ? ' disabled' : ''}>Update</button>
      <button class="text-action" type="submit" formaction="/cart/remove" formnovalidate>Remove</button>
    </form>
    <strong class="line-total">${lineTotalCents === null ? '—' : euros(lineTotalCents)}</strong>
    ${available ? '' : `<p class="line-problem">${issue}</p>`}
  </li>`;
}

export function cartView(user: SignedIn, cart: Cart, options: CartOptions) {
  const coupon = cart.coupons.find(c => c.code === cart.couponCode);
  return page('Cart', `
    <div class="page-heading heading-with-detail">
      <div><h1>Your cart</h1><p>${h(user.name)} · ${cart.tier} trade prices, ex VAT</p></div>
      <a class="back-link" href="/trade">Continue shopping →</a>
    </div>
    ${options.error ? feedback(options.error, 'error') : ''}
    ${options.notice ? feedback(options.notice, 'success') : ''}
    ${cart.items.length ? `<div class="basket-layout cart-layout">
      <div class="cart-main">
        <section class="panel portal-panel">
          <h2>Parts in your cart</h2>
          <p class="muted cart-edits" role="status">Select Update after changing a quantity. Stock is reserved when you place the order.</p>
          <ul class="portal-list">${cart.items.map(item => editableLine(item, user.csrf)).join('')}</ul>
        </section>
        ${offers(cart, user.csrf)}
      </div>
      <section class="panel portal-panel order-side">
        <h2>Order summary</h2>
        ${summary(cart, cart.canCheckout, true)}
        <form action="/cart/review" method="post"${coupon ? ` data-coupon="${coupon.kind}" data-amount="${coupon.amount}" data-min="${coupon.minCents}"` : ''}>
          ${csrfField(user.csrf)}
          ${fulfilment(options)}
          ${cart.canCheckout ? '' : `<p class="line-problem">${cart.couponIssue ? 'Check your coupon before review.' : 'Resolve unavailable items before review.'}</p>`}
          <button type="submit" class="button button-primary"${cart.canCheckout ? '' : ' disabled'}>Review order ${icon('arrow')}</button>
          <p class="line-problem" role="status" id="unsaved-cart" hidden>Update your quantities before reviewing the order.</p>
        </form>
        <p class="help">Demo only. No payment or shipment.</p>
      </section>
    </div><script src="/cart.js" defer></script>` : `<div class="cart-main"><div class="panel empty-state"><h2>Your cart is empty</h2>
      <p>Your ${cart.tier} discount of ${discount[cart.tier]}% applies automatically to every part.</p>
      <a class="button button-primary" href="/trade">Browse catalogue ${icon('arrow')}</a></div>
      ${offers(cart, user.csrf)}</div>`}`, user);
}

export function reviewView(user: SignedIn, cart: Review) {
  const edit = cart.address ? '/cart?delivery=' + encodeURIComponent(cart.address.id) : '/cart';
  return page('Review order', `
    <div class="page-heading"><h1>Review order</h1>
      <p>Check your parts, prices and fulfilment details before placing your order.</p></div>
    <div class="basket-layout">
      <section class="panel portal-panel">
        <h2>${h(user.name)} · ${cart.tier}</h2>
        ${lines(cart.items)}
        ${destination(cart.address)}
        <a class="back-link" href="${h(edit)}">← Edit cart</a>
      </section>
      <section class="panel portal-panel order-side">
        <h2>Order summary</h2>
        ${summary(cart)}
        <p class="muted">This demo order reserves stock. No payment or shipment will be made.</p>
        <p class="help">Review expires ${date(cart.expiresAt)} (Dublin time). Prices and availability are checked again on submission.</p>
        <form method="post" action="/cart/checkout">
          ${csrfField(user.csrf)}
          <input type="hidden" name="quote" value="${h(cart.quoteToken)}">
          ${cart.address ? `<input type="hidden" name="fulfilment" value="delivery">
            <input type="hidden" name="addressId" value="${h(cart.address.id)}">` : ''}
          <button class="button button-primary" type="submit">Place order ${icon('arrow')}</button>
        </form>
      </section>
    </div>`, user);
}

const descriptions: Record<OrderStatus, string> = {
  Submitted: 'The order is with Ballykeel staff. Stock has been reserved.',
  Ready: 'The parts are ready for collection at Ballykeel.',
  Dispatched: 'Your order has been dispatched for delivery.',
  Delivered: 'Delivery complete.',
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
  const title = staff ? 'Customer orders' : 'My orders';
  const link = (n: number) => h(base + '?page=' + n + (status ? '&status=' + status : ''));
  return page(title, `
    <div class="page-heading"><h1>${title}</h1>
      <p>${staff ? 'Manage collections and deliveries.' : 'Track orders for your garage. You can cancel while an order is still submitted.'}</p>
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
            <span>${order.fulfilment} · ${h(order.id)}</span>
            ${staff ? date(order.createdAt) : ''}
          </div>
          ${badge(order.status)}
          <span class="order-cost"><strong>${euros(order.totalInclVatCents ?? order.totalCents)}</strong>
            ${order.totalInclVatCents === null ? 'ex VAT' : 'incl. VAT'} · ${units(order.itemCount)}</span>
          <div class="order-actions">
            <a class="button button-secondary" href="${base}/${h(order.id)}">View order ${icon('arrow')}</a>
            ${staff ? printLink(order.id) : ''}
          </div>
        </li>`).join('')}
      </ul>` : '<div class="empty-state"><h2>No orders here yet</h2></div>'}
      ${data.pageCount > 1 ? `<nav class="pagination" aria-label="Order pages">
        ${data.page > 1 ? `<a href="${link(data.page - 1)}">Previous page</a>` : ''}
        <span>Page ${data.page} of ${data.pageCount}</span>
        ${data.page < data.pageCount ? `<a href="${link(data.page + 1)}">Next page</a>` : ''}
      </nav>` : ''}
    </div>`, user);
}

function printLink(id: string) {
  return `<a class="order-print" href="/staff/orders/${h(id)}?print=1">${icon('print')} Print order</a>`;
}

export function orderView(user: SignedIn, order: Order, error?: string) {
  const staff = user.current === '/staff/orders';
  const { id, status } = order;
  const base = staff ? '/staff/orders' : '/orders';
  const cancel = status === 'Submitted' || (staff && status === 'Ready');
  const steps: Partial<Record<OrderStatus, OrderStatus>> = {
    Submitted: order.address ? 'Dispatched' : 'Ready', Ready: 'Collected', Dispatched: 'Delivered',
  };
  const next = staff ? steps[status] : undefined;
  return page('Order ' + id, `
    <div class="page-heading">
      <div class="order-tools"><a class="back-link" href="${base}">← All orders</a>${staff ? printLink(id) : ''}</div>
      <h1 class="order-title">Order <span>${h(id)}</span></h1>
      <p>Placed ${date(order.createdAt)} · Dublin time</p>
    </div>
    ${error ? feedback(error, 'error') : ''}
    <div class="basket-layout">
      <section class="panel portal-panel">
        <h2>${h(order.customerName)}</h2>
        <p class="muted">${h(order.customerEmail)} · ${order.tier} at checkout</p>
        ${lines(order.items)}
        ${summary(order)}
      </section>
      <section class="panel portal-panel order-side">
        <h2>${order.fulfilment} status</h2>
        ${destination(order.address)}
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
