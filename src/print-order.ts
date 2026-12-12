import type { Order } from './commerce.js';
import { euros, h } from './html.js';

const dateFormat = new Intl.DateTimeFormat('en-IE', {
  timeZone: 'Europe/Dublin', dateStyle: 'medium', timeStyle: 'short',
});

function destination({ address }: Order): string {
  if (!address) return '<strong>Collect at Ballykeel</strong>';
  const { recipient, line1, line2, city, county, postcode, phone } = address;
  return `<strong>${h(recipient)}</strong>
    <p>${[line1, line2, city, county, postcode].filter(Boolean).map(h).join(', ')}</p>
    <p>Phone ${h(phone)}</p>`;
}

function totals(order: Order): string {
  const {
    tier, listTotalCents, tradeSubtotalCents, partsSubtotalCents, couponCode, couponDiscountCents,
    totalCents, vatRatePercent, vatCents, totalInclVatCents,
  } = order;
  // Use only the checkout snapshot. Historical orders may predate VAT recording.
  const hasVat = vatRatePercent !== null && vatCents !== null && totalInclVatCents !== null;
  const row = (label: string, cents: number) =>
    `<div><dt>${h(label)}</dt><dd>${euros(cents)}</dd></div>`;
  return `<dl>
    ${row('List subtotal', listTotalCents)}
    ${row(tier + ' discount', tradeSubtotalCents - listTotalCents)}
    ${tradeSubtotalCents > partsSubtotalCents ? row('Part discounts', partsSubtotalCents - tradeSubtotalCents) : ''}
    ${couponCode && couponDiscountCents ? row('Coupon ' + couponCode, -couponDiscountCents) : ''}
    ${row('Total ex VAT', totalCents)}
    ${hasVat ? row(`VAT (${vatRatePercent}%)`, vatCents) + row('Total incl. VAT', totalInclVatCents) : ''}
  </dl>`;
}

export function printOrderView(order: Order): string {
  const { id, status, itemCount, createdAt, items } = order;
  const placed = new Date(createdAt * 1000);
  return `<!doctype html>
<html lang="en-IE">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Order ${h(id)} | Ballykeel Motor Factors</title>
  <link rel="icon" href="/mark.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/print-order.css">
  <script defer src="/print-order.js"></script>
</head>
<body>
  <nav aria-label="Order actions">
    <a href="/staff/orders/${h(id)}">← Back to order</a>
    <button type="button" id="print-order" hidden>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="2" stroke-linejoin="round"><path d="M6 9V3h12v6M6 17H2V9h20v8h-4M6 14h12v7H6z"/></svg>
      Print order
    </button>
    <noscript>Choose Print from your browser menu.</noscript>
  </nav>
  <main>
    <header>
      <div class="brand"><img src="/mark.svg" alt="" width="42" height="42">
        <div>Ballykeel<span>Motor Factors</span></div></div>
      <h1>Order summary</h1>
    </header>
    <div class="details">
      <section>
        <h2>Order number</h2>
        <p class="reference">${h(id)}</p>
        <p><time datetime="${placed.toISOString()}">${h(dateFormat.format(placed))}</time> · Dublin time</p>
      </section>
      <section>
        <h2>Status</h2>
        <strong class="status${status === 'Cancelled' ? ' cancelled' : ''}">${h(status)}</strong>
      </section>
      <section>
        <h2>Customer</h2>
        <strong>${h(order.customerName)}</strong>
        <p>${h(order.customerEmail)}</p>
      </section>
      <section>
        <h2>${h(order.fulfilment)}</h2>
        ${destination(order)}
      </section>
    </div>
    <table aria-label="Order items">
      <thead>
        <tr><th scope="col">Part <span class="print-reference" aria-hidden="true">· Order ${h(id)}</span></th><th scope="col">Qty</th>
          <th scope="col">Unit ex VAT</th><th scope="col">Line ex VAT</th></tr>
      </thead>
      <tbody>
        ${items.map(item => `<tr>
          <th scope="row"><strong>${h(item.partNumber)}</strong>
            <p>${h(item.description)}</p>
            ${item.salePercent ? `<small>${item.salePercent}% off ${euros(item.tradeUnitCents)}</small>` : ''}
          </th>
          <td data-label="Qty">${item.quantity}</td>
          <td data-label="Unit ex VAT">${euros(item.unitPriceCents)}</td>
          <td data-label="Line ex VAT">${euros(item.lineTotalCents)}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <footer>
      ${totals(order)}
      ${order.vatCents === null ? '<p>VAT was not recorded for this order.</p>' : ''}
      <p>${itemCount} ${itemCount === 1 ? 'item' : 'items'} · EUR · Demo order for reference only</p>
    </footer>
  </main>
</body>
</html>`;
}
