import type { Session } from './auth.js';
import type { Database } from './database.js';
import { field, page, redirect, RequestError } from './http.js';
import {
  getInventoryPart, InventoryError, inventoryHistory, inventoryUrl, listInventory, readInventoryFilters, updateStock,
} from './inventory.js';
import { inventoryView, type StockFields } from './inventory-views.js';
import { imagePanel } from './part-images.js';
import { inventoryPartRoute } from './inventory-part-form.js';

function amount(input: string, signed: boolean) {
  const valid = signed ? /^[+-]?\d{1,7}$/ : /^\d{1,16}$/;
  return valid.test(input) ? Number(input) : NaN;
}

export async function inventoryRoute(db: Database, session: Session, url: URL, form?: FormData): Promise<Response> {
  if (session.user.role !== 'staff') throw new RequestError(403, 'Only staff can manage stock.');
  if (url.pathname !== '/staff/inventory') return inventoryPartRoute(db, session, url, form);
  const filters = readInventoryFilters(form ? new URLSearchParams({
    q: field(form, 'q'),
    category: field(form, 'category'),
    type: field(form, 'type'),
    stock: field(form, 'stock'),
    sort: field(form, 'sort'),
    page: field(form, 'page'),
    part: field(form, 'partNumber'),
  }) : url.searchParams);

  let issue: InventoryError | undefined;
  const fields: StockFields = {
    mode: form ? field(form, 'mode') : 'set',
    quantity: form ? field(form, 'quantity').trim().slice(0, 30) : '',
    reason: form ? field(form, 'reason').slice(0, 240) : '',
  };
  if (form) {
    try {
      if (fields.mode !== 'set' && fields.mode !== 'adjust') {
        throw new InventoryError(422, 'Choose Set quantity or Adjust by.');
      }
      await updateStock(db, session.user.id, {
        partNumber: filters.part,
        expectedStock: amount(field(form, 'expectedStock'), false),
        expectedVersion: field(form, 'expectedVersion'),
        mode: fields.mode,
        quantity: amount(field(form, 'quantity').trim(), true),
        reason: field(form, 'reason'),
      });
      const target = new URL(inventoryUrl(filters), url);
      target.searchParams.set('notice', 'updated');
      return redirect(target.pathname + target.search + '#stock-adjustment');
    } catch (error) {
      if (!(error instanceof InventoryError)) throw error;
      if (error.status === 403) throw new RequestError(403, error.message);
      issue = error;
    }
  }

  const [results, part, history] = await Promise.all([
    listInventory(db, filters),
    filters.part ? getInventoryPart(db, filters.part) : null,
    inventoryHistory(db, filters.part, filters.historyPage),
  ]);
  const notices: Record<string, string> = {
    updated: 'Stock updated.', created: 'Part added to the catalogue.', deleted: 'Part deleted. Order history has been kept.',
  };
  const key = url.searchParams.get('notice') ?? '';
  const notice = !issue && Object.hasOwn(notices, key) ? notices[key] : undefined;
  return page(inventoryView(
    { name: session.user.name, csrf: session.csrf, current: '/staff/inventory' },
    { ...filters, page: results.page }, results, part, history, fields,
    { notice, error: issue?.message },
    part ? await imagePanel(db, session.csrf, part.partNumber, filters) : '',
  ), issue?.status ?? 200);
}
