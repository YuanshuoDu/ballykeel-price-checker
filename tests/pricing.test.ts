import { describe, expect, it } from "vitest";
import { isTier, orderVat, tradePriceCents, type Tier } from "../src/pricing";

describe("Irish VAT on the discounted order", () => {
  it.each([[0, 0], [2, 0], [3, 1], [50, 12], [1613, 371], [989_999_990_100, 227_699_997_723]])(
    "rounds once for a net amount of %i cents", (net, tax) => {
      expect(orderVat(net)).toEqual({ vatRatePercent: 23, vatCents: tax, totalInclVatCents: net + tax });
    });
});

describe("ex-VAT trade pricing in cents", () => {
  it.each<[Tier, number]>([
    ["Bronze", 4680],
    ["Silver", 4420],
    ["Gold", 4160],
  ])("prices the same part for %s", (tier, expected) => {
    expect(tradePriceCents(5200, tier)).toBe(expected);
  });

  it("rounds half cents up and ordinary fractions to the nearest cent", () => {
    expect(tradePriceCents(995, "Bronze")).toBe(896);
    expect(tradePriceCents(995, "Silver")).toBe(846);
    expect(tradePriceCents(0, "Gold")).toBe(0);
  });

  it("recognises only the three configured tiers", () => {
    expect(isTier("Gold")).toBe(true);
    expect(isTier("gold")).toBe(false);
    expect(isTier("Staff")).toBe(false);
  });
});
