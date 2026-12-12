import { activeTradeSession } from './accounts.js';
import { addressInput, addressLimit, changeAddress, fieldNames, listAddresses, saveAddress } from './addresses.js';
import { addressBookView, addressFormView } from './address-views.js';
import type { Session } from './auth.js';
import type { Database } from './database.js';
import { field, page, redirect, RequestError } from './http.js';

const base = '/account/addresses';
const messages: Record<string, string> = {
  new: 'Address saved.',
  edit: 'Address updated.',
  default: 'Default address updated.',
  delete: 'Address deleted.',
};

export async function addressRoute(
  db: Database, session: Session, url: URL, form?: FormData,
): Promise<Response> {
  const match = /^\/account\/addresses\/([a-z0-9-]{1,60})\/(edit|default|delete)$/.exec(url.pathname);
  const action = url.pathname === base ? 'list' : url.pathname === base + '/new' ? 'new' : match?.[2];
  const editing = action === 'new' || action === 'edit';
  if (!action || (form ? action === 'list' : !editing && action !== 'list')) {
    throw new RequestError(404, 'This page could not be found.');
  }
  const account = await db.prepare(`
    SELECT name, (SELECT coalesce(sum(quantity), 0) FROM cart_items WHERE user_id = users.id) AS cartCount
    FROM users WHERE ${activeTradeSession}
  `).bind(session.user.id, session.tokenHash).first<{ name: string; cartCount: number }>();
  if (!account || session.user.role !== 'trade') {
    throw new RequestError(403, 'The address book is available to active trade accounts.');
  }
  const user = { ...account, csrf: session.csrf, current: '/account' };
  const fromCart = url.searchParams.get('return') === 'cart';
  const addresses = await listAddresses(db, session.user.id);
  const address = match ? addresses.find(item => item.id === match[1]) : undefined;
  if (match && !address) throw new RequestError(404, 'This address could not be found.');

  if (!form) {
    if (action === 'new' && addresses.length >= addressLimit) {
      return page(addressBookView(user, addresses, fromCart, { error: 'Your address book is full.' }), 409);
    }
    if (editing) return page(addressFormView(user, fromCart, address));
    const key = url.searchParams.get('notice') ?? '';
    const notice = Object.hasOwn(messages, key) ? messages[key] : undefined;
    return page(addressBookView(user, addresses, fromCart, { notice }));
  }
  const allowed = ['csrf', ...(address ? ['version'] : []), ...(editing ? fieldNames : [])];
  if (action === 'default') allowed.push('previousDefault');
  for (const [key, value] of form) {
    if (!allowed.includes(key) || typeof value !== 'string' || form.getAll(key).length !== 1) {
      throw new RequestError(400, 'Submit each field once using the address form.');
    }
  }
  try {
    if (address && field(form, 'version') !== String(address.version)) {
      throw new RequestError(409, 'This address changed. Review the latest details and try again.');
    }
    if (editing) {
      const savedId = await saveAddress(db, session, addressInput(form), address);
      if (fromCart) return redirect('/cart?delivery=' + encodeURIComponent(savedId));
    } else if (address && (action === 'delete' || action === 'default')) {
      await changeAddress(db, session, address, action, field(form, 'previousDefault'));
    }
    return redirect(base + '?notice=' + action + (fromCart ? '&return=cart' : ''));
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    if (error.status === 422) {
      return page(addressFormView(user, fromCart, address, addressInput(form), error.message), error.status);
    }
    if (error.status !== 409) throw error;
    const latest = await listAddresses(db, session.user.id);
    // Keep correctable input, but never let a stale edit adopt a newer version.
    const canRetry = address
      ? latest.some(a => a.id === address.id && String(a.version) === field(form, 'version'))
      : latest.length < addressLimit;
    if (editing && canRetry) {
      return page(addressFormView(user, fromCart, address, addressInput(form),
        'Check whether this address is already in your address book.'), 409);
    }
    return page(addressBookView(user, latest, fromCart, { error: error.message }), error.status);
  }
}
