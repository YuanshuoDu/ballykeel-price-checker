// The server always prices the saved quantities. Prevent reviewing an unsubmitted edit.
const rows = [...document.querySelectorAll('.cart-edit')];
const order = document.querySelector('form[action="/cart/review"]');
const review = order.querySelector('button');
const warning = document.getElementById('unsaved-cart');
const unavailable = review.disabled;
const addressPreview = document.getElementById('address-preview');
const couponButtons = [...document.querySelectorAll('.offers button:enabled')];

function reflectEdits() {
  let edited = false;
  for (const row of rows) {
    const changed = row.elements.quantity.value !== row.elements.previous.value;
    row.classList.toggle('edited', changed);
    edited ||= changed;
  }
  warning.hidden = !edited;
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
