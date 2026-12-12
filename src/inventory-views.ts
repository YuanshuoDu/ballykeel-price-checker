import { h } from './html.js';
import {
  inventoryUrl, LOW_STOCK_MAX, MAX_STOCK, STOCK_FILTERS,
  type InventoryChange, type InventoryFilters, type InventoryHistory, type InventoryPage, type InventoryPart,
} from './inventory.js';
import { csrfField, feedback, page, type SignedIn } from './views.js';

const PATH = '/staff/inventory';
const timeLabel = new Intl.DateTimeFormat('en-IE', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Dublin',
});
const sourceNames = {
  manual: 'Staff adjustment', checkout: 'Order placed', cancellation: 'Order cancelled', catalogue: 'Catalogue',
};

export type StockFields = { mode: string; quantity: string; reason: string };
type StockIssue = { error?: string; notice?: string };

function badge(stock: number) {
  if (stock === 0) return '<span class="state state-suspended">Out of stock</span>';
  if (stock <= LOW_STOCK_MAX) return '<span class="state state-pending">Low stock</span>';
  return '<span class="state state-active">In stock</span>';
}

function inventorySummary(data: InventoryPage, filters: InventoryFilters) {
  const metrics = [
    { key: 'all', title: 'All parts', count: data.counts.all },
    { key: 'in-stock', title: 'In stock', count: data.counts.inStock },
    { key: 'low', title: 'Low stock', count: data.counts.low },
    { key: 'empty', title: 'Out of stock', count: data.counts.empty },
  ] as const;
  return `<nav class="inventory-metrics" aria-label="Filter inventory by stock level">
    ${metrics.map(({ key, title, count }) => `<a href="${h(inventoryUrl(filters, {
      q: '', stock: key, page: 1, part: '', historyPage: 1,
    }))}"${filters.stock === key && !filters.q ? ' aria-current="page"' : ''}>
      <span>${title}</span><strong>${count}</strong>
    </a>`).join('')}
  </nav>`;
}

function searchForm(filters: InventoryFilters) {
  return `<form class="inventory-search" action="${PATH}" method="get">
    <div class="field">
      <label for="inventory-q">Search inventory</label>
      <input id="inventory-q" name="q" type="search" maxlength="100" placeholder="Part number or description"
        value="${h(filters.q)}">
    </div>
    <div class="field">
      <label for="inventory-filter">Stock status</label>
      <select id="inventory-filter" name="stock">
        ${Object.entries(STOCK_FILTERS).map(([key, label]) => `<option value="${key}"${filters.stock === key ? ' selected' : ''}>
          ${label}
        </option>`).join('')}
      </select>
    </div>
    <button class="button button-primary" type="submit">Search</button>
    ${filters.q || filters.stock !== 'all' ? `<a class="back-link" href="${PATH}">Clear filters</a>` : ''}
  </form>`;
}

function pagination(title: string, pageNumber: number, pageCount: number, link: (next: number) => string) {
  if (pageCount <= 1) return '';
  return `<nav class="pagination" aria-label="${title}">
    ${pageNumber > 1 ? `<a href="${h(link(pageNumber - 1))}" rel="prev">Previous page</a>` : ''}
    <span>Page ${pageNumber} of ${pageCount}</span>
    ${pageNumber < pageCount ? `<a href="${h(link(pageNumber + 1))}" rel="next">Next page</a>` : ''}
  </nav>`;
}

function partsPanel(filters: InventoryFilters, results: InventoryPage) {
  return `<section class="panel portal-panel" aria-labelledby="inventory-parts" id="inventory-results">
    <h2 id="inventory-parts">Catalogue stock</h2>
    ${searchForm(filters)}
    <p class="muted" role="status">${results.total} ${results.total === 1 ? 'part' : 'parts'} found.</p>
    ${results.parts.length ? `<ul class="portal-list inventory-parts">
      ${results.parts.map(part => `<li class="inventory-row"${filters.part === part.partNumber ? ' data-selected="true"' : ''}>
        <div class="inventory-part-name">
          <strong class="part-code">${h(part.partNumber)}</strong>
          <span>${h(part.description)}</span>
        </div>
        ${badge(part.stock)}
        <div class="inventory-quantity"><strong data-testid="inventory-stock">${part.stock}</strong><span>units</span></div>
        <a class="button button-secondary" href="${h(inventoryUrl(filters, { part: part.partNumber, historyPage: 1 }))}#stock-adjustment">
          Manage stock
        </a>
      </li>`).join('')}
    </ul>` : '<p>No parts match these filters.</p>'}
    ${pagination('Inventory pages', results.page, results.pageCount, page => inventoryUrl(filters, { page }) + '#inventory-results')}
  </section>`;
}

function adjustmentPanel(
  user: SignedIn, filters: InventoryFilters, part: InventoryPart | null, fields: StockFields, statusMessage: string,
) {
  if (!filters.part) return '';
  const close = h(inventoryUrl(filters, { part: '', historyPage: 1 }));
  return `<section class="panel portal-panel inventory-adjustment" aria-labelledby="stock-heading" id="stock-adjustment">
    <div class="inventory-heading">
      <h2 id="stock-heading">Adjust stock</h2>
      <a class="back-link" href="${close}">Close adjustment</a>
    </div>
    ${statusMessage}
    ${part ? `<div class="inventory-adjustment-part">
      <div class="inventory-part-name">
        <strong class="part-code">${h(part.partNumber)}</strong>
        <span>${h(part.description)}</span>
      </div>
      <div class="inventory-current"><span class="muted">Current stock</span>
        <strong data-testid="adjustment-stock">${part.stock}</strong>
      </div>
    </div>
    <div class="inventory-part-links">
      <a href="#part-image">Manage photo</a>
      <a href="/staff/discounts?part=${encodeURIComponent(part.partNumber)}">Manage discount</a>
    </div>
    <form method="post" action="${PATH}" class="stack">
      ${csrfField(user.csrf)}
      <input type="hidden" name="partNumber" value="${h(part.partNumber)}">
      <input type="hidden" name="expectedStock" value="${part.stock}">
      <input type="hidden" name="q" value="${h(filters.q)}">
      <input type="hidden" name="stock" value="${filters.stock}">
      <input type="hidden" name="page" value="${filters.page}">
      <div class="inventory-adjust-pair">
        <div class="field">
          <label for="stock-mode">Adjustment type</label>
          <select id="stock-mode" name="mode">
            <option value="set"${fields.mode === 'set' ? ' selected' : ''}>Set quantity</option>
            <option value="adjust"${fields.mode === 'adjust' ? ' selected' : ''}>Adjust by</option>
          </select>
        </div>
        <div class="field">
          <label for="stock-quantity">Quantity</label>
          <input id="stock-quantity" type="number" name="quantity" min="-${MAX_STOCK}" max="${MAX_STOCK}" step="1"
            aria-describedby="stock-quantity-help" value="${h(fields.quantity)}" required>
        </div>
        <p id="stock-quantity-help" class="help">Choose Set quantity for a new total. Choose Adjust by to add or subtract units.</p>
      </div>
      <div class="field">
        <label for="stock-reason">Reason</label>
        <textarea id="stock-reason" name="reason" rows="2" maxlength="240" required>${h(fields.reason)}</textarea>
      </div>
      <button class="button button-primary" type="submit">Save stock</button>
    </form>` : `<p><strong>${h(filters.part)}</strong> is no longer in the catalogue. Its stock history is still available.</p>`}
  </section>`;
}

function historyRow(event: InventoryChange, includeName: boolean) {
  const date = new Date(event.createdAt * 1000);
  const old = event.oldStock ?? 'Not listed';
  const next = event.newStock ?? 'Not listed';
  const delta = event.delta > 0 ? '+' + event.delta : event.delta < 0 ? '−' + Math.abs(event.delta) : '0';
  const order = (event.source === 'checkout' || event.source === 'cancellation') && event.reference !== null
    ? `<a href="/staff/orders/${encodeURIComponent(event.reference)}">View order</a>` : '';
  return `<li class="inventory-event">
    <div class="inventory-event-detail">
      ${includeName ? `<strong class="part-code">${h(event.partNumber)}</strong>` : ''}
      <strong>${sourceNames[event.source]}${event.actorName ? ` · ${h(event.actorName)}` : ''}</strong>
      ${event.reason ? `<span>${h(event.reason)}</span>` : ''}
      ${order}
    </div>
    <div class="inventory-event-numbers">
      <strong>${old} → ${next}</strong>
      <span class="muted">${delta} units</span>
    </div>
    <time datetime="${date.toISOString()}">${h(timeLabel.format(date))}</time>
  </li>`;
}

function historyPanel(filters: InventoryFilters, history: InventoryHistory) {
  return `<section class="panel portal-panel" aria-labelledby="inventory-history-heading" id="stock-history">
    <div class="inventory-heading">
      <h2 id="inventory-history-heading">Stock history</h2>
      ${filters.part ? `<a class="back-link" href="${h(inventoryUrl(filters, { part: '', historyPage: 1 }))}#stock-history">All changes</a>` : ''}
    </div>
    <p class="muted">${filters.part ? h(filters.part) + ' · ' : ''}${history.total} ${history.total === 1 ? 'change' : 'changes'} · Dublin time</p>
    ${history.events.length ? `<ul class="portal-list inventory-history">
      ${history.events.map(event => historyRow(event, !filters.part)).join('')}
    </ul>` : '<p>No stock changes have been recorded yet.</p>'}
    ${pagination('Stock history pages', history.page, history.pageCount, historyPage =>
      inventoryUrl(filters, { historyPage }) + '#stock-history')}
  </section>`;
}

export function inventoryView(
  user: SignedIn,
  filters: InventoryFilters,
  results: InventoryPage,
  part: InventoryPart | null,
  history: InventoryHistory,
  fields: StockFields,
  message: StockIssue = {},
  photoPanel = '',
) {
  const statusMessage = message.error ? feedback(message.error, 'error')
    : message.notice ? feedback(message.notice, 'success') : '';
  return page('Inventory', `<div class="inventory-page">
    <div class="page-heading"><h1>Inventory</h1>
      <p>Choose Manage stock to adjust quantities, upload a product photo or set a discount.</p>
    </div>
    ${inventorySummary(results, filters)}
    <p class="inventory-threshold help">Low stock is 1 to ${LOW_STOCK_MAX} units and counts as in stock.</p>
    ${filters.part ? adjustmentPanel(user, filters, part, fields, statusMessage) : statusMessage}
    ${photoPanel}
    ${partsPanel(filters, results)}
    ${historyPanel(filters, history)}
  </div>`, user);
}
