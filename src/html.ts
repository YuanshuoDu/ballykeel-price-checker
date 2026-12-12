const currency = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });

export function h(value: string | number): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function euros(cents: number): string {
  return currency.format(cents / 100);
}
