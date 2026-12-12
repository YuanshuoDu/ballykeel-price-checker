import type { Session } from './auth.js';
import type { Database } from './database.js';
import {
  DiscountError, discountStatus, getDiscountPart, listDiscountParts, normalizeDiscountPart,
  saveDiscount, setDiscountActive, type DiscountPage, type DiscountPart, type PartDiscount,
} from './discounts.js';
import { euros, h } from './html.js';
import { field, page, redirect, RequestError } from './http.js';
import { salePriceCents, TIERS, tradePriceCents } from './pricing.js';
import { csrfField, feedback, page as layout, type SignedIn } from './views.js';

const PATH = '/staff/discounts';
const DAY_SECONDS = 86_400;
const dateLabel = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeZone: 'UTC' });
const notices = new Map([
  ['saved', 'Discount saved.'], ['paused', 'Discount paused.'], ['resumed', 'Discount resumed.'],
]);

type Filters = { query: string; part: string; page: number; savedPage: number };
type Editor = { percent: string; start: string; end: string };
const tone = { Paused: 'suspended', Scheduled: 'pending', Expired: 'collected', Active: 'active' };

function getFilters(params: URLSearchParams): Filters {
  return {
    query: (params.get('q') ?? '').trim().slice(0, 100),
    part: normalizeDiscountPart(params.get('part') ?? ''),
    page: Number(params.get('page')),
    savedPage: Number(params.get('savedPage')),
  };
}

function urlFor(filters: Filters, overrides: Partial<Filters> = {}): string {
  const { query, part, page, savedPage } = { ...filters, ...overrides };
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (part) params.set('part', part);
  if (page > 1) params.set('page', String(page));
  if (savedPage > 1) params.set('savedPage', String(savedPage));
  const queryString = params.toString();
  return queryString ? PATH + '?' + queryString : PATH;
}

function utcDate(value: string, isEnd = false): number | null {
  if (!value) return null;
  const instant = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value) {
    throw new DiscountError(422, 'Enter a valid calendar date or leave the field blank.');
  }
  return instant / 1000 + (isEnd ? DAY_SECONDS : 0);
}

function formDate(seconds: number | null, end = false) {
  return seconds === null ? '' : new Date((seconds - Number(end)) * 1000).toISOString().slice(0, 10);
}

function readEditor(form: FormData): Editor {
  return {
    percent: field(form, 'percent').trim().slice(0, 20),
    start: field(form, 'startDate').trim().slice(0, 30),
    end: field(form, 'endDate').trim().slice(0, 30),
  };
}

function statusBadge(discount: PartDiscount, now: number) {
  const status = discountStatus(discount, now);
  return `<span class="state state-${tone[status]}">${status}</span>`;
}

function pagination(title: string, page: DiscountPage, link: (next: number) => string) {
  if (page.pageCount <= 1) return '';
  return `<nav class="pagination" aria-label="${title}">
    ${page.page > 1 ? `<a href="${h(link(page.page - 1))}" rel="prev">Previous page</a>` : ''}
    <span>Page ${page.page} of ${page.pageCount}</span>
    ${page.page < page.pageCount ? `<a href="${h(link(page.page + 1))}" rel="next">Next page</a>` : ''}
  </nav>`;
}

function picker(filters: Filters, result: DiscountPage) {
  return `<section class="panel portal-panel" aria-labelledby="discount-picker-title" id="discount-picker">
    <h2 id="discount-picker-title">Choose a part</h2>
    <form method="get" action="${PATH}" class="discount-search">
      <div class="field">
        <label for="discount-search-query">Search catalogue parts</label>
        <input id="discount-search-query" name="q" type="search" maxlength="100" placeholder="Part number or description"
          value="${h(filters.query)}">
      </div>
      ${filters.part ? `<input type="hidden" name="part" value="${h(filters.part)}">` : ''}
      <button class="button button-primary" type="submit">Search parts</button>
    </form>
    <p class="muted" role="status">${result.total} ${result.total === 1 ? 'part' : 'parts'} found.</p>
    ${result.parts.length ? `<ul class="portal-list discount-parts">
      ${result.parts.map(part => `<li class="discount-part-row"${filters.part === part.partNumber ? ' data-selected="true"' : ''}>
        <div class="discount-part-name"><strong class="part-code">${h(part.partNumber)}</strong><span>${h(part.description)}</span></div>
        <a class="button button-secondary" href="${h(urlFor(filters, { part: part.partNumber }))}#discount-editor"
          aria-label="Select ${h(part.partNumber)}"${filters.part === part.partNumber ? ' aria-current="true"' : ''}>Select</a>
      </li>`).join('')}
    </ul>` : '<p>No parts match that search.</p>'}
    ${pagination('Part picker pages', result, page => urlFor(filters, { page }) + '#discount-picker')}
  </section>`;
}

function contextFields(filters: Filters, user: SignedIn, version: number) {
  return `${csrfField(user.csrf)}
    <input type="hidden" name="partNumber" value="${h(filters.part)}">
    <input type="hidden" name="version" value="${version}">
    <input type="hidden" name="q" value="${h(filters.query)}">
    <input type="hidden" name="page" value="${filters.page}">
    <input type="hidden" name="savedPage" value="${filters.savedPage}">`;
}

function preview(part: DiscountPart) {
  return `<section class="discount-price-preview" aria-labelledby="discount-price-title">
    <h3 id="discount-price-title">Unit price preview</h3>
    <p class="help">${part.discount ? 'Using the saved percentage when the discount is active.' : 'Current prices before a part discount.'} All prices ex VAT.</p>
    <dl class="discount-preview-prices" aria-live="polite">
      <div><dt>List price</dt><dd><strong>${euros(part.listPriceCents)}</strong></dd></div>
      ${TIERS.map(tier => {
        const base = tradePriceCents(part.listPriceCents, tier);
        const sale = part.discount ? salePriceCents(base, part.discount.percent) : base;
        return `<div><dt>${tier}</dt><dd data-trade-cents="${base}"><del${sale < base ? '' : ' hidden'}>${euros(base)}</del><strong>${euros(sale)}</strong></dd></div>`;
      }).join('')}
    </dl>
  </section>`;
}

function editor(
  filters: Filters, user: SignedIn, part: DiscountPart | null, posted: Editor | undefined, now: number, message: string,
) {
  if (!part) {
    return `<section class="panel portal-panel discount-editor" aria-labelledby="discount-editor-title" id="discount-editor">
      <h2 id="discount-editor-title">Part discount</h2>
      ${message}
      <p>${filters.part ? 'That part is no longer in the catalogue.' : 'Choose a part to create or edit its discount.'}</p>
    </section>`;
  }
  const promo = part.discount;
  const current = posted ?? {
    percent: promo ? String(promo.percent) : '',
    start: formDate(promo?.startsAt ?? null),
    end: formDate(promo?.endsAt ?? null, true),
  };
  return `<section class="panel portal-panel discount-editor" aria-labelledby="discount-editor-title" id="discount-editor">
    <div class="discount-editor-heading">
      <h2 id="discount-editor-title">${promo ? 'Edit part discount' : 'New part discount'}</h2>
      ${promo ? statusBadge(promo, now) : ''}
    </div>
    ${message}
    <div class="discount-part-name"><strong class="part-code">${h(part.partNumber)}</strong><span>${h(part.description)}</span></div>
    <form method="post" action="${PATH}" class="stack">
      ${contextFields(filters, user, promo?.version ?? 0)}
      <input type="hidden" name="action" value="save">
      <div class="field">
        <label for="discount-percent">Discount percentage</label>
        <input id="discount-percent" name="percent" type="number" min="1" max="95" step="1" inputmode="numeric"
          required value="${h(current.percent)}" aria-describedby="discount-percent-help">
        <p class="help" id="discount-percent-help">Enter a whole percentage from 1 to 95.</p>
      </div>
      <div class="discount-date-fields">
        <div class="field">
          <label for="discount-start">Start date (UTC)</label>
          <input id="discount-start" name="startDate" type="date" min="0001-01-01" max="9999-12-31"
            value="${h(current.start)}" aria-describedby="discount-dates-help">
        </div>
        <div class="field">
          <label for="discount-end">End date (UTC)</label>
          <input id="discount-end" name="endDate" type="date" min="0001-01-01" max="9999-12-31"
            value="${h(current.end)}" aria-describedby="discount-dates-help">
        </div>
        <p class="help" id="discount-dates-help">Dates are optional. A discount runs through the end date if one is set.</p>
      </div>
      <button type="submit" class="button button-primary">Save discount</button>
    </form>
    ${promo ? `<form method="post" action="${PATH}" class="discount-status-form">
      ${contextFields(filters, user, promo.version)}
      <button class="button button-secondary" type="submit" name="action" value="${promo.active ? 'pause' : 'resume'}">
        ${promo.active ? 'Pause' : 'Resume'}
      </button>
    </form>` : ''}
    ${preview(part)}
  </section>`;
}

function date(seconds: number) {
  const d = new Date(seconds * 1000);
  return `<time datetime="${d.toISOString().slice(0, 10)}">${h(dateLabel.format(d))}</time>`;
}

function schedule(promo: PartDiscount) {
  const { startsAt, endsAt } = promo;
  if (startsAt === null) return endsAt === null ? 'No scheduled limits' : `Through ${date(endsAt - 1)} UTC`;
  if (endsAt === null) return `From ${date(startsAt)} UTC`;
  return `${date(startsAt)} – ${date(endsAt - 1)} UTC`;
}

function saved(filters: Filters, list: DiscountPage, now: number) {
  return `<section class="panel portal-panel" aria-labelledby="saved-discounts-title" id="saved-discounts">
    <h2 id="saved-discounts-title">Saved discounts</h2>
    ${list.total ? `<p class="muted">${list.total} ${list.total === 1 ? 'discount' : 'discounts'}.</p>
      <ul class="portal-list discount-saved">
        ${list.parts.flatMap(({ partNumber, description, discount }) => discount ? [`<li class="discount-saved-row">
          <div class="discount-part-name"><strong class="part-code">${h(partNumber)}</strong><span>${h(description)}</span></div>
          <div class="discount-saved-value"><strong>${discount.percent}% off</strong>${statusBadge(discount, now)}</div>
          <span class="muted discount-saved-dates">${schedule(discount)}</span>
          <a class="button button-secondary" href="${h(urlFor(filters, { part: partNumber }))}#discount-editor"
            aria-label="Edit ${h(partNumber)}">Edit</a>
        </li>`] : []).join('')}
      </ul>` : '<p>No part discounts have been saved.</p>'}
    ${pagination('Saved discount pages', list, savedPage => urlFor(filters, { savedPage }) + '#saved-discounts')}
  </section>`;
}

export async function discountAdmin(db: Database, session: Session, url: URL, form?: FormData): Promise<Response> {
  if (session.user.role !== 'staff') throw new RequestError(403, 'Only staff can manage discounts.');
  const user: SignedIn = { name: session.user.name, csrf: session.csrf, current: PATH };
  const filters = getFilters(form ? new URLSearchParams({
    q: field(form, 'q'), part: field(form, 'partNumber'), page: field(form, 'page'), savedPage: field(form, 'savedPage'),
  }) : url.searchParams);

  let issue: DiscountError | undefined;
  let posted: Editor | undefined;
  if (form) {
    const action = field(form, 'action');
    const versionText = field(form, 'version');
    const version = /^\d{1,16}$/.test(versionText) ? Number(versionText) : NaN;
    try {
      if (action === 'save') {
        posted = readEditor(form);
        await saveDiscount(db, session.user.id, {
          partNumber: filters.part,
          percent: /^\d{1,2}$/.test(posted.percent) ? Number(posted.percent) : NaN,
          startsAt: utcDate(posted.start),
          endsAt: utcDate(posted.end, true),
          expectedVersion: version,
        });
      } else if (action === 'pause' || action === 'resume') {
        await setDiscountActive(db, session.user.id, filters.part, version, action === 'resume');
      } else {
        throw new DiscountError(422, 'Choose a discount action and try again.');
      }
      const target = new URL(urlFor(filters), url);
      target.searchParams.set('notice', action === 'save' ? 'saved' : action === 'pause' ? 'paused' : 'resumed');
      return redirect(target.pathname + target.search + '#discount-editor');
    } catch (error) {
      if (!(error instanceof DiscountError)) throw error;
      if (error.status === 403) throw new RequestError(403, error.message);
      if (error.status === 409) posted = undefined;
      issue = error;
    }
  }

  const [results, part, rules] = await Promise.all([
    listDiscountParts(db, { query: filters.query, page: filters.page }),
    filters.part ? getDiscountPart(db, filters.part) : null,
    listDiscountParts(db, { onlySaved: true, page: filters.savedPage }),
  ]);
  const state = { ...filters, page: results.page, savedPage: rules.page };
  const notice = notices.get(url.searchParams.get('notice') ?? '');
  const message = issue ? feedback(issue.message, 'error') : notice ? feedback(notice, 'success') : '';
  const now = Math.floor(Date.now() / 1000);
  return page(layout('Discounts', `<div class="discount-admin">
    <div class="page-heading"><h1>Discounts</h1>
      <p>Set a percentage off a part’s trade price. Coupons are applied after part discounts.</p>
    </div>
    <div class="discount-admin-grid">${editor(state, user, part, posted, now, message)}${picker(state, results)}</div>
    ${saved(state, rules, now)}
  </div>`, user), issue?.status ?? 200);
}
