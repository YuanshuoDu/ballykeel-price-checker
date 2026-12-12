export const TIERS = ["Bronze", "Silver", "Gold"] as const;
export type Tier = (typeof TIERS)[number];

export const discount: Readonly<Record<Tier, number>> = { Bronze: 10, Silver: 15, Gold: 20 };

// Domestic Irish motor parts. Apply VAT once to the discounted order subtotal.
export const VAT_RATE_PERCENT = 23;

export function orderVat(netCents: number) {
  const vatCents = Math.floor((netCents * VAT_RATE_PERCENT + 50) / 100);
  return { vatRatePercent: VAT_RATE_PERCENT, vatCents, totalInclVatCents: netCents + vatCents };
}

export function isTier(value: string): value is Tier {
  return TIERS.some((tier) => tier === value);
}

export function tradePriceCents(listPriceCents: number, tier: Tier): number {
  return salePriceCents(listPriceCents, discount[tier]);
}

// Each unit is rounded at the tier price first and again at the sale price.
export function salePriceCents(tradeCents: number, percent: number): number {
  // Integer arithmetic. Round to the nearest cent, with half cents rounded up.
  return Math.floor((tradeCents * (100 - percent) + 50) / 100);
}
