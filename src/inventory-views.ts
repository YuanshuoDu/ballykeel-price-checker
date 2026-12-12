import { euros, h } from './html.js';
import { icon } from './icons.js';
import { partImage } from './part-art.js';
import { partFilters } from './part-filters.js';
import {
  inventoryUrl, LOW_STOCK_MAX, MAX_STOCK,
  type InventoryChange, type InventoryFilters, type InventoryHistory, type InventoryPage, type InventoryPart,
  type StockAdjustmentPart,
} from './inventory.js';
import { csrfField, feedback, page, type SignedIn } from './views.js';

const PATH = '/staff/inventory';
const timeLabel = new Intl.DateTimeFormat('en-IE', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Dublin',
});
const sourceNames = {
  manual: 'Staff adjustment', checkout: 'Order placed', cancellation: 'Order cancelled', catalogue: 'Catalogue',
};
const sortOptions: Record<InventoryFilters['sort'], string> = {
  part: 'Part number',
  'stock-asc': 'Stock (low first)',
  'stock-desc': 'Stock (high first)',
  'price-asc': 'Price (low first)',
  'price-desc': 'Price (high first)',
};

export type StockFields = { mode: string; quantity: string; reason: string };
type StockIssue = { error?: string; notice?: string };

function badge(stock: number) {
  if (stock === 0) return '<span class="stock stock-empty">Out of stock</span>';
  if (stock <= LOW_STOCK_MAX) return '<span class="stock stock-low">Low stock</span>';
  return '<span class="stock stock-available">In stock</span>';
}

function inventorySummary(data: InventoryPage, filters: InventoryFilters) {
  const metrics = [
    { key: 'all', title: 'All parts', count: data.counts.all, detail: 'All stock levels' },
    { key: 'in-stock', title: 'In stock', count: data.counts.inStock, detail: 'Includes low stock' },
    { key: 'low', title: 'Low stock', count: data.counts.low, detail: `1 to ${LOW_STOCK_MAX} units` },
    { key: 'empty', title: 'Out of stock', count: data.counts.empty, detail: '0 units' },
  ] as const;
  return `<nav class="inventory-metrics" aria-label="Filter inventory by stock level">
    ${metrics.map(({ key, title, count, detail }) => `<a data-stock="${key}" href="${h(inventoryUrl(filters, {
      stock: key, page: 1, part: '', historyPage: 1,
    }))}#inventory-results"${filters.stock === key ? ' aria-current="page"' : ''}>
      <span>${title}</span><strong>${count}</strong><small>${detail}</small>
    </a>`).join('')}
  </nav>`;
}

function searchForm(filters: InventoryFilters, results: InventoryPage) {
  return `<form class="inventory-search" action="${PATH}#inventory-results" method="get">
    <div class="field">
      <label for="inventory-q">Search inventory</label>
      <input id="inventory-q" name="q" type="search" maxlength="100" placeholder="Part number or description"
        value="${h(filters.q)}">
    </div>
    ${partFilters(filters, results)}
    ${filters.stock !== 'all' ? `<input type="hidden" name="stock" value="${filters.stock}">` : ''}
    <div class="field">
      <label for="inventory-sort">Sort by</label>
      <select id="inventory-sort" name="sort">
        ${Object.entries(sortOptions).map(([key, label]) =>
          `<option value="${key}"${filters.sort === key ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
    </div>
    <button class="button button-primary" type="submit">${icon('search')} Search</button>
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

function partDetails(part: InventoryPart, lazy = false) {
  return `<div class="inventory-part">
    <img width="50" height="50"${lazy ? ' loading="lazy"' : ''} alt="" src="${h(partImage(part.partType, part.imageId))}">
    <div class="inventory-part-name">
      <strong class="part-code">${h(part.partNumber)}</strong>
      <span>${h(part.description)}</span>
    </div>
  </div>`;
}

function partFormUrl(filters: InventoryFilters, code = '') {
  return inventoryUrl(filters, { part: code, historyPage: 1 }, code ? '/staff/inventory/delete' : '/staff/inventory/new');
}

function inventoryRow(filters: InventoryFilters, part: InventoryPart, index: number) {
  const adjust = inventoryUrl(filters, { part: part.partNumber, historyPage: 1 });
  return `<tr class="inventory-row"${filters.part === part.partNumber ? ' data-selected="true"' : ''}>
    <th scope="row">${partDetails(part, index >= 7)}</th>
    <td class="inventory-classification">
      <strong>${h(part.category)}</strong><span>${h(part.partType)}</span>
    </td>
    <td class="inventory-price"><span>List price ex VAT</span>${euros(part.listPriceCents)}</td>
    <td class="inventory-quantity">
      <div><strong data-testid="inventory-stock">${part.stock}</strong> ${part.stock === 1 ? 'unit' : 'units'}</div>
      ${badge(part.stock)}
    </td>
    <td class="inventory-actions">
      <div>
        <a class="button button-secondary" href="${h(adjust)}#stock-adjustment">Manage stock</a>
        <a class="inventory-delete" href="${h(partFormUrl(filters, part.partNumber))}"
          aria-label="Delete part ${h(part.partNumber)}" title="Delete part ${h(part.partNumber)}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 6h18M9 6V3h6v3m4 0-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6m5 5v6m4-6v6"/>
          </svg>
          <span>Delete</span>
        </a>
      </div>
    </td>
  </tr>`;
}

function sortHeading(filters: InventoryFilters, field: 'price' | 'stock', title: string) {
  const ascending = filters.sort === `${field}-asc`;
  const descending = filters.sort === `${field}-desc`;
  const sort: InventoryFilters['sort'] = `${field}-${ascending ? 'desc' : 'asc'}`;
  const url = inventoryUrl(filters, { sort, page: 1, part: '', historyPage: 1 });
  return `<th scope="col"${ascending || descending ? ` aria-sort="${ascending ? 'ascending' : 'descending'}"` : ''}>
    <a href="${h(url)}#inventory-results">
      ${title}<span class="sr-only">, sort ${ascending ? 'high to low' : 'low to high'}</span>
      <span aria-hidden="true">${ascending ? '↑' : descending ? '↓' : '↕'}</span>
    </a>
  </th>`;
}

function partsPanel(filters: InventoryFilters, results: InventoryPage) {
  return `<section class="panel portal-panel inventory-results" aria-labelledby="inventory-parts" id="inventory-results">
    <div class="inventory-heading">
      <h2 id="inventory-parts">Catalogue stock</h2>
      <p class="muted" role="status">${results.total} ${results.total === 1 ? 'part' : 'parts'} found</p>
      ${filters.q || filters.category || filters.partType || filters.stock !== 'all' || filters.sort !== 'part'
        ? `<a class="back-link" href="${PATH}">Clear filters</a>` : ''}
    </div>
    ${searchForm(filters, results)}
    ${inventorySummary(results, filters)}
    ${results.parts.length ? `<table class="inventory-parts" aria-labelledby="inventory-parts">
      <thead><tr>
        <th scope="col">Part</th>
        <th scope="col">Category</th>
        ${sortHeading(filters, 'price', 'List price ex VAT')}
        ${sortHeading(filters, 'stock', 'Stock')}
        <th scope="col">Actions</th>
      </tr></thead>
      <tbody>${results.parts.map((part, index) => inventoryRow(filters, part, index)).join('')}</tbody>
    </table>` : '<p class="empty-state">No parts match these filters.</p>'}
    ${pagination('Inventory pages', results.page, results.pageCount, page => inventoryUrl(filters, { page }) + '#inventory-results')}
  </section>`;
}

function adjustmentPanel(
  user: SignedIn, filters: InventoryFilters, part: StockAdjustmentPart | null, fields: StockFields, statusMessage: string,
) {
  if (!filters.part) return '';
  const close = h(inventoryUrl(filters, { part: '', historyPage: 1 }));
  return `<section class="panel portal-panel inventory-adjustment" aria-labelledby="stock-heading" id="stock-adjustment">
    <div class="inventory-heading">
      <h2 id="stock-heading">Adjust stock</h2>
      <a class="back-link" href="${close}#inventory-results">Close adjustment</a>
    </div>
    ${statusMessage}
    ${part ? `<div class="inventory-editor">
      <div class="inventory-selected">
        ${partDetails(part)}
        <p class="muted">${h(part.category)} / ${h(part.partType)}</p>
        <div class="inventory-current">
          <span class="muted">Current stock</span>
          <strong data-testid="adjustment-stock">${part.stock}</strong>
          ${badge(part.stock)}
        </div>
        <p class="muted">List price ${euros(part.listPriceCents)} ex VAT</p>
        <div class="inventory-part-links">
          <a href="#part-image">Manage photo</a>
          <a href="/staff/discounts?part=${encodeURIComponent(part.partNumber)}">Manage discount</a>
          <a href="#stock-history">View part history</a>
        </div>
      </div>
      ${adjustmentForm(user, filters, part, fields)}
    </div>` : `<p><strong>${h(filters.part)}</strong> is no longer in the catalogue. Its stock history is still available.</p>`}
  </section>`;
}

function adjustmentForm(user: SignedIn, filters: InventoryFilters, part: StockAdjustmentPart, fields: StockFields) {
  return `<form method="post" action="${PATH}" class="stack">
      ${csrfField(user.csrf)}
      <input type="hidden" name="partNumber" value="${h(part.partNumber)}">
      <input type="hidden" name="expectedStock" value="${part.stock}">
      <input type="hidden" name="expectedVersion" value="${h(part.version)}">
      <input type="hidden" name="q" value="${h(filters.q)}">
      <input type="hidden" name="category" value="${h(filters.category)}">
      <input type="hidden" name="type" value="${h(filters.partType)}">
      <input type="hidden" name="stock" value="${filters.stock}">
      <input type="hidden" name="page" value="${filters.page}">
      <input type="hidden" name="sort" value="${h(filters.sort)}">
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
    </form>`;
}

function historyRow(event: InventoryChange, includeName: boolean) {
  const date = new Date(event.createdAt * 1000);
  const old = event.oldStock ?? 'Not listed';
  const next = event.newStock ?? 'Not listed';
  const action = event.source !== 'manual' ? sourceNames[event.source]
    : event.oldStock === null ? 'Part added' : event.newStock === null ? 'Part deleted' : 'Staff adjustment';
  const delta = event.delta > 0 ? '+' + event.delta : event.delta < 0 ? '−' + Math.abs(event.delta) : '0';
  const order = (event.source === 'checkout' || event.source === 'cancellation') && event.reference !== null
    ? `<a href="/staff/orders/${encodeURIComponent(event.reference)}">View order</a>` : '';
  return `<li class="inventory-event">
    <div class="inventory-event-detail">
      ${includeName ? `<strong class="part-code">${h(event.partNumber)}</strong>` : ''}
      <strong>${action}${event.actorName ? ` · ${h(event.actorName)}` : ''}</strong>
      ${event.reason ? `<span>${h(event.reason)}</span>` : ''}
      ${order}
    </div>
    <div class="inventory-event-numbers">
      <strong>${old} → ${next}</strong>
      <span class="muted">${delta} ${Math.abs(event.delta) === 1 ? 'unit' : 'units'}</span>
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
  part: StockAdjustmentPart | null,
  history: InventoryHistory,
  fields: StockFields,
  message: StockIssue = {},
  photoPanel = '',
) {
  const statusMessage = message.error ? feedback(message.error, 'error')
    : message.notice ? feedback(message.notice, 'success') : '';
  return page('Inventory', `<div class="inventory-page">
    <div class="page-heading inventory-toolbar">
      <h1>Inventory</h1>
      <a class="back-link" href="#stock-history">Stock history</a>
      <a class="button button-primary" href="${h(partFormUrl(filters))}"><span aria-hidden="true">+</span> Add part</a>
    </div>
    ${filters.part ? adjustmentPanel(user, filters, part, fields, statusMessage) : statusMessage}
    ${photoPanel}
    ${partsPanel(filters, results)}
    ${historyPanel(filters, history)}
  </div>`, user);
}
