// Both search forms include all groups in the HTML for browsers without JavaScript.
(() => {
  const category = document.getElementById('category');
  const partType = document.getElementById('part-type');
  if (!category || !partType) return;
  const allTypes = partType.options[0];
  const groups = [...partType.querySelectorAll('optgroup')];

  function showTypes() {
    const selected = partType.value;
    const available = groups.filter(group => !category.value || group.label === category.value);
    partType.replaceChildren(allTypes, ...available);
    partType.value = selected;
    if (partType.selectedIndex === -1) partType.value = '';
  }

  // A user can select a type before this deferred script has loaded.
  function syncSelection() {
    if (!category.value && partType.value) {
      category.value = partType.selectedOptions[0].parentElement.label;
    }
    showTypes();
  }

  syncSelection();
  category.addEventListener('change', () => {
    partType.value = '';
    showTypes();
  });
  partType.addEventListener('change', syncSelection);
  window.addEventListener('pageshow', event => { if (event.persisted) syncSelection(); });

  // A stock card also applies any edits made since the last search.
  const cards = document.querySelectorAll('.inventory-metrics a[data-stock]');
  if (!cards.length) return;
  const form = category.form;
  function syncCards() {
    const url = new URL(form.action);
    const params = new URLSearchParams(new FormData(form));
    for (const key of ['q', 'category', 'type']) {
      if (!params.get(key)) params.delete(key);
    }
    if (params.get('sort') === 'part') params.delete('sort');
    for (const card of cards) {
      if (card.dataset.stock === 'all') params.delete('stock');
      else params.set('stock', card.dataset.stock);
      url.search = params.toString();
      card.href = url.href;
    }
  }
  form.addEventListener('input', syncCards);
  form.addEventListener('change', syncCards);
  window.addEventListener('pageshow', syncCards);
})();
