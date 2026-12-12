import type { Session } from './auth.js';
import { getCatalogueStatus } from './catalogue.js';
import type { Database } from './database.js';
import { euros, h } from './html.js';
import { field, page, redirect, RequestError } from './http.js';
import { getInventoryPart, InventoryError, inventoryUrl, MAX_STOCK, readInventoryFilters, type InventoryPart } from './inventory.js';
import { createInventoryPart, deleteInventoryPart } from './inventory-parts.js';
import { partImage } from './part-art.js';
import { csrfField, feedback, page as layout } from './views.js';

const PATH = '/staff/inventory';

function details(form?: FormData) {
  const value = (name: string) => form ? field(form, name).trim() : '';
  return {
    partNumber: value('partNumber').toUpperCase(), description: value('description'),
    price: value('price'), stock: value('stock'), reason: value('reason'),
  };
}

function addFields(input: ReturnType<typeof details>) {
  return `<div class="field">
      <label for="part-number">Part number</label>
      <input id="part-number" name="partNumber" required maxlength="40" autocapitalize="characters"
        spellcheck="false" placeholder="e.g. BRK-1050" value="${h(input.partNumber)}">
    </div>
    <div class="field">
      <label for="description">Description</label>
      <input id="description" name="description" required maxlength="240" aria-describedby="description-help"
        placeholder="e.g. Front brake pads for Ford Focus" value="${h(input.description)}">
      <p class="help" id="description-help">Include the part type and vehicle make for catalogue search and filters.</p>
    </div>
    <div class="new-part-values">
      <div class="field">
        <label for="price">List price (€ ex VAT)</label>
        <input id="price" name="price" type="number" inputmode="decimal" min="0" max="999999.99"
          step="0.01" required placeholder="0.00" value="${h(input.price)}">
      </div>
      <div class="field">
        <label for="stock">Starting stock</label>
        <input id="stock" name="stock" type="number" inputmode="numeric" min="0" max="${MAX_STOCK}"
          step="1" required placeholder="0" value="${h(input.stock)}">
      </div>
    </div>`;
}

function deleteFields(part: InventoryPart) {
  return `<input type="hidden" name="partNumber" value="${h(part.partNumber)}">
    <div class="removal-part">
      <img alt="" width="76" height="76" src="${h(partImage(part.partType, part.imageId))}">
      <div><strong class="part-code">${h(part.partNumber)}</strong><p>${h(part.description)}</p>
        <span>${part.stock.toLocaleString('en-IE')} in stock · ${euros(part.listPriceCents)} ex VAT</span></div>
    </div>
    <div class="removal-warning">
      <strong>This will permanently remove the part.</strong>
      <p>Its photo, discount and cart entries will be removed. Affected order reviews will expire.
        Completed orders and stock history will be kept. Parts on open orders cannot be deleted.</p>
    </div>`;
}

export async function inventoryPartRoute(db: Database, session: Session, url: URL, form?: FormData) {
  const removing = url.pathname === PATH + '/delete';
  const input = details(form);
  const filters = readInventoryFilters(url.searchParams);
  // Carry only the list filters. The posted part number identifies the mutation.
  const list = new URL(inventoryUrl(filters, { part: '', historyPage: 1 }), url);
  const code = form ? input.partNumber : filters.part;
  let issue: InventoryError | undefined;
  if (form) {
    const raw = field(form, 'revision');
    const revision = /^\d{1,16}$/.test(raw) ? Number(raw) : NaN;
    try {
      if (removing) {
        if (!code || field(form, 'confirm') !== code) {
          throw new InventoryError(422, 'Confirm the part number before deleting this part.');
        }
        await deleteInventoryPart(db, session.user.id, input, revision);
      } else {
        await createInventoryPart(db, session.user.id, input, revision);
      }
      list.searchParams.set('notice', removing ? 'deleted' : 'created');
      if (!removing) list.searchParams.set('part', code);
      return redirect(list.pathname + list.search + (removing ? '' : '#stock-adjustment'));
    } catch (error) {
      if (!(error instanceof InventoryError)) throw error;
      if (error.status === 403 || error.status === 404) throw new RequestError(error.status, error.message);
      issue = error;
    }
  }

  // Read the revision first so a racing stock change cannot authorize a deletion
  // against an older preview with a newer version.
  const state = await getCatalogueStatus(db);
  const part = removing ? await getInventoryPart(db, code) : null;
  if (removing && !part) throw new RequestError(404, 'That part is no longer in the catalogue.');
  const title = removing ? 'Delete part' : 'Add part';
  const cancel = part && !list.search ? PATH + '?q=' + encodeURIComponent(code) : list.pathname + list.search;
  const action = PATH + (removing ? '/delete' : '/new') + list.search;
  return page(layout(title, `<div class="inventory-part-form">
    <div class="page-heading">
      <a class="back-link" href="${h(cancel)}">← Back to inventory</a>
      <h1>${title}</h1>
      <p>${part ? 'To keep the listing but stop sales, set stock to zero instead.'
        : 'Saving publishes this part to the trade catalogue. You can add a photo or discount next.'}</p>
    </div>
    ${issue ? feedback(issue.message, 'error') : ''}
    <form class="panel portal-panel stack" method="post" action="${h(action)}">
      ${csrfField(session.csrf)}
      <input type="hidden" name="revision" value="${state.revision}">
      ${part ? deleteFields(part) : addFields(input)}
      <div class="field">
        <label for="reason">Reason</label>
        <input id="reason" name="reason" required maxlength="240" value="${h(input.reason)}"
          placeholder="${part ? 'e.g. Discontinued by supplier' : 'e.g. New supplier delivery'}">
        <p class="help">Recorded in stock history with your name.${state.undoAvailable ? ' Saving clears the last catalogue import undo.' : ''}</p>
      </div>
      ${part ? `<label class="confirm-part"><input type="checkbox" name="confirm" value="${h(code)}" required>
        <span>I confirm permanent deletion of ${h(code)}.</span></label>` : ''}
      <div class="part-form-actions">
        <a class="button button-secondary" href="${h(cancel)}">Cancel</a>
        <button class="button ${part ? 'button-danger' : 'button-primary'}" type="submit">${part ? 'Delete part' : 'Add part'}</button>
      </div>
    </form>
  </div>`, { name: session.user.name, csrf: session.csrf, current: PATH }), issue?.status ?? 200);
}
