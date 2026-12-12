import { isDemoAccount, type AccountStatus } from './accounts.js';
import { h } from './html.js';
import { icon } from './icons.js';
import { discount, type Tier } from './pricing.js';
import { csrfField, feedback, page, type SignedIn } from './views.js';

export type AccountRow = {
  id: string;
  name: string;
  email: string;
  tier: Tier;
  status: AccountStatus;
  version: number;
};

const statusLabels = { pending: 'Pending', active: 'Active', suspended: 'Suspended' };
const passwordScript = '<script src="/passwords.js" defer></script>';

function passwordField(name: string, label: string): string {
  const current = name === 'current';
  return `<div class="field">
    <label for="${name}">${label}</label>
    <input id="${name}" name="${name}" type="password" maxlength="128" ${current ? '' : 'minlength="12"'}
      autocomplete="${current ? 'current-password' : 'new-password'}" required>
  </div>`;
}

export function registerView(name = '', email = '', error?: string): string {
  return page('Request trade account', `
    <section class="panel request-panel">
      <a class="back-link" href="/">← Back to sign in</a>
      <h1>Request trade account</h1>
      <p class="muted">Staff review every garage before it can see prices or place orders. New accounts start at Bronze.</p>
      <p class="demo-note">Shared demo. Use a fictional garage and a test email address. Choose a password you do not use elsewhere.</p>
      ${error ? feedback(error, 'error') : ''}
      <form class="stack" action="/register" method="post">
        <div class="field">
          <label for="name">Garage name</label>
          <input id="name" name="name" autocomplete="organization" value="${h(name)}" minlength="2" maxlength="100" required>
        </div>
        <div class="field">
          <label for="email">Email address</label>
          <input type="email" id="email" name="email" autocomplete="username" value="${h(email)}" maxlength="254" required>
        </div>
        ${passwordField('password', 'Password')}
        <p class="help password-help">Use 12 to 128 characters.</p>
        ${passwordField('confirm', 'Confirm password')}
        <button class="button button-primary" type="submit">Request account ${icon('arrow')}</button>
      </form>
    </section>
    ${passwordScript}`, undefined, 'Demo · Sample data');
}

export function recoverView(email = '', error?: string): string {
  return page('Reset password', `
    <section class="panel request-panel">
      <a class="back-link" href="/">← Back to sign in</a>
      <h1>Reset password</h1>
      <p class="muted">Enter the one-time code you saved in My account. This demo does not send recovery emails.</p>
      ${error ? feedback(error, 'error') : ''}
      <form class="stack" action="/recover" method="post">
        <div class="field">
          <label for="email">Email address</label>
          <input type="email" name="email" id="email" value="${h(email)}" maxlength="254" autocomplete="username" required>
        </div>
        <div class="field">
          <label for="code">Recovery code</label>
          <input id="code" name="code" type="text" autocomplete="off" spellcheck="false" maxlength="100" required>
        </div>
        ${passwordField('password', 'New password')}
        <p class="help password-help">Use 12 to 128 characters.</p>
        ${passwordField('confirm', 'Confirm new password')}
        <button class="button button-primary" type="submit">Reset password</button>
      </form>
    </section>
    ${passwordScript}`, undefined, 'Demo · Sample data');
}

export function codeView(user: SignedIn, code: string): string {
  return page('Save your recovery code', `
    <section class="panel request-panel">
      <h1>Save your recovery code</h1>
      <p>Store this code privately. It can reset your password once within the next 90 days. You will not be able to view it again.</p>
      <code id="recovery-code">${h(code)}</code>
      <a class="button button-primary" href="/account">Back to my account</a>
    </section>`, user);
}

export function profileView(user: SignedIn, profile: {
  id: string; email: string; tier: Tier | null; sessions: number;
}, message: { notice?: string; error?: string }): string {
  const { id, email, tier, sessions } = profile;
  const demo = isDemoAccount(id);
  return page('My account', `
    <div class="page-heading"><h1>My account</h1><p>Review your access and manage signed-in devices.</p></div>
    ${message.notice ? feedback(message.notice, 'success') : ''}
    ${message.error ? feedback(message.error, 'error') : ''}
    <div class="portal-grid">
      <section class="panel portal-panel">
        <h2>${h(user.name)}</h2>
        <dl class="facts">
          <div><dt>Email address</dt><dd>${h(email)}</dd></div>
          <div><dt>Access</dt><dd>${tier ? 'Trade customer' : 'Ballykeel staff'}</dd></div>
          ${tier ? `<div><dt>Price level</dt><dd>${tier} · ${discount[tier]}% off</dd></div>` : ''}
          <div><dt>Active sessions</dt><dd>${sessions}</dd></div>
        </dl>
        ${tier ? '<a class="button button-secondary" href="/account/addresses">Address book ' + icon('pin') + '</a>' : ''}
        ${demo ? '' : `<form action="/account/sessions" method="post">
          ${csrfField(user.csrf)}
          <button type="submit" class="button button-secondary"${sessions > 1 ? '' : ' disabled'}>Sign out other sessions</button>
        </form>`}
      </section>
      <section class="panel portal-panel">
        <h2>${icon('lock')} Password</h2>
        ${demo ? `<p class="muted">This shared demo account has a fixed password.</p>
          <p class="muted">Sign out to request a separate trade account with your own password.</p>` : `
          <p class="muted">Use 12 to 128 characters. Changing your password signs you out on all devices.</p>
          <form action="/account/password" method="post" class="stack">
            ${csrfField(user.csrf)}
            ${passwordField('current', 'Current password')}
            ${passwordField('password', 'New password')}
            ${passwordField('confirm', 'Confirm new password')}
            <button type="submit" class="button button-primary">Change password</button>
          </form>
          ${passwordScript}`}
      </section>
    </div>
    ${demo ? '' : `<section class="panel portal-panel recovery-panel">
      <h2>Account recovery</h2>
      <p class="muted">Save a one-time recovery code in case you forget your password. A new code replaces the old one.
        Codes expire after 90 days or when your password or access changes.</p>
      <form class="stack" action="/account/recovery" method="post">
        ${csrfField(user.csrf)}
        <div class="field">
          <label for="identity">Password to confirm identity</label>
          <input id="identity" name="current" type="password" maxlength="128" autocomplete="current-password" required>
        </div>
        <button type="submit" class="button button-secondary">Create recovery code</button>
      </form>
    </section>`}`, user);
}

function accountRow(account: AccountRow, csrf: string, filter: string): string {
  const { id, name, email, tier, status } = account;
  const button = (action: string, label: string, kind: string) =>
    `<button type="submit" class="button button-${kind}" name="action" value="${action}">${label}</button>`;
  return `<li class="account-row">
    <div class="account-name"><strong>${h(name)}</strong><span>${h(email)}</span></div>
    <span class="state state-${status}">${statusLabels[status]}</span>
    <span class="tier tier-${tier.toLowerCase()}">${tier}</span>
    ${isDemoAccount(id) ? '<span class="muted">Shared demo</span>' : `
      <form method="post" class="row-actions" action="/staff/accounts/${h(id)}${h(filter)}">
        ${csrfField(csrf)}
        <input type="hidden" name="version" value="${account.version}">
        ${status === 'pending'
          ? button('approve', 'Approve', 'primary') + button('reject', 'Reject', 'danger')
          : status === 'active' ? button('suspend', 'Suspend', 'danger') : button('restore', 'Restore', 'secondary')}
      </form>`}
  </li>`;
}

export function accountsView(user: SignedIn, data: {
  accounts: AccountRow[]; status: string; query: string; currentPage: number; pages: number; notice?: string; error?: string;
}): string {
  const { accounts, status, query, currentPage, pages, notice, error } = data;
  const filter = (number: number) => {
    const params = new URLSearchParams({ status, q: query });
    if (number > 1) params.set('page', String(number));
    return '?' + params;
  };
  const currentFilter = filter(currentPage);
  return page('Trade accounts', `
    <div class="page-heading">
      <h1>Trade accounts</h1>
      <p>Verify the garage before approval. Rejecting a request deletes it. Suspending an account signs it out immediately.</p>
    </div>
    ${notice ? feedback(notice, 'success') : ''}
    ${error ? feedback(error, 'error') : ''}
    <section class="panel portal-panel">
      <form method="get" action="/staff/accounts" class="account-filter">
        <div class="field"><label for="q">Garage name or email</label>
          <input id="q" type="search" name="q" maxlength="100" value="${h(query)}"></div>
        <div class="field"><label for="status">Status</label>
          <select id="status" name="status"><option value="">All statuses</option>
            ${Object.entries(statusLabels).map(([v, label]) => `<option value="${v}"${status === v ? ' selected' : ''}>${label}</option>`).join('')}
          </select></div>
        <button class="button button-primary" type="submit">Filter accounts</button>
        <a href="/staff/accounts">Clear</a>
      </form>
      ${accounts.length ? `<ul class="portal-list">${accounts.map(row => accountRow(row, user.csrf, currentFilter)).join('')}</ul>`
        : '<p class="empty-state">No accounts match these filters.</p>'}
      ${pages > 1 ? `<nav class="pagination" aria-label="Account pages">
        ${currentPage > 1 ? `<a href="/staff/accounts${h(filter(currentPage - 1))}" rel="prev">Previous page</a>` : ''}
        <span>Page ${currentPage} of ${pages}</span>
        ${currentPage < pages ? `<a href="/staff/accounts${h(filter(currentPage + 1))}" rel="next">Next page</a>` : ''}
      </nav>` : ''}
      <a class="back-link" href="/staff#customers-title">Manage active price levels →</a>
    </section>`, user);
}
