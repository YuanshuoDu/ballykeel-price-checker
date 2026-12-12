import type { CataloguePreview } from './catalogue.js';
import { discount, TIERS, type Tier } from './pricing.js';

type SignedIn = { name: string; csrf: string };
type TradeResult = {
  partNumber: string;
  description: string;
  priceCents: number;
  inStock: boolean;
};
type Customer = { id: string; name: string; email: string; tier: Tier };

const currency = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });

function h(value: string | number): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function euros(cents: number): string {
  return currency.format(cents / 100);
}

function csrfField(csrf: string): string {
  return `<input type="hidden" name="csrf" value="${h(csrf)}">`;
}

function page(title: string, content: string, session?: SignedIn, area?: string): string {
  return `<!doctype html>
<html lang="en-IE">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#12272b">
  <title>${h(title)} | Ballykeel Motor Factors</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="masthead">
    <div class="shell masthead-inner">
      <a class="brand" href="/">
        <span class="brand-mark" aria-hidden="true">B</span>
        <span><strong>Ballykeel</strong><small>Motor Factors</small></span>
      </a>
      ${session ? `<div class="session">
        <span class="session-name">${h(session.name)}</span>
        <form action="/logout" method="post">
          ${csrfField(session.csrf)}
          <button type="submit" class="button button-quiet">Sign out</button>
        </form>
      </div>` : area ? `<span class="masthead-area">${h(area)}</span>` : ''}
    </div>
  </header>
  <main id="main" class="shell" tabindex="-1">${content}</main>
  <footer class="shell footer">Ballykeel Motor Factors <span aria-hidden="true">·</span> Trade price checker</footer>
</body>
</html>`;
}

function feedback(message: string, kind: 'error' | 'success'): string {
  return `<p class="feedback feedback-${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${h(message)}</p>`;
}

export function loginView({
  error,
  email,
  demo,
}: { error?: string; email?: string; demo?: boolean } = {}): string {
  return page('Sign in', `
    <div class="login-layout">
      <section class="login-intro" aria-labelledby="login-intro-title">
        <div class="intro-content">
          ${demo ? '<p class="demo-label">Demo · Sample data</p>' : ''}
          <h1 id="login-intro-title">Trade price <span>checker</span></h1>
          <p>Look up parts, check availability and see the prices for your trade account.</p>
        </div>
      </section>
      <section class="panel login-panel" aria-labelledby="login-title">
        <div>
          <h2 id="login-title">Sign in</h2>
          <p class="muted">${demo ? 'Find the demo logins in the project README.' : 'Use your Ballykeel account details.'}</p>
        </div>
        ${error ? feedback(error, 'error') : ''}
        <form class="stack" action="/login" method="post">
          <div class="field">
            <label for="email">Email address</label>
            <input id="email" name="email" type="email" autocomplete="username" value="${h(email ?? '')}" maxlength="254" required>
          </div>
          <div class="field">
            <label for="password">Password</label>
            <input id="password" name="password" type="password" autocomplete="current-password" maxlength="128" required>
          </div>
          <button class="button button-primary" type="submit">Sign in</button>
        </form>
      </section>
    </div>`, undefined, 'Trade portal');
}

export function tradeView({
  name,
  tier,
  csrf,
  query,
  results,
  hasMore,
}: SignedIn & { tier: Tier; query: string; results: readonly TradeResult[]; hasMore?: boolean }): string {
  const searchResults = results.length ? `
    <div class="results-heading">
      <h2 id="results-title">Search results</h2>
      <p class="muted">${hasMore ? `Showing the first ${results.length} matches. Refine your search to see other parts.` : `${results.length} ${results.length === 1 ? 'match' : 'matches'}`}</p>
    </div>
    <ul class="part-list">
      ${results.map((part) => `<li class="part-row">
        <div class="part-detail">
          <span class="part-code">${h(part.partNumber)}</span>
          <h3>${h(part.description)}</h3>
        </div>
        <div class="part-stock"><span class="stock ${part.inStock ? 'stock-available' : 'stock-empty'}">${part.inStock ? 'In stock' : 'Out of stock'}</span></div>
        <div class="part-price">
          <strong>${euros(part.priceCents)}</strong>
          <span>ex VAT</span>
        </div>
      </li>`).join('')}
    </ul>` : query ? `
    <div class="empty-state">
      <h2 id="results-title">No matching parts</h2>
      <p>Try a shorter description or check the part number and search again.</p>
    </div>` : '';

  return page('Trade price checker', `
    <div class="page-heading heading-with-detail">
      <div>
        <h1>Trade price checker</h1>
        <p>Prices include the ${h(tier)} discount for ${h(name)} and exclude VAT.</p>
      </div>
      <div class="account-tier">
        <span>Price level</span>
        <strong class="tier tier-${h(tier.toLowerCase())}">${h(tier)}</strong>
      </div>
    </div>
    <section class="panel search-panel" aria-label="Find a part">
      <form class="search-form" action="/trade" method="get" role="search">
        <div class="field">
          <label for="parts-search">Part number or description</label>
          <input id="parts-search" name="q" type="search" value="${h(query)}" placeholder="e.g. BRK-1042 or brake pads" maxlength="100" enterkeyhint="search" required>
        </div>
        <button class="button button-primary" type="submit">Search</button>
      </form>
    </section>
    ${searchResults ? `<section class="results" aria-labelledby="results-title">${searchResults}</section>` : ''}
  `, { name, csrf });
}

export function staffView({
  name,
  csrf,
  customers,
  partCount,
  notice,
  error,
  canUndo,
  catalogueRevision,
}: SignedIn & {
  customers: readonly Customer[];
  partCount: number;
  notice?: string;
  error?: string;
  canUndo?: boolean;
  catalogueRevision?: number;
}): string {
  return page('Staff dashboard', `
    <div class="page-heading">
      <h1>Staff dashboard</h1>
      <p>Manage the parts catalogue and trade price levels.</p>
    </div>
    ${notice ? feedback(notice, 'success') : ''}
    ${error ? feedback(error, 'error') : ''}
    <div class="staff-grid">
      <section class="panel staff-panel" aria-labelledby="catalogue-title">
        <div class="section-heading">
          <h2 id="catalogue-title">Parts catalogue</h2>
          <span class="count">${h(partCount)} ${partCount === 1 ? 'part' : 'parts'} live</span>
        </div>
        <p class="muted">Preview a CSV and check any skipped rows before applying changes.</p>
        <form action="/staff/preview" method="post" enctype="multipart/form-data" class="stack">
          ${csrfField(csrf)}
          <div class="field">
            <label for="catalogue">Catalogue CSV</label>
            <div class="file-picker">
              <span aria-hidden="true">Choose file</span>
              <input id="catalogue" name="catalogue" type="file" accept=".csv,text/csv" aria-describedby="catalogue-columns" required>
              <span class="file-empty" aria-hidden="true">No file selected</span>
            </div>
            <div class="help" id="catalogue-columns">
              UTF-8 CSV · Up to 500 rows and 128 KB<br>
              Columns <code>part_number</code>, <code>description</code>, <code>list_price</code>, <code>stock</code>
            </div>
          </div>
          <button class="button button-primary" type="submit">Preview upload</button>
        </form>
        ${canUndo && catalogueRevision !== undefined ? `<details class="undo">
          <summary>Undo last upload</summary>
          <form action="/staff/undo" method="post">
            ${csrfField(csrf)}
            <input type="hidden" name="revision" value="${h(catalogueRevision)}">
            <p id="undo-effect">This removes parts added by the last upload and restores previous descriptions, prices and stock. You cannot redo this action.</p>
            <button type="submit" class="button button-secondary" aria-describedby="undo-effect">Confirm undo</button>
          </form>
        </details>` : ''}
      </section>
      <section class="panel staff-panel" aria-labelledby="customers-title">
        <div class="section-heading">
          <h2 id="customers-title">Trade accounts</h2>
          <span class="count">${h(customers.length)} ${customers.length === 1 ? 'account' : 'accounts'}</span>
        </div>
        <p class="muted">${TIERS.map((tier) => `${tier} ${discount[tier]}%`).join(' · ')} off list price.</p>
        ${customers.length ? `<ul class="customer-list">
          ${customers.map((customer) => `
            <li class="customer-row">
              <div class="customer-name">
                <strong>${h(customer.name)}</strong>
                <span>${h(customer.email)}</span>
              </div>
              <form class="tier-form" action="/staff/customers/${h(encodeURIComponent(customer.id))}/tier" method="post">
                ${csrfField(csrf)}
                <input type="hidden" name="previousTier" value="${h(customer.tier)}">
                <label class="sr-only" for="tier-${h(encodeURIComponent(customer.id))}">Price level for ${h(customer.name)}</label>
                <select id="tier-${h(encodeURIComponent(customer.id))}" name="tier">
                  ${TIERS.map((tier) => `<option value="${tier}"${customer.tier === tier ? ' selected' : ''}>${tier}</option>`).join('')}
                </select>
                <button class="button button-secondary" type="submit">Save level</button>
              </form>
            </li>
          `).join('')}
        </ul>` : '<p>No trade accounts configured.</p>'}
      </section>
    </div>`, { name, csrf });
}

export function previewView({
  name,
  csrf,
  previewId,
  preview,
  filename,
}: SignedIn & { previewId: string; preview: CataloguePreview; filename?: string }): string {
  return page('Review catalogue upload', `
    <div class="page-heading">
      <a class="back-link" href="/staff">← Staff dashboard</a>
      <h1>Review catalogue upload</h1>
      ${filename ? `<p class="filename">${h(filename)}</p>` : ''}
    </div>
    <dl class="preview-summary" aria-label="Upload summary">
      <div><dt>Parts to apply</dt><dd>${h(preview.parts.length)}</dd></div>
      <div${preview.issues.length ? ' class="needs-review"' : ''}><dt>Rows skipped</dt><dd>${h(preview.issues.length)}</dd></div>
      <div${preview.duplicateCount ? ' class="needs-review"' : ''}><dt>Duplicate rows</dt><dd>${h(preview.duplicateCount)}</dd></div>
    </dl>
    ${preview.parts.length ? `<p class="preview-policy">Matching part numbers will be updated. Other parts stay in the catalogue.${preview.duplicateCount ? ' For each duplicate, the last valid row wins.' : ''}</p>` : ''}
    ${preview.issues.length ? `
      <section class="panel preview-panel" aria-labelledby="rejections-title">
        <h2 id="rejections-title">Rows skipped</h2>
        <ul class="issue-list" tabindex="0" aria-label="Skipped rows and reasons">
          ${preview.issues.map((issue) => `<li><strong>Line ${h(issue.line)}</strong><span>${h(issue.message)}</span></li>`).join('')}
        </ul>
      </section>` : ''}
    ${preview.parts.length ? `
      <section class="panel preview-panel" aria-labelledby="preview-title">
        <div class="section-heading">
          <h2 id="preview-title">Parts preview</h2>
          <span class="muted">Preview expires in 15 minutes</span>
        </div>
        <div class="table-wrap" role="region" aria-labelledby="preview-title" tabindex="0">
          <table aria-label="Parts to apply">
            <thead><tr><th scope="col">Part</th><th scope="col">List price <span class="table-extra">ex VAT</span></th><th scope="col">Stock</th></tr></thead>
            <tbody>${preview.parts.map((part) => `
              <tr>
                <th scope="row"><span class="part-code">${h(part.partNumber)}</span>${h(part.description)}</th>
                <td>${euros(part.listPriceCents)}</td>
                <td>${h(part.stock)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>` : `<div class="empty-state"><h2>No valid parts to apply</h2><p>Correct the skipped rows in your file and preview it again.</p></div>`}
    <div class="preview-actions">
      ${preview.parts.length ? `<form method="post" action="/staff/import">
        ${csrfField(csrf)}
        <input type="hidden" name="previewId" value="${h(previewId)}">
        <button class="button button-primary" type="submit">Apply catalogue</button>
      </form>` : ''}
      <a class="button button-secondary" href="/staff">Cancel upload</a>
    </div>`, { name, csrf });
}

export function errorView({
  status,
  title,
  message,
  backHref,
}: { status: number; title: string; message: string; backHref?: string }): string {
  const safeBackHref = backHref?.startsWith('/') && !backHref.startsWith('//') && !backHref.includes('\\') ? backHref : '/';
  return page(title, `
    <section class="panel error-page">
      <p class="muted">Error ${h(status)}</p>
      <h1>${h(title)}</h1>
      <p>${h(message)}</p>
      <a class="button button-primary" href="${h(safeBackHref)}">Go back</a>
    </section>`);
}
