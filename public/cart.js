// The server always prices the saved quantities. Prevent reviewing an unsubmitted edit.
const rows = [...document.querySelectorAll('.cart-edit')];
const order = document.querySelector('form[action="/cart/review"]');
const review = order.querySelector('button');
const warning = document.getElementById('unsaved-cart');
const unavailable = review.disabled;
const addressPreview = document.getElementById('address-preview');
const couponButtons = [...document.querySelectorAll('.offers button:enabled')];
const preview = document.getElementById('cart-preview');
const totals = document.querySelector('.order-total');
const money = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });

// Only preview edits to a valid cart. The server rechecks stock, prices and
// coupon eligibility on Update and calculates the binding totals at review.
function previewTotals(edited) {
  if (unavailable) return;
  const { coupon, amount, min } = order.dataset;
  let count = 0;
  let subtotal = 0;
  let valid = true;
  for (const row of rows) {
    const input = row.elements.quantity;
    const quantity = input.valueAsNumber;
    const line = Number(row.dataset.unit) * quantity;
    row.closest('.cart-row').querySelector('.line-total').textContent =
      input.validity.valid ? money.format(line / 100) : '—';
    valid &&= input.validity.valid;
    count += quantity;
    subtotal += line;
  }
  const reduction = !coupon ? 0 : coupon === 'fixed' ? Number(amount) : Math.floor((subtotal * Number(amount) + 50) / 100);
  const net = Math.max(0, subtotal - reduction);
  const vat = totals.querySelector('[data-vat]');
  const tax = Math.floor((net * Number(vat.dataset.vat) + 50) / 100);
  const eligible = !coupon || (subtotal >= Number(min) && reduction > 0);
  const format = cents => valid && eligible ? money.format(cents / 100) : '—';
  totals.querySelector('[data-net]').textContent = format(net);
  vat.textContent = format(tax);
  totals.querySelector('[data-gross]').textContent = format(net + tax);
  totals.querySelector('[data-units]').textContent = valid ? count + (count === 1 ? ' item' : ' items') : '';
  preview.hidden = !edited;
  preview.textContent = !valid ? 'Enter a valid quantity to preview VAT.'
    : !eligible ? 'The coupon no longer applies to these quantities. Update the cart to check your offers.'
    : 'Preview only. Select Update to save your changes.';
  totals.parentElement.querySelector('dl').hidden = edited;
  totals.parentElement.querySelector('.total-saving').hidden = edited;
}

function reflectEdits() {
  let edited = false;
  for (const row of rows) {
    const changed = row.elements.quantity.value !== row.elements.previous.value;
    row.classList.toggle('edited', changed);
    edited ||= changed;
  }
  warning.hidden = !edited;
  previewTotals(edited);
  const missingAddress = order.elements.fulfilment.value === 'delivery' && !order.elements.addressId?.value;
  review.disabled = unavailable || edited || missingAddress;
  for (const action of couponButtons) action.disabled = edited;
  if (addressPreview) {
    addressPreview.textContent = order.elements.addressId.selectedOptions[0]?.textContent ?? '';
  }
}

for (const row of rows) row.addEventListener('input', reflectEdits);
order.addEventListener('change', reflectEdits);
// Carry this page's delivery selection through an item or coupon change.
for (const form of document.querySelectorAll('.cart-main form')) {
  form.addEventListener('formdata', event => {
    if (order.elements.fulfilment.value !== 'delivery') return;
    event.formData.set('fulfilment', 'delivery');
    event.formData.set('addressId', order.elements.addressId?.value ?? '');
  });
}
window.addEventListener('pageshow', reflectEdits);
reflectEdits();
