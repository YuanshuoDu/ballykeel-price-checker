import { listAddresses } from './addresses.js';
import type { Session } from './auth.js';
import {
  cartCount, changeCart, checkout, CommerceError, getCart, getOrder, isOrderStatus, listOrders, quoteCart, setCoupon, updateOrder,
} from './commerce.js';
import { cartView, ordersView, orderView, reviewView } from './commerce-views.js';
import type { Database } from './database.js';
import { field, page, pageHeaders, redirect, RequestError } from './http.js';
import { readFilters, searchLink } from './search.js';
import { printOrderView } from './print-order.js';

const statuses = { forbidden: 403, not_found: 404, invalid: 422, conflict: 409 };

function quantity(form: FormData, name: string) {
  const value = field(form, name);
  if (!/^(?:0|[1-9][0-9]?)$/.test(value)) {
    throw new CommerceError('invalid', 'Check the quantity and try again.');
  }
  return Number(value);
}

function addResponse(data: object, status = 200) {
  return Response.json(data, {
    status, headers: { ...pageHeaders, 'Content-Type': 'application/json; charset=utf-8', Vary: 'Accept' },
  });
}

export async function cartRoute(db: Database, session: Session, url: URL, form?: FormData, json = false) {
  const { user, csrf } = session;
  const header = { name: user.name, csrf, current: '/cart' };
  const path = url.pathname;
  const delivery = form ? field(form, 'fulfilment') === 'delivery' : url.searchParams.has('delivery');
  const addressId = delivery ? (form ? field(form, 'addressId') : url.searchParams.get('delivery') ?? '') : undefined;
  const backToCart = (notice: string) => {
    const params = new URLSearchParams({ notice });
    if (addressId !== undefined) params.set('delivery', addressId);
    return redirect('/cart?' + params);
  };
  let problem: CommerceError | undefined;
  if (!form && path === '/cart/review') return redirect('/cart');
  if (form) {
    try {
      if (path === '/cart/coupon' || path === '/cart/coupon/remove') {
        const remove = path === '/cart/coupon/remove';
        await setCoupon(db, user.id, remove ? null : field(form, 'coupon'));
        return backToCart(remove ? 'cleared' : 'applied');
      }
      if (path === '/cart/review') {
        if (!['', 'collection', 'delivery'].includes(field(form, 'fulfilment'))) {
          throw new CommerceError('invalid', 'Choose collection or delivery.');
        }
        const cart = await quoteCart(db, user.id, addressId);
        return page(reviewView({ ...header, cartCount: cart.itemCount }, cart));
      }
      if (path === '/cart/checkout') {
        const id = await checkout(db, user.id, field(form, 'quote'));
        return redirect('/orders/' + id);
      }
      const code = field(form, 'partNumber');
      const previous = quantity(form, 'previous');
      if (path === '/cart/add') {
        // Continue to accept the original one-click add form from an open catalogue tab.
        const amount = form.has('quantity') ? quantity(form, 'quantity') : 1;
        await changeCart(db, user.id, code, 'add', amount, previous);
        if (json) {
          // Read the saved cart after the same stock-checked write as the HTML form.
          const cart = await getCart(db, user.id);
          const line = cart.items.find(item => item.partNumber === code.trim().toUpperCase());
          if (!line || line.quantity !== previous + amount || !line.available) {
            throw new CommerceError('conflict', 'Your cart changed. Check your cart before adding more.');
          }
          return addResponse({
            partNumber: line.partNumber, quantity: line.quantity, stock: line.stock, itemCount: cart.itemCount,
          });
        }
        // Return only to our own catalogue, with validated search parameters.
        const filters = readFilters(new URLSearchParams(field(form, 'filters')));
        const target = new URL(searchLink(filters), url);
        target.searchParams.set('added', code);
        return redirect(target.pathname + target.search + '#part-' + encodeURIComponent(code));
      }
      if (path === '/cart/remove') {
        await changeCart(db, user.id, code, 'remove', undefined, previous);
        return backToCart('removed');
      }
      await changeCart(db, user.id, code, 'set', quantity(form, 'quantity'), previous);
      return backToCart('updated');
    } catch (error) {
      if (!(error instanceof CommerceError)) throw error;
      if (json && path === '/cart/add') return addResponse({ message: error.message }, statuses[error.code]);
      if (error.code === 'forbidden') throw new RequestError(403, error.message);
      problem = error;
    }
  }
  const [cart, addresses] = await Promise.all([getCart(db, user.id), listAddresses(db, user.id)]);
  const notices: Record<string, string> = {
    updated: 'Quantity updated.', removed: 'Part removed from your cart.',
    applied: 'Coupon applied. Check the updated total.', cleared: 'Coupon removed.',
  };
  const code = url.searchParams.get('notice') ?? '';
  const notice = Object.hasOwn(notices, code) ? notices[code] : undefined;
  return page(cartView({ ...header, cartCount: cart.itemCount }, cart, {
    addresses, addressId, error: problem?.message, notice: problem ? undefined : notice,
  }), problem ? statuses[problem.code] : 200);
}

export async function ordersRoute(db: Database, session: Session, url: URL, orderId?: string, form?: FormData) {
  const { user, csrf } = session;
  const staff = user.role === 'staff';
  const base = staff ? '/staff/orders' : '/orders';
  const header = { name: user.name, csrf, current: base, cartCount: staff ? undefined : await cartCount(db, user.id) };
  if (!orderId) {
    const filter = url.searchParams.get('status') ?? '';
    const status = isOrderStatus(filter) ? filter : undefined;
    const orders = await listOrders(db, user.id, { status, page: Number(url.searchParams.get('page')) });
    return page(ordersView(header, orders, status));
  }
  let problem: CommerceError | undefined;
  if (form) {
    const previous = field(form, 'previousStatus');
    const target = field(form, 'status');
    if (!isOrderStatus(previous) || !isOrderStatus(target)) throw new RequestError(400, 'Check the order status.');
    try {
      await updateOrder(db, user.id, orderId, previous, target);
      return redirect(base + '/' + orderId);
    } catch (error) {
      if (!(error instanceof CommerceError)) throw error;
      if (error.code !== 'conflict') throw new RequestError(statuses[error.code], error.message);
      problem = error;
    }
  }
  const order = await getOrder(db, user.id, orderId);
  if (!order) throw new RequestError(404, 'That order could not be found.');
  if (staff && !form && url.searchParams.get('print') === '1') return page(printOrderView(order));
  return page(orderView(header, order, problem?.message), problem ? 409 : 200);
}
