// The ordinary GET form still works without this enhancement.
const input = document.getElementById('parts-search');
const form = input.form;
const list = document.getElementById('suggestions');
const statusText = document.getElementById('suggestion-status');
const toggle = form.querySelector('.filter-toggle');
const filters = document.getElementById('filters');
const mobile = window.matchMedia('(max-width: 680px)');
const allowMotion = window.matchMedia('(prefers-reduced-motion: no-preference)');
const category = form.elements.category;
const partType = form.elements.type;
const allTypes = partType.options[0];
const typeGroups = [...partType.querySelectorAll('optgroup')];

// Keep all groups in the HTML for browsers without JavaScript.
function showTypes() {
  const selected = partType.value;
  const groups = typeGroups.filter(group => !category.value || group.label === category.value);
  partType.replaceChildren(allTypes, ...groups);
  partType.value = selected;
  if (partType.selectedIndex === -1) partType.value = '';
}

showTypes();
category.addEventListener('change', () => {
  partType.value = '';
  showTypes();
});
partType.addEventListener('change', () => {
  if (!category.value && partType.value) {
    category.value = partType.selectedOptions[0].parentElement.label;
    showTypes();
  }
});

const controls = filters.querySelectorAll('input, select');
// The category and type are already visible in the mobile navigation.
const hasFilters = [...controls].some(field => field !== category && field !== partType &&
  (field.tagName === 'SELECT' ? field.selectedIndex > 0 : field.value));

// Keep collapsed fields in the GET request but out of the tab order, even while closing.
function syncDrawer() {
  filters.inert = mobile.matches && toggle.getAttribute('aria-expanded') === 'false';
}

toggle.hidden = false;
toggle.setAttribute('aria-expanded', String(hasFilters));
syncDrawer();
mobile.addEventListener('change', syncDrawer);
toggle.addEventListener('click', () => {
  toggle.dataset.touched = '';
  toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
  syncDrawer();
});

input.setAttribute('role', 'combobox');
input.setAttribute('aria-autocomplete', 'list');
input.setAttribute('aria-controls', list.id);
input.setAttribute('aria-expanded', 'false');

let timer;
let request;
let active = -1;

function closeList() {
  clearTimeout(timer);
  request?.abort();
  active = -1;
  input.removeAttribute('aria-activedescendant');
  input.setAttribute('aria-expanded', 'false');
  list.hidden = true;
  statusText.textContent = '';
}

function choose(code) {
  input.value = code;
  // A selected suggestion searches for its code, even after a description lookup.
  if (form.elements.scope.value === 'description') form.elements.scope.value = 'all';
  closeList();
  form.requestSubmit();
}

async function suggest() {
  const params = new URLSearchParams(new FormData(form));
  params.set('suggest', '1');
  request = new AbortController();
  const { signal } = request;
  try {
    const response = await fetch('/trade?' + params, { signal, redirect: 'error' });
    if (!response.ok) return;
    const items = await response.json();
    if (signal.aborted || !items.length || document.activeElement !== input) return;
    list.replaceChildren();
    for (const { partNumber, description } of items) {
      const row = document.createElement('li');
      row.id = 'suggestion-' + list.children.length;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.dataset.code = partNumber;
      const code = document.createElement('strong');
      code.textContent = partNumber;
      const label = document.createElement('span');
      label.textContent = description;
      row.append(code, label);
      row.addEventListener('mousedown', event => event.preventDefault());
      row.addEventListener('click', () => choose(partNumber));
      list.append(row);
    }
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    statusText.textContent = items.length + (items.length === 1 ? ' suggestion.' : ' suggestions.') +
      ' Use the arrow keys to select a part.';
  } catch {
    // A cancelled or unavailable suggestion must never prevent manual search.
    if (!signal.aborted) closeList();
  }
}

input.addEventListener('input', event => {
  closeList();
  if (!event.isComposing && input.value.trim().length >= 2) timer = setTimeout(suggest, 250);
});
input.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    if (!list.hidden) event.preventDefault();
    closeList();
    return;
  }
  if (list.hidden) return;
  const rows = list.children;
  if (event.key === 'Enter' && active >= 0) {
    event.preventDefault();
    choose(rows[active].dataset.code);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (active >= 0) rows[active].setAttribute('aria-selected', 'false');
    active = event.key === 'ArrowDown' ? (active + 1) % rows.length : (active <= 0 ? rows.length : active) - 1;
    rows[active].setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', rows[active].id);
    rows[active].scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }
});
input.addEventListener('blur', closeList);
form.addEventListener('submit', closeList);
window.addEventListener('pagehide', closeList);

// Keep the native number input and its range validation available without JavaScript.
for (const picker of document.querySelectorAll('.quantity-stepper')) {
  const quantity = picker.querySelector('input');
  const less = picker.querySelector('[data-step="-1"]');
  const more = picker.querySelector('[data-step="1"]');
  let pulse;
  function updateButtons() {
    less.disabled = quantity.disabled || quantity.valueAsNumber <= Number(quantity.min);
    more.disabled = quantity.disabled || quantity.valueAsNumber >= Number(quantity.max);
  }
  for (const button of [less, more]) {
    button.addEventListener('click', () => {
      quantity.stepUp(Number(button.dataset.step));
      updateButtons();
      pulse?.cancel();
      if (allowMotion.matches) {
        pulse = quantity.animate?.([{ backgroundColor: '#d7ecdf' }, { backgroundColor: 'transparent' }],
          { duration: 180, easing: 'ease-out' });
      }
    });
    button.hidden = false;
  }
  quantity.addEventListener('input', updateButtons);
  updateButtons();
}
