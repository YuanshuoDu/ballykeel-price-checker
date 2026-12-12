export const TIERS = ["Bronze", "Silver", "Gold"] as const;
export type Tier = (typeof TIERS)[number];

export const discount: Readonly<Record<Tier, number>> = { Bronze: 10, Silver: 15, Gold: 20 };

export function isTier(value: string): value is Tier {
  return TIERS.some((tier) => tier === value);
}

export function tradePriceCents(listPriceCents: number, tier: Tier): number {
  // Integer arithmetic. Round to the nearest cent, with half cents rounded up.
  return Math.floor((listPriceCents * (100 - discount[tier]) + 50) / 100);
}
