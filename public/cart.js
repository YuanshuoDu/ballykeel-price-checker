// The server always prices the saved quantities. Prevent reviewing an unsubmitted edit.
const rows = [...document.querySelectorAll('.cart-edit')].map(form => {
  const total = form.closest('.cart-row').querySelector('.line-total');
  return {
    form, total, saved: total.textContent, unit: Number(form.dataset.unit),
    input: form.elements.quantity, previous: form.elements.previous.value,
    update: form.querySelector('button.button'), remove: form.querySelector('button[formaction]'),
  };
});
const order = document.querySelector('form[action="/cart/review"]');
const review = order.querySelector('button');
const warning = document.getElementById('unsaved-cart');
const editsNotice = document.querySelector('.cart-edits');
const editsHelp = editsNotice.textContent;
const addressPreview = document.getElementById('address-preview');
const missingAddressText = addressPreview?.textContent;
const couponButtons = [...document.querySelectorAll('.offers button:enabled')];
const preview = document.getElementById('cart-preview');
const unavailable = !preview || review.disabled;
const totals = document.querySelector('.order-total');
const net = totals.querySelector('[data-net]');
const vat = totals.querySelector('[data-vat]');
const gross = totals.querySelector('[data-gross]');
const units = totals.querySelector('[data-units]');
const savedTotals = [net, vat, gross, units, preview].filter(Boolean).map(node => [node, node.textContent]);
const money = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
const motion = matchMedia('(prefers-reduced-motion: no-preference)');

// Keep the new value legible throughout, even during repeated arrow-key input.
function settle(node) {
  if (!node?.animate || !motion.matches || node.getAnimations().length) return;
  node.animate([{ transform: 'translateY(3px)' }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
}

function show(node, value) {
  if (node.textContent === value) return;
  node.textContent = value;
  if (node === gross && value !== '—') settle(node);
}

// Preview only the totals derived from displayed unit prices. The complete
// discount breakdown stays tied to the saved quantities until Update.
function previewTotals(subtotal, count, valid) {
  const { coupon, amount, min } = order.dataset;
  const reduction = !coupon ? 0 : coupon === 'fixed' ? Math.min(subtotal, Number(amount))
    : Math.floor((subtotal * Number(amount) + 50) / 100);
  const discounted = subtotal - reduction;
  const tax = Math.floor((discounted * Number(vat.dataset.vat) + 50) / 100);
  const eligible = !coupon || (subtotal >= Number(min) && reduction > 0);
  const format = cents => valid && eligible ? money.format(cents / 100) : '—';
  show(preview, !valid ? 'Enter a valid quantity.' : !eligible ? 'This coupon no longer applies.' : 'Unsaved preview');
  show(net, format(discounted));
  show(vat, format(tax));
  show(gross, format(discounted + tax));
  show(units, valid ? count + (count === 1 ? ' item' : ' items') : '—');
}

function reflectEdits() {
  const changes = rows.filter(row => row.input.value !== row.previous);
  const edited = changes.length > 0;
  const multiple = changes.length > 1;
  let valid = true;
  let count = 0;
  let subtotal = 0;
  for (const { form, input, previous, unit, total, saved, update, remove } of rows) {
    const changed = input.value !== previous;
    form.classList.toggle('edited', changed);
    update.disabled = input.disabled || (edited && !changed);
    remove.disabled = multiple || (edited && !changed);
    show(update, multiple && changed ? 'Update all' : 'Update');
    if (unavailable) continue;
    if (!input.validity.valid) {
      valid = false;
      show(total, '—');
      continue;
    }
    const quantity = input.valueAsNumber;
    const line = unit * quantity;
    show(total, changed ? money.format(line / 100) : saved);
    count += quantity;
    subtotal += line;
  }
  if (!unavailable) {
    preview.classList.toggle('is-preview', edited);
    if (edited) {
      previewTotals(subtotal, count, valid);
    } else {
      for (const [node, text] of savedTotals) show(node, text);
    }
  }
  warning.hidden = !edited;
  editsNotice.classList.toggle('editing', edited);
  show(editsNotice, !edited ? editsHelp : multiple ? 'Select Update all to save your edited quantities together.'
    : 'Save your quantity change before removing other parts or applying coupons.');
  const missingAddress = order.elements.fulfilment.value === 'delivery' && !order.elements.addressId?.value;
  review.disabled = unavailable || edited || missingAddress;
  for (const action of couponButtons) {
    if (action.disabled !== edited) action.disabled = edited;
  }
  if (addressPreview) {
    show(addressPreview, order.elements.addressId.value
      ? order.elements.addressId.selectedOptions[0].textContent : missingAddressText);
  }
}

for (const { form } of rows) {
  form.addEventListener('input', reflectEdits);
  form.addEventListener('submit', event => {
    if (event.submitter?.hasAttribute('formaction')) return;
    for (const row of rows) {
      if (row.input.value !== row.previous && !row.input.reportValidity()) {
        event.preventDefault();
        return;
      }
    }
  });
  form.addEventListener('formdata', event => {
    const changes = rows.filter(row => row.input.value !== row.previous);
    if (changes.length < 2) return;
    const data = event.formData;
    for (const key of ['partNumber', 'previous', 'quantity']) data.delete(key);
    data.set('edits', JSON.stringify(changes.map(row =>
      [row.form.elements.partNumber.value, Number(row.previous), row.input.valueAsNumber])));
  });
}
order.addEventListener('change', event => {
  reflectEdits();
  if (event.target.name === 'addressId') settle(addressPreview);
  if (event.target.name === 'fulfilment') {
    settle(order.querySelector(event.target.value === 'delivery' ? '.delivery-info' : '.collect-info'));
  }
});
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

const notice = new URLSearchParams(location.search).get('notice');
if (notice === 'applied' || notice === 'cleared') {
  settle(document.querySelector(notice === 'applied' ? '.coupon-option.is-selected' : '.offers h2'));
  settle(gross);
}
