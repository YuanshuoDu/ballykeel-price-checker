import { describe, expect, it } from 'vitest';
import type { Order } from '../src/commerce.js';
import { printOrderView } from '../src/print-order.js';

const order: Order = {
  id: '5c42eaa0-4c8f-4bb9-9976-9ec983ad5b2b',
  customerName: 'Smith & Sons', customerEmail: 'smith@demo.example',
  fulfilment: 'Delivery', status: 'Dispatched', tier: 'Bronze',
  createdAt: 1767225600, updatedAt: 1767268800,
  address: {
    id: 'delivery', isDefault: true, version: 1, recipient: 'A. Smith',
    line1: '12 Demo Street', line2: '', city: 'Fermoy', county: 'Cork',
    postcode: 'P61 AB12', phone: '021 000 0000',
  },
  items: [{
    partNumber: 'BRK-1042', description: 'Brake pads', quantity: 2,
    tradeUnitCents: 4680, salePercent: 20, unitPriceCents: 3744, lineTotalCents: 7488,
  }, {
    partNumber: 'FLT-0310', description: 'Oil filter', quantity: 1,
    tradeUnitCents: 896, salePercent: null, unitPriceCents: 896, lineTotalCents: 896,
  }],
  itemCount: 3, listTotalCents: 11395, tradeSubtotalCents: 10256, partsSubtotalCents: 8384,
  couponCode: 'SAVE10', couponDiscountCents: 838, totalCents: 7546,
  vatRatePercent: 23, vatCents: 1736, totalInclVatCents: 9282,
};

describe('printable order summary', () => {
  it('presents the order snapshot with delivery, item prices, savings and recorded VAT', () => {
    const html = printOrderView(order);
    for (const text of [
      'Ballykeel', 'Motor Factors', order.id, 'Dispatched', '2026-01-01T00:00:00.000Z',
      'Smith &amp; Sons', 'smith@demo.example', 'A. Smith', '12 Demo Street, Fermoy, Cork, P61 AB12',
      '021 000 0000', 'BRK-1042', '20% off €46.80', '€37.44', '€74.88', 'FLT-0310', '€8.96',
      '3 items', 'Bronze discount', '-€11.39', 'Part discounts', '-€18.72', 'Coupon SAVE10', '-€8.38',
      'Total ex VAT', '€75.46', 'VAT (23%)', '€17.36', 'Total incl. VAT', '€92.82',
    ]) expect(html).toContain(text);
    expect(html).toContain(`href="/staff/orders/${order.id}"`);
    expect(html).toContain('id="print-order"');
    expect(html).not.toContain('<form');
  });

  it('keeps historical collection totals ex VAT and makes cancellation visible', () => {
    const html = printOrderView({
      ...order, status: 'Cancelled', fulfilment: 'Collection', address: null,
      vatRatePercent: null, vatCents: null, totalInclVatCents: null,
    });
    expect(html).toContain('Cancelled');
    expect(html).toContain('Collect at Ballykeel');
    expect(html).toContain('Total ex VAT</dt><dd>€75.46');
    expect(html).toContain('VAT was not recorded for this order.');
    expect(html).not.toMatch(/incl\. VAT|VAT \(|Delivery|undefined|null/);
  });

  it('distinguishes recorded zero VAT from a missing VAT snapshot', () => {
    const html = printOrderView({
      ...order, couponDiscountCents: order.partsSubtotalCents, couponCode: 'GIFT',
      totalCents: 0, vatCents: 0, totalInclVatCents: 0,
    });
    expect(html).toContain('VAT (23%)</dt><dd>€0.00');
    expect(html).toContain('Total incl. VAT</dt><dd>€0.00');
  });

  it('escapes user-supplied values and preserves every line of a long order', () => {
    const html = printOrderView({
      ...order, customerName: '<script>', couponCode: '<script>',
      address: { ...order.address!, recipient: '<script>' },
      items: Array.from({ length: 100 }, (_, i) => ({
        ...order.items[1], partNumber: 'TEST-' + i, description: '<script>',
      })),
    });
    expect(html).not.toContain('<script>');
    expect(html.match(/&lt;script&gt;/g)).toHaveLength(103);
    expect(html.match(/scope="row"/g)).toHaveLength(100);
    expect(html).toContain('TEST-99');
  });
});
