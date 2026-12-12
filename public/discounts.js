// Preview only. The server independently prices every part, cart and order.
const percentage = document.getElementById('discount-percent');
if (percentage) {
  const caption = document.querySelector('.discount-price-preview .help');
  const prices = document.querySelectorAll('[data-trade-cents]');
  const money = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
  const refresh = () => {
    const amount = percentage.validity.valid ? percentage.valueAsNumber : 0;
    for (const cell of prices) {
      const base = Number(cell.dataset.tradeCents);
      const price = Math.floor((base * (100 - amount) + 50) / 100);
      cell.querySelector('del').hidden = price === base;
      cell.querySelector('strong').textContent = money.format(price / 100);
    }
    caption.textContent = amount
      ? 'Prices with ' + amount + '% off the trade price, ex VAT. Save to update the rule.'
      : 'Trade prices before the part discount, ex VAT.';
  };
  percentage.addEventListener('input', refresh);
  window.addEventListener('pageshow', () => {
    if (percentage.value !== percentage.defaultValue) refresh();
  });
}
