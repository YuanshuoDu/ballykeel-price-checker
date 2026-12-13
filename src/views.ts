import { h } from './html.js';
import { tradeContent, type TradePage } from './trade-view.js';
import { uploadPicker } from './upload-picker.js';
import type { UploadSummary } from './upload-history.js';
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
  ${session?.current === '/staff' ? '<link rel="stylesheet" href="/upload-picker.css"><script defer src="/upload-picker.js"></script>' : ''}
  ${session?.current === '/staff' || session?.current === '/staff/uploads' ? '<link rel="stylesheet" href="/uploads.css"><script defer src="/uploads.js"></script>' : ''}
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
  latest,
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
  latest?: UploadSummary;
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
        <p class="muted">Preview prices and available stock before publishing. Parts missing from the file stay unchanged.</p>
        ${uploadPicker(csrf)}
        <div class="upload-recent">
          <a href="/staff/uploads">${icon('orders')} Upload history ${icon('arrow')}</a>
          ${latest ? `<span>Latest · <a href="/staff/uploads/${latest.revision}">${h(latest.filename)}</a></span>
            <small>${latest.added} new · ${latest.updated} updated · ${latest.undoneAt ? 'Undone' : latest.canUndo ? 'Undo available' : 'Review corrections'}</small>` : ''}
        </div>
        ${canUndo && catalogueRevision !== undefined ? undoForm(csrf, catalogueRevision, latest?.revision === catalogueRevision ? latest : undefined) : ''}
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
    </div>`, { name, csrf, current: '/staff' });
}

export function undoForm(csrf: string, revision: number, entry?: UploadSummary): string {
  return `<details class="undo">
    <summary>Undo last upload</summary>
    <form action="/staff/undo" method="post">
      ${csrfField(csrf)}
      <input type="hidden" name="revision" value="${revision}">
      ${entry ? `<p><strong>${h(entry.filename)}</strong><br>Remove ${entry.added} new · Restore ${entry.updated} updated</p>` : ''}
      <p id="undo-effect">Restore previous descriptions, prices and stock. New parts will be removed from the catalogue and carts. You cannot redo this action.</p>
      <button type="submit" class="button button-secondary" aria-describedby="undo-effect">Confirm undo</button>
    </form>
  </details>`;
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
