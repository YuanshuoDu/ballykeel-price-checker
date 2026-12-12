import { euros, h } from './html.js';
import { tradeContent, type TradePage } from './trade-view.js';
import type { CataloguePreview, PartChange } from './catalogue.js';
import { icon } from './icons.js';
import { discount, TIERS, type Tier } from './pricing.js';

export type SignedIn = { name: string; csrf: string; cartCount?: number; current?: string };
type Customer = { id: string; name: string; email: string; tier: Tier };

export function csrfField(csrf: string): string {
  return `<input type="hidden" name="csrf" value="${h(csrf)}">`;
}

function navigation({ current, cartCount }: SignedIn): string {
  const staff = cartCount === undefined;
  const active = current ?? (staff ? '/staff' : '/trade');
  const link = (href: string, label: string, symbol: Parameters<typeof icon>[0]) =>
    `<a href="${href}"${active === href ? ' aria-current="page"' : ''}>
      ${icon(symbol)}${label}${symbol === 'cart' ? ` <span class="cart-count">${cartCount}</span>` : ''}
    </a>`;
  return `<nav class="portal-nav${staff ? ' staff-nav' : ''}" aria-label="Main">
    ${staff
      ? link('/staff', 'Dashboard', 'grid') + link('/staff/inventory', 'Inventory', 'box') + link('/staff/accounts', 'Accounts', 'user') +
        link('/staff/orders', 'Orders', 'orders') + link('/staff/discounts', 'Discounts', 'tag') +
        link('/staff/coupons', 'Coupons', 'coupon')
      : link('/trade', 'Catalogue', 'grid') + link('/cart', 'Cart', 'cart') + link('/orders', 'Orders', 'orders')}
    ${link('/account', 'My account', 'user')}
  </nav>`;
}

export function page(title: string, content: string, session?: SignedIn, area?: string): string {
  return `<!doctype html>
<html lang="en-IE">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#12272b">
  <title>${h(title)} | Ballykeel Motor Factors</title>
  <link rel="icon" href="/mark.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/styles.css">
  <link rel="stylesheet" href="/portal.css">
  <link rel="stylesheet" href="/checkout.css">
  ${session?.current === '/trade' || session?.current === '/staff/inventory' ? '<script defer src="/part-filters.js"></script>' : ''}
  ${session?.current === '/trade' ? `<link rel="stylesheet" href="/catalogue.css">
  <script defer src="/search.js"></script><script defer src="/quick-add.js"></script>` : ''}
  ${session?.current === '/staff/discounts' ? '<link rel="stylesheet" href="/discounts.css"><script defer src="/discounts.js"></script>' : ''}
  ${session?.current === '/staff/coupons' ? '<link rel="stylesheet" href="/coupons.css">' : ''}
  ${session?.current === '/staff/inventory' ? `<link rel="stylesheet" href="/inventory.css">
  <link rel="stylesheet" href="/inventory-part.css">
  <link rel="stylesheet" href="/part-images.css"><script defer src="/part-images.js"></script>` : ''}
  ${session?.current === '/account' ? '<link rel="stylesheet" href="/addresses.css">' : ''}
  ${session?.cartCount !== undefined ? '<link rel="stylesheet" href="/shopping.css"><script defer src="/shopping.js"></script>' : ''}
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="masthead">
    <div class="shell masthead-inner">
      <a class="brand" href="/">
        <img src="/mark.svg" alt="" width="44" height="44">
        <span><strong>Ballykeel</strong><small>Motor Factors</small></span>
      </a>
      ${session ? navigation(session) : ''}
      ${session ? `<div class="session">
        <span class="session-name">${h(session.name)}</span>
        <form action="/logout" method="post">
          ${csrfField(session.csrf)}
          <button type="submit" class="button button-quiet">${icon('signOut')} Sign out</button>
        </form>
      </div>` : area ? `<span class="masthead-area">${h(area)}</span>` : ''}
    </div>
  </header>
  <main id="main" class="shell" tabindex="-1">${content}</main>
  <footer class="shell footer"><span>Ballykeel Motor Factors</span><span>EUR · Prices exclude VAT unless stated</span></footer>
</body>
</html>`;
}

export function feedback(message: string, kind: 'error' | 'success'): string {
  return `<p class="feedback feedback-${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${h(message)}</p>`;
}

export function loginView({
  error,
  email,
  demo,
  notice,
}: { error?: string; email?: string; demo?: boolean; notice?: string } = {}): string {
  return page('Sign in', `
    <div class="login-layout">
      <section class="login-intro" aria-labelledby="login-intro-title">
        <div class="intro-content">
          <p class="intro-label">Trade portal</p>
          <h1 id="login-intro-title">Trade price <span>checker</span></h1>
          <p>Find parts, check trade prices and order for collection or delivery.</p>
        </div>
      </section>
      <section class="panel login-panel" aria-labelledby="login-title">
        <div>
          <h2 id="login-title">Sign in</h2>
          <p class="muted">Use your garage or staff account.</p>
        </div>
        ${notice ? feedback(notice, 'success') : ''}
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
          <a class="forgot-password" href="/recover">Forgot password?</a>
          <button class="button button-primary" type="submit">Sign in ${icon('arrow')}</button>
        </form>
        <div class="login-links">New to Ballykeel? <a href="/register">Request trade account</a></div>
        <script src="/passwords.js" defer></script>
        ${demo ? `<p class="login-hint">${icon('lock')} Demo logins are in the project README.</p>` : ''}
      </section>
    </div>`, undefined, demo ? 'Demo · Sample data' : 'Trade portal');
}

export function tradeView(data: SignedIn & TradePage): string {
  return page('Trade price checker', tradeContent(data), { ...data, current: '/trade' });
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
  pending = 0,
  submitted = 0,
  low = 0,
  empty = 0,
}: SignedIn & {
  customers: readonly Customer[];
  partCount: number;
  notice?: string;
  error?: string;
  canUndo?: boolean;
  catalogueRevision?: number;
  pending?: number;
  submitted?: number;
  low?: number;
  empty?: number;
}): string {
  return page('Staff dashboard', `
    <div class="page-heading">
      <h1>Staff dashboard</h1>
      <p>Manage the catalogue, inventory, garage accounts, discounts, coupons and orders.</p>
    </div>
    ${notice ? feedback(notice, 'success') : ''}
    ${error ? feedback(error, 'error') : ''}
    <div class="queue-grid">
      <a href="/staff/accounts?status=pending">${icon('user')} <span>Pending account requests</span> <strong>${pending}</strong> ${icon('arrow')}</a>
      <a href="/staff/orders?status=Submitted">${icon('orders')} <span>Orders to prepare</span> <strong>${submitted}</strong> ${icon('arrow')}</a>
      <a href="/staff/inventory?stock=low">${icon('box')} <span>Low stock</span> <strong>${low}</strong> ${icon('arrow')}</a>
      <a href="/staff/inventory?stock=empty">${icon('box')} <span>Out of stock</span> <strong>${empty}</strong> ${icon('arrow')}</a>
    </div>
    <div class="staff-grid">
      <section class="panel staff-panel" aria-labelledby="catalogue-title">
        <div class="section-heading">
          <h2 id="catalogue-title">Parts catalogue</h2>
          <span class="count">${h(partCount)} ${partCount === 1 ? 'part' : 'parts'} live</span>
        </div>
        <p class="muted">Review prices and stock before publishing. Inventory adjustments, orders and cancellations end the undo window.</p>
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
          <div class="upload-actions">
            <button class="button button-primary" type="submit">${icon('upload')} Preview upload</button>
            <a class="sample-link" href="/staff/sample.csv" download>${icon('download')} Download sample CSV</a>
          </div>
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
          <h2 id="customers-title">Active trade accounts</h2>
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

function difference(value: string | number, previous?: string | number): string {
  if (previous === undefined || previous === value) return h(value);
  return `<del><span class="sr-only">Previous </span>${h(previous)}</del>
    <ins><span class="sr-only">Proposed </span>${h(value)}</ins>`;
}

function changeRow({ part, previous, kind }: PartChange): string {
  const labels = { new: 'New', updated: 'Updated', unchanged: 'Unchanged' };
  return `<tr${kind === 'unchanged' ? ' class="unchanged-row"' : ''}>
    <th scope="row">
      <div class="change-line">
        <span class="part-code">${h(part.partNumber)}</span>
        <span class="change-label change-${kind}">${labels[kind]}</span>
      </div>
      ${difference(part.description, previous?.description)}
    </th>
    <td>${difference(euros(part.listPriceCents), previous ? euros(previous.listPriceCents) : undefined)}</td>
    <td>${difference(part.stock, previous?.stock)}</td>
  </tr>`;
}

export function previewView({
  name,
  csrf,
  previewId,
  preview,
  changes,
  filename,
}: SignedIn & { previewId: string; preview: CataloguePreview; changes: PartChange[]; filename: string }): string {
  const tally = { new: 0, updated: 0, unchanged: 0 };
  for (const { kind } of changes) tally[kind]++;
  const pending = tally.new + tally.updated;
  return page('Review catalogue upload', `
    <div class="page-heading">
      <a class="back-link" href="/staff">← Staff dashboard</a>
      <h1>Review catalogue upload</h1>
      <p class="filename">${h(filename)}</p>
    </div>
    <dl class="preview-summary" aria-label="Upload summary">
      <div><dt>New parts</dt><dd>${tally.new}</dd></div>
      <div><dt>Updated parts</dt><dd>${tally.updated}</dd></div>
      <div><dt>Unchanged</dt><dd>${tally.unchanged}</dd></div>
      <div${preview.issues.length ? ' class="needs-review"' : ''}><dt>Rows skipped</dt><dd>${preview.issues.length}</dd></div>
    </dl>
    ${preview.duplicateCount ? `<p class="preview-policy">${preview.duplicateCount} duplicate ${preview.duplicateCount === 1 ? 'row was' : 'rows were'} found. Only the last valid row for each part number is used.</p>` : ''}
    ${preview.issues.length ? `
      <section class="panel preview-panel" aria-labelledby="rejections-title">
        <h2 id="rejections-title">Rows skipped</h2>
        <ul class="issue-list" tabindex="0" aria-label="Skipped rows and reasons">
          ${preview.issues.map((issue) => `<li><strong>Line ${h(issue.line)}</strong><span>${h(issue.message)}</span></li>`).join('')}
        </ul>
      </section>` : ''}
    ${changes.length ? `
      <section class="panel preview-panel" aria-labelledby="preview-title">
        <div class="section-heading">
          <h2 id="preview-title">${previewId ? 'Parts preview' : 'No changes to apply'}</h2>
          ${previewId ? '<span class="muted">Preview expires in 15 minutes</span>' : ''}
        </div>
        <p class="preview-help">${previewId
          ? 'Only new and updated parts will be published. Crossed-out values are the current details.'
          : 'All valid rows match the live catalogue. Any previous undo is still available.'}</p>
        ${previewId && tally.unchanged ? `<label class="check-option"><input type="checkbox" id="hide-unchanged"> Hide unchanged parts</label>` : ''}
        <div class="table-wrap" role="region" aria-labelledby="preview-title" tabindex="0">
          <table aria-label="Catalogue comparison">
            <thead><tr><th scope="col">Part</th><th scope="col">List price <span class="table-extra">ex VAT</span></th><th scope="col">Stock</th></tr></thead>
            <tbody>${changes.map(changeRow).join('')}</tbody>
          </table>
        </div>
      </section>` : `<div class="empty-state"><h2>No valid parts to apply</h2><p>Check that your file includes data rows and correct any errors before uploading again.</p></div>`}
    <div class="preview-actions">
      ${previewId ? `<form method="post" action="/staff/import">
        ${csrfField(csrf)}
        <input type="hidden" name="previewId" value="${h(previewId)}">
        <button class="button button-primary" type="submit">Apply catalogue (${pending})</button>
        <button class="button button-secondary" type="submit" formaction="/staff/cancel">Cancel upload</button>
      </form>` : '<a class="button button-secondary" href="/staff">Back to dashboard</a>'}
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
