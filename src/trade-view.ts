import { SEARCH_LIMIT } from './catalogue.js';
import { categories, makes, typesByCategory, type Category } from './classification.js';
import { euros, h } from './html.js';
import { icon } from './icons.js';
import { LOW_STOCK_MAX } from './inventory.js';
import { partImage } from './part-art.js';
import type { Tier } from './pricing.js';
import { searchLink, sorts, type CatalogueCounts, type Filters, type SearchPage, type TradePart } from './search.js';

export type TradePage = {
  name: string; tier: Tier; csrf: string; filters: Filters; results: SearchPage;
  cartCount: number; quantities: Map<string, number>; added: string;
};

function pagination(filters: Filters, { page, pages }: SearchPage): string {
  if (pages <= 1) return '';
  const link = (number: number, label: string) =>
    `<a class="button button-secondary" href="${h(searchLink({ ...filters, page: number }))}#results-title">${label}</a>`;
  return `<nav class="pagination" aria-label="Catalogue pages">
    ${page > 1 ? link(page - 1, 'Previous page') : ''}
    <span>Page ${page} of ${pages}</span>
    ${page < pages ? link(page + 1, 'Next page') : ''}
  </nav>`;
}

function partCategories(filters: Filters, counts: CatalogueCounts): string {
  const { category, partType } = filters;
  const link = (parent: Category | '', type = '') => {
    const label = type || parent || 'All parts';
    const count = type ? counts.types.get(type) : parent ? counts.categories.get(parent) : counts.total;
    const current = parent === category && type === partType;
    const href = searchLink({ category: parent, partType: type, view: filters.view }) + (type ? '#matches' : '#browse');
    return `<a class="category-link" href="${h(href)}"${current ? ' aria-current="page"' : ''}
      aria-label="${h(label)} ${count ?? 0}">
      ${type ? '' : icon(parent || 'grid')}<span>${h(label)}</span><span class="count">${count ?? 0}</span>
    </a>`;
  };
  return `<nav id="browse" class="panel part-categories" aria-label="Part categories">
    <h2>Browse parts</h2>
    <div class="category-links">
      ${link('')}
      ${categories.map(c => {
        if (c !== category) return counts.categories.has(c) ? link(c) : '';
        const types = typesByCategory[c].filter(t => counts.types.has(t) || t === partType);
        return link(c) + (types.length ? `<div class="type-links">
          ${types.map(t => link(c, t)).join('')}
        </div>` : '');
      }).join('')}
    </div>
  </nav>`;
}

function option(value: string, label: string, selected: string): string {
  return `<option value="${h(value)}"${selected === value ? ' selected' : ''}>${h(label)}</option>`;
}

function filterSelect(name: string, label: string, selected: string, options: string[][]): string {
  return `<div class="field">
    <label for="${name}">${label}</label>
    <select id="${name}" name="${name}">
      ${options.map(([value, text]) => option(value, text, selected)).join('')}
    </select>
  </div>`;
}

function searchForm(filters: Filters, { counts, error }: SearchPage): string {
  const { query, inStockOnly, onSaleOnly, view, sort, category, partType, make, scope, min, max } = filters;
  const available = categories.filter(c => counts.categories.has(c) || c === category);
  const vehicles = [...makes, 'Unspecified'].filter(m => counts.makes.has(m) || m === make);
  const typeGroups = available.map(c => {
    const types = typesByCategory[c].filter(t => counts.types.has(t) || t === partType);
    return types.length ? `<optgroup label="${h(c)}">${types.map(t => option(t, t, partType)).join('')}</optgroup>` : '';
  }).join('');
  const price = (key: 'min' | 'max', label: string) => `<div class="field">
    <label for="${key}">${label} (€)</label>
    <input id="${key}" name="${key}" inputmode="decimal" maxlength="9" value="${h(filters[key])}"
      placeholder="Any" ${error ? 'aria-invalid="true" aria-describedby="matches"' : ''}>
  </div>`;
  const active = query || inStockOnly || onSaleOnly || category || make || min || max || scope !== 'all' || sort !== 'relevance';
  return `<section class="panel search-panel" aria-label="Find a part">
    <form class="search-form" action="/trade#matches" method="get" role="search">
      <div class="search-bar">
        <div class="query-box">
          <label class="sr-only" for="parts-search">Part number or description</label>
          ${icon('search')}
          <input id="parts-search" name="q" type="search" value="${h(query)}" autocomplete="off" spellcheck="false"
            placeholder="Part number or name" maxlength="100" enterkeyhint="search">
          <ul id="suggestions" role="listbox" aria-label="Suggested parts" hidden></ul>
          <span id="suggestion-status" class="sr-only" role="status"></span>
        </div>
        <div class="catalogue-options">
          <label class="check-option"><input type="checkbox" name="stock" value="1"${inStockOnly ? ' checked' : ''}> In stock only</label>
          <label class="check-option"><input type="checkbox" name="sale" value="1"${onSaleOnly ? ' checked' : ''}> On sale only</label>
        </div>
        <button class="button button-primary" type="submit">Search ${icon('arrow')}</button>
      </div>
      ${view === 'grid' ? '<input type="hidden" name="view" value="grid">' : ''}
      <button type="button" class="filter-toggle" aria-expanded="true" aria-controls="filters" hidden>Filters and sorting</button>
      <div class="filter-drawer"><div class="search-filters" id="filters">
        ${filterSelect('category', 'Category', category, [['', 'All categories'], ...available.map(c => [c, c])])}
        <div class="field">
          <label for="part-type">Part type</label>
          <select id="part-type" name="type">
            <option value="">All types</option>
            ${typeGroups}
          </select>
        </div>
        ${filterSelect('make', 'Vehicle make', make, [['', 'All makes'], ...vehicles.map(m => [m, m])])}
        ${filterSelect('scope', 'Search in', scope, [['all', 'All fields'], ['code', 'Part number'], ['description', 'Description']])}
        ${price('min', 'Min price')}
        ${price('max', 'Max price')}
        ${filterSelect('sort', 'Sort by', sort, Object.entries(sorts))}
      </div></div>
      ${error ? `<p class="feedback feedback-error" id="matches" role="alert">${h(error)}</p>` : ''}
    </form>
    ${active ? `<div class="search-notes">
      <a href="${h(searchLink({ view }))}" class="clear-filters">Clear filters</a>
      ${make ? '<span>Vehicle makes come from descriptions. Check fitment before ordering.</span>' : ''}
    </div>` : `
      <div class="search-notes examples">
        <span>Try</span>
        ${['Ford Focus 2016', 'VW filters', '12V 60Ah'].map(query =>
          `<a href="${h(searchLink({ query, view }))}">${h(query)}</a>`).join('')}
      </div>`}
  </section>`;
}

function noResults({ filters, results }: TradePage): string {
  let help = 'Try a shorter description or check the part number.';
  if (results.excluded) {
    const link = searchLink({ query: filters.query, scope: filters.scope, sort: filters.sort, view: filters.view });
    help = `<a href="${h(link)}">Show ${results.excluded} ${results.excluded === 1 ? 'match' : 'matches'} without filters</a>`;
  } else if (results.correction) {
    const link = searchLink({ ...filters, query: results.correction, page: 1 });
    help = `Did you mean <a href="${h(link)}">${h(results.correction)}</a>?`;
  } else if (filters.scope !== 'all') {
    const link = searchLink({ ...filters, scope: 'all', page: 1 });
    help = `<a href="${h(link)}">Search both part numbers and descriptions</a>`;
  }
  return `<div class="empty-state" id="matches"><h2 id="results-title">No matching parts</h2><p>${help}</p></div>`;
}

// Mark literal words only. Escape the original text even when the query matches markup.
function highlight(value: string, query: string): string {
  const words = query.match(/[a-z0-9]{2,}/gi);
  if (!words) return h(value);
  const fragments = value.split(new RegExp('(' + words.sort((a, b) => b.length - a.length).join('|') + ')', 'gi'));
  return fragments.map((text, i) => i % 2 ? `<mark>${h(text)}</mark>` : h(text)).join('');
}

function availability(stock: number): string {
  const low = stock > 0 && stock <= LOW_STOCK_MAX;
  const state = stock === 0 ? 'empty' : low ? 'low' : 'available';
  const count = `<strong class="stock-count">${stock}</strong>`;
  return `<div class="part-stock">
    <span class="stock stock-${state}">${stock > 0 ? 'In stock' : 'Out of stock'}</span>
    <span class="stock-quantity">${low ? `Only ${count} left` : `${count} units`}</span>
  </div>`;
}

function quantityPicker(partNumber: string, remaining: number): string {
  const code = h(partNumber);
  const initial = remaining ? 1 : 0;
  return `<div class="quantity-stepper">
    <button type="button" aria-label="Decrease quantity for ${code}" data-step="-1" hidden disabled>−</button>
    <input type="number" name="quantity" aria-label="Quantity for ${code}" inputmode="numeric"
      min="${initial}" max="${remaining}" value="${initial}"${remaining ? ' required' : ' disabled'}>
    <button type="button" aria-label="Increase quantity for ${code}" data-step="1" hidden${remaining <= 1 ? ' disabled' : ''}>+</button>
  </div>`;
}

function partRow(part: TradePart, { filters, csrf, tier, quantities, added }: TradePage, index: number): string {
  const quantity = quantities.get(part.partNumber) ?? 0;
  // Cart quantities limit further additions but do not reserve any stock.
  const remaining = Math.max(0, Math.min(part.stock, 99) - quantity);
  const selected = added === part.partNumber && quantity > 0;
  return `<li class="part-row" id="part-${h(part.partNumber)}">
    <div class="part-detail">
      <div class="part-media">
        <img class="part-image" src="${h(partImage(part.partType, part.imageId))}" alt=""${index < 4 ? '' : ' loading="lazy"'} decoding="async">
        ${part.salePercent ? `<span class="sale-badge">${part.salePercent}% off</span>` : ''}
        <a class="cart-indicator" href="/cart"${quantity ? '' : ' hidden'}><span${selected ? ' role="status"' : ''}>${quantity ? quantity + ' in cart' : ''}</span></a>
      </div>
      <div>
        <span class="part-code">${highlight(part.partNumber, filters.scope === 'description' ? '' : filters.query)}</span>
        <span class="part-category">${h(part.category)} / ${h(part.partType)}</span>
        <h3>${highlight(part.description, filters.scope === 'code' ? '' : filters.query)}</h3>
      </div>
    </div>
    ${availability(part.stock)}
    <div class="part-price">
      ${part.salePercent ? `<span class="sr-only">Previous trade price </span><del>${euros(part.tradeCents)}</del>` : ''}
      <strong>${euros(part.priceCents)}</strong><span>ex VAT</span>
    </div>
    <form method="post" action="/cart/add" class="buy-part">
      <input type="hidden" name="csrf" value="${h(csrf)}">
      <input type="hidden" name="partNumber" value="${h(part.partNumber)}">
      <input type="hidden" name="displayed" value="${h(JSON.stringify({ tier, description: part.description, priceCents: part.priceCents }))}">
      <input type="hidden" name="previous" value="${quantity}">
      <input type="hidden" name="filters" value="${h(searchLink(filters).split('?')[1] ?? '')}">
      ${quantityPicker(part.partNumber, remaining)}
      <button class="button button-secondary" type="submit"${remaining ? '' : ' disabled'}>
        ${icon('cart')} Add to cart
      </button>
    </form>
  </li>`;
}

function viewSwitch(filters: Filters, page: number): string {
  const listIcon = `<svg class="icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
    stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11"/></svg>`;
  const link = (view: Filters['view'], label: string, symbol: string) => {
    let url = searchLink({ ...filters, view, page });
    if (view === 'list') url += (url.includes('?') ? '&' : '?') + 'view=list';
    return `<a href="${h(url)}#results-title" aria-label="${label} view"
      ${filters.view === view ? 'aria-current="page"' : ''}>${symbol} ${label}</a>`;
  };
  return `<nav class="view-switch" aria-label="Catalogue layout">
    ${link('list', 'List', listIcon)}${link('grid', 'Grid', icon('grid'))}
  </nav>`;
}

function catalogue(data: TradePage): string {
  const { filters, results } = data;
  if (results.error) return '';
  if (!results.parts.length) return noResults(data);
  const { total, page, parts } = results;
  const filtered = filters.query || filters.inStockOnly || filters.onSaleOnly || filters.make || filters.min || filters.max;
  const heading = filters.partType || filters.category || (filtered ? 'Search results' : 'Parts catalogue');
  const offset = (page - 1) * SEARCH_LIMIT;
  const range = total > SEARCH_LIMIT ? `${offset + 1}–${offset + parts.length} of ` : '';
  return `<section class="results" id="matches" aria-labelledby="results-title">
    <div class="results-heading">
      <h2 id="results-title" tabindex="-1">${h(heading)}</h2>
      <div class="catalogue-tools">
        <p class="muted">${range}${total} ${total === 1 ? 'match' : 'matches'}</p>
        ${viewSwitch(filters, page)}
      </div>
    </div>
    <div class="${filters.view === 'grid' ? 'catalogue-grid' : 'panel catalogue-list'}">
      ${filters.view === 'list' ? `<div class="list-columns" aria-hidden="true">
        <span>Part</span><span>Availability</span><span>Your price</span><span>Order</span>
      </div>` : ''}
      <ul class="part-list" data-low-stock="${LOW_STOCK_MAX}">${parts.map((part, index) => partRow(part, data, index)).join('')}</ul>
    </div>
    ${pagination(filters, results)}
  </section>`;
}

export function tradeContent(data: TradePage): string {
  return `<div class="page-heading heading-with-detail">
    <div>
      <h1>Trade price checker</h1>
      <p>Prices for ${h(data.name)} include your trade discount and exclude VAT.</p>
    </div>
    <div class="account-tier">
      <span>Price level</span>
      <strong class="tier tier-${h(data.tier.toLowerCase())}">${h(data.tier)}</strong>
    </div>
  </div>
  <div class="trade-layout">
    ${partCategories(data.filters, data.results.counts)}
    <div class="trade-main">
      ${searchForm(data.filters, data.results)}
      ${catalogue(data)}
    </div>
  </div>
  <div class="add-confirmation" role="status" aria-atomic="true"></div>`;
}
