// Native navigation keeps the server's latest prices, stock, photos and session checks.
(() => {
  const root = document.documentElement;
  const key = 'ballykeel:position';
  const views = document.querySelector('.view-switch');
  const selected = views?.querySelector('[aria-current]');
  let loading;

  function reset() {
    clearTimeout(loading);
    root.removeAttribute('data-loading');
    if (selected) {
      views.querySelector('[aria-current]')?.removeAttribute('aria-current');
      selected.setAttribute('aria-current', 'page');
    }
  }

  // Only keep the position for the next matching navigation in this tab.
  // Never store part numbers, search terms, form values or credentials here.
  function remember(action, anchor, keyboard = false) {
    try {
      sessionStorage.setItem(key, JSON.stringify({
        action, y: scrollY, top: anchor?.getBoundingClientRect().top, keyboard, at: Date.now(),
      }));
      return true;
    } catch { return false; }
  }

  function restore() {
    let position;
    try {
      position = JSON.parse(sessionStorage.getItem(key));
      sessionStorage.removeItem(key);
    } catch { return; }
    if (!position || Date.now() - position.at > 30000 ||
        performance.getEntriesByType('navigation')[0]?.type !== 'navigate') return;
    const params = new URLSearchParams(location.search);
    let anchor;
    if (views && params.get('view') === position.action) {
      anchor = views;
      if (position.keyboard) selected.focus({ preventScroll: true });
    } else if (location.pathname === '/cart' && params.get('notice') === position.action) {
      anchor = document.querySelector(position.action === 'applied' || position.action === 'cleared'
        ? '.offers' : '.cart-layout');
    }
    if (!anchor || !Number.isFinite(position.top)) return;
    const shift = anchor.getBoundingClientRect().top + scrollY - position.top;
    window.scrollTo({ top: position.y < 8 ? 0 : shift, behavior: 'instant' });
  }

  views?.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || document.querySelector('.buy-part[aria-busy]')) return;
    if (link === selected) {
      event.preventDefault();
      return;
    }
    const url = new URL(link.href);
    if (!remember(url.searchParams.get('view'), views, event.detail === 0)) return;
    // The fallback anchor is for full navigations without position restoration.
    event.preventDefault();
    url.hash = '';
    selected.removeAttribute('aria-current');
    link.setAttribute('aria-current', 'page');
    location.assign(url);
  });

  document.querySelector('.cart-main')?.addEventListener('submit', event => {
    if (event.defaultPrevented) return;
    const action = event.submitter?.getAttribute('formaction') || event.target.getAttribute('action');
    const notice = {
      '/cart/update': 'updated', '/cart/remove': 'removed',
      '/cart/coupon': 'applied', '/cart/coupon/remove': 'cleared',
    }[action];
    if (notice) remember(notice, event.target.closest('.offers, .cart-layout'));
  });

  window.navigation?.addEventListener('navigate', event => {
    if (event.hashChange || event.downloadRequest || event.destination.sameDocument) return;
    clearTimeout(loading);
    loading = setTimeout(() => root.setAttribute('data-loading', ''), 180);
    event.signal.addEventListener('abort', reset, { once: true });
  });
  window.navigation?.addEventListener('navigateerror', reset);
  window.addEventListener('pageshow', event => { if (event.persisted) reset(); });
  restore();
})();
