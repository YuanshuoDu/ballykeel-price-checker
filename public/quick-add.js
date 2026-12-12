// Enhance the existing POST form. Only confirmed server writes change the cart.
(() => {
  const results = document.querySelector('.part-list');
  if (!results || !window.fetch || !window.AbortController) return;
  const badge = document.querySelector('.cart-count');
  const notice = document.querySelector('.add-confirmation');
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  let dismiss;
  let pulse;
  let pending;
  let destination;
  let failed = false;

  function confirmAddition(form, saved, amount) {
    const row = form.closest('.part-row');
    const indicator = row.querySelector('.cart-indicator');
    const input = form.elements.quantity;
    const remaining = Math.max(0, Math.min(99, saved.stock) - saved.quantity);
    const stock = row.querySelector('.stock-count');
    if (Number(stock.textContent) !== saved.stock) {
      // The server accepted this line, so the part is still available.
      const low = saved.stock <= Number(results.dataset.lowStock);
      stock.textContent = saved.stock;
      stock.parentElement.replaceChildren(low ? 'Only ' : '', stock, low ? ' left' : ' units');
      row.querySelector('.stock').className = low ? 'stock stock-low' : 'stock stock-available';
    }
    form.elements.previous.value = String(saved.quantity);
    input.min = input.value = remaining ? '1' : '0';
    input.max = String(remaining);
    input.disabled = !remaining;
    form.querySelector('[type=submit]').disabled = !remaining;
    badge.textContent = saved.itemCount;
    results.querySelector('.cart-indicator [role=status]')?.removeAttribute('role');
    indicator.hidden = false;
    indicator.firstElementChild.setAttribute('role', 'status');
    indicator.firstElementChild.textContent = saved.quantity + ' in cart';

    // Keep filters and the current scroll position without following a fragment.
    const url = new URL(location.href);
    url.searchParams.set('added', saved.partNumber);
    url.hash = 'part-' + encodeURIComponent(saved.partNumber);
    history.replaceState(history.state, '', url);

    clearTimeout(dismiss);
    notice.textContent = amount + ' × ' + saved.partNumber + ' added to cart';
    notice.classList.toggle('above', form.getBoundingClientRect().bottom > innerHeight - 100);
    notice.classList.add('shown');
    dismiss = setTimeout(() => notice.classList.remove('shown'), 2400);
    pulse?.cancel();
    if (motion.matches) {
      pulse = badge.animate?.([{ transform: 'scale(1)' }, { transform: 'scale(1.22)' }, { transform: 'scale(1)' }],
        { duration: 290, easing: 'ease-out' });
    }
  }

  function showError(form, message) {
    failed = true;
    notice.classList.remove('shown');
    const error = document.createElement('p');
    error.className = 'add-error';
    error.setAttribute('role', 'alert');
    const refresh = document.createElement('a');
    refresh.href = location.pathname + location.search;
    refresh.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      location.reload();
    });
    refresh.textContent = 'Refresh catalogue';
    error.append(message + ' ', refresh);
    form.closest('.part-row').append(error);
  }

  async function save(form, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(form.action, {
        method: 'POST', body, headers: { Accept: 'application/json' },
        redirect: 'manual', signal: controller.signal,
      });
      if (response.type === 'opaqueredirect' || response.status === 403) {
        showError(form, 'Your session changed. Sign in again to continue.');
        return;
      }
      const saved = await response.json();
      if (!response.ok) {
        showError(form, saved.message || 'The part could not be added.');
        return;
      }
      if (saved.partNumber !== body.get('partNumber') || !Number.isInteger(saved.quantity) ||
          !Number.isInteger(saved.stock) || !Number.isInteger(saved.itemCount)) {
        throw new Error('Invalid cart response');
      }
      confirmAddition(form, saved, body.get('quantity'));
    } catch {
      // A network failure may occur after the server committed. Never replay a POST.
      showError(form, 'Could not confirm the update. Check your cart before trying again.');
    } finally {
      clearTimeout(timeout);
      form.removeAttribute('aria-busy');
      form.querySelector('[type=submit]').removeAttribute('aria-disabled');
      const input = form.elements.quantity;
      input.readOnly = false;
      input.dispatchEvent(new Event('input'));
    }
  }

  results.addEventListener('submit', event => {
    const form = event.target;
    if (!form.matches('.buy-part') || event.defaultPrevented) return;
    event.preventDefault();
    if (form.hasAttribute('aria-busy') || form.elements.quantity.disabled || destination) return;
    const body = new URLSearchParams(new FormData(form));
    form.closest('.part-row').querySelector('.add-error')?.remove();
    form.setAttribute('aria-busy', 'true');
    form.querySelector('[type=submit]').setAttribute('aria-disabled', 'true');
    form.elements.quantity.readOnly = true;
    for (const step of form.querySelectorAll('[data-step]')) step.disabled = true;

    // Serialize different rows so a slow response cannot overwrite a newer count.
    if (!pending) failed = false;
    const task = pending ? pending.then(() => save(form, body)) : save(form, body);
    pending = task;
    task.finally(() => {
      if (pending !== task) return;
      pending = null;
      const next = destination;
      destination = null;
      if (!failed) next?.();
    });
  });

  // A fast click on Cart or another catalogue page must see the latest save.
  document.addEventListener('click', event => {
    if (!pending || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (!link || link.target || link.origin !== location.origin || link.getAttribute('href').startsWith('#')) return;
    event.preventDefault();
    destination = () => location.assign(link.href);
  });
  document.querySelector('.search-form').addEventListener('submit', event => {
    if (!pending || event.defaultPrevented) return;
    event.preventDefault();
    destination = () => event.target.requestSubmit();
  });
})();
