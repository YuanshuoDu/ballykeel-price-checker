import type { Session } from './auth.js';
import { CouponError, createCoupon, listCoupons, setCouponActive, type Coupon } from './coupons.js';
import type { Database } from './database.js';
import { euros, h } from './html.js';
import { field, page, redirect, RequestError } from './http.js';
import { csrfField, feedback, page as layout, type SignedIn } from './views.js';

const PATH = '/staff/coupons';
const DAY_SECONDS = 86_400;
const dateLabel = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeZone: 'UTC' });

type Fields = {
  code: string;
  kind: string;
  amount: string;
  minSpend: string;
  expiresDate: string;
  usageLimit: string;
};

function readFields(form?: FormData): Fields {
  if (!form) return { code: '', kind: 'percent', amount: '', minSpend: '', expiresDate: '', usageLimit: '' };
  return {
    code: field(form, 'code').trim().slice(0, 100),
    kind: field(form, 'kind').trim(),
    amount: field(form, 'amount').trim().slice(0, 100),
    minSpend: field(form, 'minSpend').trim().slice(0, 100),
    expiresDate: field(form, 'expiresDate').trim().slice(0, 100),
    usageLimit: field(form, 'usageLimit').trim().slice(0, 100),
  };
}

function cents(input: string): number | undefined {
  if (!/^(?:\d{1,6}(?:\.\d{1,2})?|\.\d{1,2})$/.test(input)) return undefined;
  const [whole, fraction = ''] = input.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function whole(input: string): number {
  return /^\d{1,16}$/.test(input) ? Number(input) : NaN;
}

function expiry(input: string): number | null {
  if (!input) return null;
  const midnight = /^\d{4}-\d{2}-\d{2}$/.test(input) ? Date.parse(input + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== input) {
    throw new CouponError(422, 'Enter a valid expiry date or leave the field blank.');
  }
  return midnight / 1000 + DAY_SECONDS;
}

async function createFromForm(db: Database, staffId: string, values: Fields) {
  if (values.kind !== 'percent' && values.kind !== 'fixed') {
    throw new CouponError(422, 'Choose a discount type.');
  }
  const amount = values.kind === 'percent' ? whole(values.amount) : cents(values.amount);
  if (amount === undefined) throw new CouponError(422, 'Enter a euro amount with up to two decimal places.');
  const minCents = values.minSpend ? cents(values.minSpend) : 0;
  if (minCents === undefined) throw new CouponError(422, 'Enter the minimum spend in euros with up to two decimal places.');
  await createCoupon(db, staffId, {
    code: values.code,
    kind: values.kind,
    amount,
    minCents,
    expiresAt: expiry(values.expiresDate),
    usageLimit: values.usageLimit ? whole(values.usageLimit) : null,
  });
}

function state(coupon: Coupon, now: number): [string, string] {
  if (!coupon.active) return ['Paused', 'suspended'];
  if (coupon.expiresAt !== null && coupon.expiresAt <= now) return ['Expired', 'pending'];
  if (coupon.usageLimit !== null && coupon.used >= coupon.usageLimit) return ['Limit reached', 'pending'];
  return ['Active', 'active'];
}

function validThrough(expiresAt: number | null): string {
  if (expiresAt === null) return 'No expiry';
  const validDay = new Date((expiresAt - 1) * 1000);
  return `Valid through <time datetime="${validDay.toISOString().slice(0, 10)}">${h(dateLabel.format(validDay))}</time> UTC`;
}

function ruleRow(coupon: Coupon, csrf: string, now: number): string {
  const [label, tone] = state(coupon, now);
  const discount = coupon.kind === 'percent' ? coupon.amount + '%' : euros(coupon.amount);
  const minimum = coupon.minCents ? `${euros(coupon.minCents)} minimum ex VAT` : 'No minimum spend';
  const usage = coupon.usageLimit === null ? `${coupon.used} used` : `${coupon.used} of ${coupon.usageLimit} used`;
  return `<li class="coupon-rule-row">
    <div class="coupon-rule-main">
      <div class="coupon-rule-heading">
        <strong class="part-code">${h(coupon.code)}</strong>
        <span class="state state-${tone}">${label}</span>
      </div>
      <strong>${h(discount)} off</strong>
      <span class="muted">${h(minimum)}</span>
    </div>
    <div class="coupon-rule-usage">
      <strong>${h(usage)}</strong>
      <span class="muted">${validThrough(coupon.expiresAt)}</span>
      ${coupon.usageLimit === null ? '<span class="muted">No total limit</span>' : ''}
    </div>
    <form method="post" action="${PATH}">
      ${csrfField(csrf)}
      <input type="hidden" name="code" value="${h(coupon.code)}">
      <input type="hidden" name="version" value="${coupon.version}">
      <button class="button button-secondary" type="submit" name="action" value="${coupon.active ? 'pause' : 'enable'}">
        ${coupon.active ? 'Pause' : 'Enable'}
      </button>
    </form>
  </li>`;
}

function adminView(user: SignedIn, coupons: Coupon[], values: Fields, error?: string, notice?: string) {
  const now = new Date();
  return layout('Coupons', `
    <div class="coupon-admin">
      <div class="page-heading"><h1>Coupons</h1>
        <p>Coupons apply after trade pricing and part discounts. Each garage can redeem a coupon once per account.</p>
      </div>
      ${error ? feedback(error, 'error') : ''}
      ${notice ? feedback(notice, 'success') : ''}
      <div class="coupon-admin-grid">
        <section class="panel portal-panel" aria-labelledby="create-coupon">
          <h2 id="create-coupon">New coupon</h2>
          <form method="post" action="${PATH}" class="stack coupon-create">
            ${csrfField(user.csrf)}
            <input type="hidden" name="action" value="create">
            <div class="field">
              <label for="coupon-code">Coupon code</label>
              <input id="coupon-code" name="code" type="text" maxlength="32" autocomplete="off"
                pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,31}" value="${h(values.code)}" required>
            </div>
            <div class="coupon-form-pair">
              <div class="field">
                <label for="coupon-kind">Discount type</label>
                <select id="coupon-kind" name="kind">
                  <option value="percent"${values.kind === 'percent' ? ' selected' : ''}>Percentage</option>
                  <option value="fixed"${values.kind === 'fixed' ? ' selected' : ''}>Fixed amount</option>
                </select>
              </div>
              <div class="field">
                <label for="coupon-amount">Discount amount</label>
                <input id="coupon-amount" name="amount" type="text" inputmode="decimal"
                  aria-describedby="coupon-amount-help" maxlength="9" value="${h(values.amount)}" required>
              </div>
              <p class="help" id="coupon-amount-help">Enter a whole percentage or a euro amount, such as 5.00.</p>
            </div>
            <div class="coupon-form-pair">
              <div class="field">
                <label for="coupon-minimum">Minimum spend (€ ex VAT)</label>
                <input id="coupon-minimum" name="minSpend" type="text" inputmode="decimal" maxlength="9"
                  value="${h(values.minSpend)}" aria-describedby="coupon-conditions-help">
              </div>
              <div class="field">
                <label for="coupon-limit">Total redemption limit</label>
                <input id="coupon-limit" name="usageLimit" type="number" inputmode="numeric" min="1" step="1"
                  value="${h(values.usageLimit)}" aria-describedby="coupon-conditions-help">
              </div>
              <p class="help" id="coupon-conditions-help">Leave either field blank to omit that limit.</p>
            </div>
            <div class="field">
              <label for="coupon-expiry">Expiry date (UTC)</label>
              <input id="coupon-expiry" name="expiresDate" type="date" min="${now.toISOString().slice(0, 10)}"
                max="9999-12-31" value="${h(values.expiresDate)}" aria-describedby="coupon-expiry-help">
              <p class="help" id="coupon-expiry-help">Optional. The coupon stays valid through this date.</p>
            </div>
            <button type="submit" class="button button-primary">Create coupon</button>
          </form>
        </section>
        <section class="panel portal-panel" aria-labelledby="coupon-list">
          <h2 id="coupon-list">Coupon list</h2>
          ${coupons.length ? `<ul class="portal-list coupon-rules">
            ${coupons.map(coupon => ruleRow(coupon, user.csrf, Math.floor(now.getTime() / 1000))).join('')}
          </ul>` : '<p class="muted">No coupons have been created.</p>'}
        </section>
      </div>
    </div>`, user);
}

export async function couponAdmin(db: Database, session: Session, url: URL, form?: FormData): Promise<Response> {
  if (session.user.role !== 'staff') throw new RequestError(403, 'Only staff can manage coupons.');
  const { id, name } = session.user;
  const user: SignedIn = { name, csrf: session.csrf, current: PATH };
  const action = form ? field(form, 'action') : '';
  const values = readFields(action === 'create' ? form : undefined);
  let issue: CouponError | undefined;

  if (form) {
    try {
      if (action === 'create') {
        await createFromForm(db, id, values);
        return redirect(PATH + '?notice=created');
      }
      if (action === 'pause' || action === 'enable') {
        const code = field(form, 'code');
        await setCouponActive(db, id, code, whole(field(form, 'version')), action === 'enable');
        return redirect(PATH + (action === 'pause' ? '?notice=paused' : '?notice=enabled'));
      }
      throw new CouponError(422, 'Choose a coupon action and try again.');
    } catch (error) {
      if (!(error instanceof CouponError)) throw error;
      if (error.status === 403) throw new RequestError(403, error.message);
      issue = error;
    }
  }

  const messages = new Map([
    ['created', 'Coupon created.'], ['paused', 'Coupon paused.'], ['enabled', 'Coupon enabled.'],
  ]);
  const notice = issue ? undefined : messages.get(url.searchParams.get('notice') ?? '');
  const coupons = await listCoupons(db, id);
  return page(adminView(user, coupons, values, issue?.message, notice), issue?.status ?? 200);
}
