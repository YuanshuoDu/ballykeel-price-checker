import { addressFields, addressLimit, fieldNames, type Address, type AddressInput } from './addresses.js';
import { h } from './html.js';
import { csrfField, feedback, page, type SignedIn } from './views.js';

const demoNote = `<p class="demo-note address-note">Shared demo. Only use fictional names, addresses and phone numbers.
  Anyone using this account can see saved addresses.</p>`;

// Order snapshots need plain text. Escape it only at the eventual HTML boundary.
export function addressText(address: Address): string {
  return fieldNames.map(key => address[key]).filter(Boolean).join(', ');
}

function card(address: Address, csrf: string, previousDefault: string, fromCart: boolean): string {
  const path = '/account/addresses/' + encodeURIComponent(address.id);
  const suffix = fromCart ? '?return=cart' : '';
  const fields = `${csrfField(csrf)}<input type="hidden" name="version" value="${address.version}">`;
  const lines = [address.line1, address.line2, address.city, address.county, address.postcode];
  return `<li class="panel address-card">
    <div class="address-card-title">
      <h2>${h(address.recipient)}</h2>
      ${address.isDefault ? '<span class="state state-active">Default</span>' : ''}
    </div>
    <div class="address-lines">
      <p>${lines.filter(Boolean).map(h).join('<br>')}</p>
      <p class="muted"><span class="sr-only">Phone number </span>${h(address.phone)}</p>
    </div>
    <div class="address-actions">
      <a class="button button-secondary" href="${path}/edit${suffix}">Edit</a>
      ${address.isDefault ? '' : `<form method="post" action="${path}/default${suffix}">
        ${fields}<input type="hidden" name="previousDefault" value="${h(previousDefault)}">
        <button type="submit" class="button button-secondary">Set as default</button>
      </form>`}
      <details class="address-delete">
        <summary>Delete</summary>
        <form method="post" action="${path}/delete${suffix}">
          ${fields}
          <p>Remove this address from your address book? Existing orders will keep their delivery details.</p>
          <button type="submit" class="button button-danger">Confirm delete</button>
        </form>
      </details>
    </div>
  </li>`;
}

export function addressBookView(
  user: SignedIn, addresses: Address[], fromCart: boolean, message: { notice?: string; error?: string },
): string {
  const current = addresses.find(address => address.isDefault);
  const previous = current ? current.id + ':' + current.version : '';
  return page('Address book', `
    <div class="page-heading address-heading">
      <div>
        <a class="back-link" href="${fromCart ? '/cart' : '/account'}">← ${fromCart ? 'Back to cart' : 'My account'}</a>
        <h1>Address book</h1>
        <p>Choose the default delivery address for your garage.</p>
      </div>
      ${addresses.length < addressLimit
        ? `<a class="button button-primary" href="/account/addresses/new${fromCart ? '?return=cart' : ''}">Add address</a>`
        : `<p>All ${addressLimit} addresses are in use. Delete one to add another.</p>`}
    </div>
    ${message.notice ? feedback(message.notice, 'success') : ''}
    ${message.error ? feedback(message.error, 'error') : ''}
    ${demoNote}
    ${addresses.length
      ? `<ul class="address-list">${addresses.map(address => card(address, user.csrf, previous, fromCart)).join('')}</ul>`
      : `<div class="empty-state"><h2>No saved addresses</h2>
          <p>The first address you save becomes your default for delivery in Ireland.</p></div>`}
  `, user);
}

export function addressFormView(
  user: SignedIn, fromCart: boolean, address?: Address, input?: AddressInput, error?: string,
): string {
  const title = address ? 'Edit address' : 'Add address';
  const action = address ? encodeURIComponent(address.id) + '/edit' : 'new';
  const back = fromCart ? '/cart' : '/account/addresses';
  return page(title, `
    <div class="address-editor">
      <div class="page-heading">
        <a class="back-link" href="${back}">← Back to ${fromCart ? 'cart' : 'address book'}</a>
        <h1>${title}</h1>
        <p>Delivery in Ireland</p>
      </div>
      ${error ? feedback(error, 'error') : ''}
      ${demoNote}
      <form class="panel address-form" method="post" autocomplete="off"
        action="/account/addresses/${action}${fromCart ? '?return=cart' : ''}">
        ${csrfField(user.csrf)}
        ${address ? `<input type="hidden" name="version" value="${address.version}">` : ''}
        ${fieldNames.map(key => {
          const { label, max } = addressFields[key];
          const optional = key === 'line2' || key === 'postcode';
          const value = input?.[key] ?? address?.[key] ?? '';
          return `<div class="field address-${key}">
            <label for="${key}">${label}</label>
            <input id="${key}" name="${key}" type="${key === 'phone' ? 'tel' : 'text'}"
              maxlength="${max}" value="${h(value)}"${optional ? '' : ' required minlength="2"'}
              ${key === 'postcode' ? 'placeholder="T12 AB34" autocapitalize="characters"' : ''}>
          </div>`;
        }).join('')}
        <div class="address-actions">
          <button type="submit" class="button button-primary">Save address</button>
          <a class="button button-secondary" href="${back}">Cancel</a>
        </div>
      </form>
    </div>`, user);
}
