// The server always prices the saved quantities. Prevent reviewing an unsubmitted edit.
const rows = [...document.querySelectorAll('.cart-edit')];
const review = document.querySelector('form[action="/cart/review"] button');
const warning = document.getElementById('unsaved-cart');
const unavailable = review.disabled;

function reflectEdits() {
  let edited = false;
  for (const row of rows) {
    const changed = row.elements.quantity.value !== row.elements.previous.value;
    row.classList.toggle('edited', changed);
    edited ||= changed;
  }
  warning.hidden = !edited;
  review.disabled = unavailable || edited;
}

for (const row of rows) row.addEventListener('input', reflectEdits);
window.addEventListener('pageshow', reflectEdits);
reflectEdits();
