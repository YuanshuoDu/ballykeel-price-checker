import { SEARCH_LIMIT } from './catalogue.js';
import { euros, h } from './html.js';
import { icon } from './icons.js';
import type { Tier } from './pricing.js';
import { categories, searchLink, sorts, type Filters, type SearchPage, type TradePart } from './search.js';

export type TradePage = { name: string; tier: Tier; filters: Filters; results: SearchPage };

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

function filterSelect(name: string, label: string, selected: string, options: string[][]): string {
  return `<div class="field">
    <label for="${name}">${label}</label>
    <select id="${name}" name="${name}">
      ${options.map(([value, text]) => `<option value="${h(value)}"${selected === value ? ' selected' : ''}>${h(text)}</option>`).join('')}
    </select>
  </div>`;
}

function searchForm(filters: Filters, error?: string): string {
  const { query, inStockOnly, sort, category, scope, min, max } = filters;
  const price = (key: 'min' | 'max', label: string) => `<div class="field">
    <label for="${key}">${label} (€)</label>
    <input id="${key}" name="${key}" inputmode="decimal" maxlength="9" value="${h(filters[key])}"
      placeholder="Any" ${error ? 'aria-invalid="true" aria-describedby="price-error"' : ''}>
  </div>`;
  const active = query || inStockOnly || category || min || max || scope !== 'all' || sort !== 'relevance';
  return `<section class="panel search-panel" aria-label="Find a part">
    <form class="search-form" action="/trade" method="get" role="search">
      <div class="search-bar">
        <div class="query-box">
          <label class="sr-only" for="parts-search">Part number or description</label>
          ${icon('search')}
          <input id="parts-search" name="q" type="search" value="${h(query)}" autocomplete="off" spellcheck="false"
            placeholder="Part number or name" maxlength="100" enterkeyhint="search">
          <ul id="suggestions" role="listbox" aria-label="Suggested parts" hidden></ul>
          <span id="suggestion-status" class="sr-only" role="status"></span>
        </div>
        <label class="check-option"><input type="checkbox" name="stock" value="1"${inStockOnly ? ' checked' : ''}> In stock only</label>
        <button class="button button-primary" type="submit">Search ${icon('arrow')}</button>
      </div>
      <button type="button" class="filter-toggle" aria-expanded="true" aria-controls="filters" hidden>Filters and sorting</button>
      <div class="search-filters" id="filters">
        ${filterSelect('category', 'Category', category, [['', 'All'], ...categories.map(c => [c, c])])}
        ${filterSelect('scope', 'Search in', scope, [['all', 'All fields'], ['code', 'Part number'], ['description', 'Description']])}
        ${price('min', 'Min price')}
        ${price('max', 'Max price')}
        ${filterSelect('sort', 'Sort by', sort, Object.entries(sorts))}
      </div>
      ${error ? `<p class="feedback feedback-error" id="price-error" role="alert">${h(error)}</p>` : ''}
    </form>
    ${active ? `<div class="search-notes"><a href="/trade" class="clear-filters">Clear filters</a></div>` : `
      <div class="search-notes examples">
        <span>Try</span>
        ${['Ford Focus 2016', 'VW filters', '12V 60Ah'].map(query =>
          `<a href="${h(searchLink({ query }))}">${h(query)}</a>`).join('')}
      </div>`}
  </section>`;
}

function noResults({ filters, results }: TradePage): string {
  let help = 'Try a shorter description or check the part number.';
  if (results.excluded) {
    const link = searchLink({ query: filters.query, scope: filters.scope, sort: filters.sort });
    help = `<a href="${h(link)}">Show ${results.excluded} ${results.excluded === 1 ? 'match' : 'matches'} without price, category or stock filters</a>`;
  } else if (results.correction) {
    const link = searchLink({ ...filters, query: results.correction, page: 1 });
    help = `Did you mean <a href="${h(link)}">${h(results.correction)}</a>?`;
  } else if (filters.scope !== 'all') {
    const link = searchLink({ ...filters, scope: 'all', page: 1 });
    help = `<a href="${h(link)}">Search both part numbers and descriptions</a>`;
  }
  return `<div class="empty-state"><h2 id="results-title">No matching parts</h2><p>${help}</p></div>`;
}

// Mark literal words only. Escape the original text even when the query matches markup.
function highlight(value: string, query: string): string {
  const words = query.match(/[a-z0-9]{2,}/gi);
  if (!words) return h(value);
  const fragments = value.split(new RegExp('(' + words.sort((a, b) => b.length - a.length).join('|') + ')', 'gi'));
  return fragments.map((text, i) => i % 2 ? `<mark>${h(text)}</mark>` : h(text)).join('');
}

function partRow(part: TradePart, filters: Filters): string {
  return `<li class="part-row">
    <div class="part-detail">
      <div class="part-symbol">${icon(part.category)}</div>
      <div>
        <span class="part-code">${highlight(part.partNumber, filters.scope === 'description' ? '' : filters.query)}</span>
        <span class="part-category">${h(part.category)}</span>
        <h3>${highlight(part.description, filters.scope === 'code' ? '' : filters.query)}</h3>
      </div>
    </div>
    <div class="part-stock"><span class="stock ${part.inStock ? 'stock-available' : 'stock-empty'}">${part.inStock ? 'In stock' : 'Out of stock'}</span></div>
    <div class="part-price"><strong>${euros(part.priceCents)}</strong><span>ex VAT</span></div>
  </li>`;
}

function catalogue(data: TradePage): string {
  const { filters, results } = data;
  if (results.error) return '';
  if (!results.parts.length) return noResults(data);
  const { total, page, parts } = results;
  const filtered = filters.query || filters.inStockOnly || filters.category || filters.min || filters.max;
  const offset = (page - 1) * SEARCH_LIMIT;
  const range = total > SEARCH_LIMIT ? `${offset + 1}–${offset + parts.length} of ` : '';
  return `<section class="results" aria-labelledby="results-title">
    <div class="results-heading">
      <h2 id="results-title" tabindex="-1">${filtered ? 'Search results' : 'Parts catalogue'}</h2>
      <p class="muted">${range}${total} ${total === 1 ? 'match' : 'matches'}</p>
    </div>
    <div class="panel catalogue-list">
      <div class="list-columns" aria-hidden="true"><span>Part</span><span>Availability</span><span>Your price</span></div>
      <ul class="part-list">${parts.map(part => partRow(part, filters)).join('')}</ul>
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
  ${searchForm(data.filters, data.results.error)}
  ${catalogue(data)}
  <script src="/search.js" defer></script>`;
}
