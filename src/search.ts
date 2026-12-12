import { SEARCH_LIMIT, type Part } from './catalogue.js';
import type { Database } from './database.js';
import { makeMatcher, type Scope } from './matching.js';
import { tradePriceCents, type Tier } from './pricing.js';

// Derive a browsing aid from the live CSV description. No extra columns are required.
const categoryRules = [
  ['Brakes', /\b(?:brakes?|braking|calipers?)\b/i],
  ['Filters', /\bfilters?\b/i],
  ['Electrical', /\b(?:batter(?:y|ies)|bulbs?|spark plugs?|alternators?|starters?|headlamps?|fuses?)\b/i],
  ['Engine', /\b(?:engine|timing|water pump|coolant|oil|belts?|radiators?)\b/i],
  ['Exhaust', /\b(?:exhaust|silencer|muffler)\b/i],
  ['Suspension', /\b(?:suspension|shock absorbers?|springs?|ball joints?|control arms?|tie rods?)\b/i],
  ['Transmission', /\b(?:clutch(?:es)?|gearbox|flywheel|transmission)\b/i],
  ['Wipers', /\bwipers?\b/i],
] as const;
type Category = typeof categoryRules[number][0] | 'Other';
export const categories: readonly string[] = [...categoryRules.map(([name]) => name), 'Other'];
export const sorts = {
  relevance: 'Best match',
  'price-asc': 'Lowest price',
  'price-desc': 'Highest price',
  stock: 'In stock first',
  code: 'Part number',
} as const;

export type Filters = {
  query: string;
  scope: Scope;
  category: string;
  inStockOnly: boolean;
  min: string;
  max: string;
  sort: keyof typeof sorts;
  page: number;
};

export type TradePart = {
  partNumber: string;
  description: string;
  priceCents: number;
  inStock: boolean;
  category: Category;
};

export type SearchPage = {
  parts: TradePart[];
  total: number;
  page: number;
  pages: number;
  error?: string;
  correction?: string;
  excluded?: number;
};

export function readFilters(params: URLSearchParams): Filters {
  const scope = params.get('scope');
  const category = params.get('category') ?? '';
  const sort = params.get('sort') ?? '';
  const page = params.get('page') ?? '';
  return {
    query: (params.get('q') ?? '').trim().slice(0, 100),
    scope: scope === 'code' || scope === 'description' ? scope : 'all',
    category: categories.includes(category) ? category : '',
    inStockOnly: params.get('stock') === '1',
    min: (params.get('min') ?? '').trim().slice(0, 20),
    max: (params.get('max') ?? '').trim().slice(0, 20),
    sort: Object.hasOwn(sorts, sort) ? sort as Filters['sort'] : 'relevance',
    page: /^[1-9]\d{0,7}$/.test(page) ? Number(page) : 1,
  };
}

export function searchLink(filters: Partial<Filters>): string {
  const params = new URLSearchParams();
  if (filters.query) params.set('q', filters.query);
  if (filters.scope && filters.scope !== 'all') params.set('scope', filters.scope);
  if (filters.category) params.set('category', filters.category);
  if (filters.inStockOnly) params.set('stock', '1');
  if (filters.min) params.set('min', filters.min);
  if (filters.max) params.set('max', filters.max);
  if (filters.sort && filters.sort !== 'relevance') params.set('sort', filters.sort);
  if (filters.page && filters.page > 1) params.set('page', String(filters.page));
  return params.toString() ? '/trade?' + params.toString() : '/trade';
}

function cents(value: string, fallback: number): number {
  if (!value) return fallback;
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(value)) return NaN;
  const [whole, fraction = ''] = value.split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

// Suggest one edit or adjacent transposition in a word. Never rewrite a part number.
function closeWord(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (a[i] === b[i]) i++;
  if (a.length !== b.length) {
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  }
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function suggestCorrection(filters: Filters, eligible: Part[]): string | undefined {
  if (filters.scope === 'code') return;
  const terms = filters.query.toLowerCase().split(/\s+/);
  for (const [index, term] of terms.entries()) {
    if (!/^[a-z]{4,24}$/.test(term)) continue;
    for (const part of eligible) {
      const words = part.description.toLowerCase().match(/[a-z]{4,}/g) ?? [];
      for (const word of words) {
        if (!closeWord(term, word)) continue;
        const phrase = terms.with(index, word).join(' ');
        if (Number.isFinite(makeMatcher(phrase, filters.scope)(part))) return phrase;
      }
    }
  }
}

export async function findParts(db: Database, filters: Filters, tier: Tier, suggest = false): Promise<SearchPage> {
  const empty = { parts: [], total: 0, page: 1, pages: 0 };
  const lower = cents(filters.min, 0);
  const upper = cents(filters.max, Infinity);
  if (Number.isNaN(lower) || Number.isNaN(upper)) {
    return { ...empty, error: 'Enter prices from 0 to 999999.99 with up to two decimal places.' };
  }
  if (lower > upper) return { ...empty, error: 'The minimum price must be at most the maximum price.' };
  if (suggest && filters.query.length < 2) return empty;

  // A single read keeps ranking, totals and suggestions on the same small catalogue snapshot.
  const { results } = await db.prepare(`
    SELECT part_number AS partNumber, description, list_price_cents AS listPriceCents, stock
    FROM parts ORDER BY part_number
  `).all<Part>();
  const score = makeMatcher(filters.query, filters.scope);
  const matches: { item: TradePart; rank: number }[] = [];
  const eligible: Part[] = [];
  let excluded = 0;
  for (const part of results) {
    const { partNumber, description } = part;
    const rank = score(part);
    const priceCents = tradePriceCents(part.listPriceCents, tier);
    const inStock = part.stock > 0;
    const category = categoryRules.find(([, pattern]) => pattern.test(description))?.[0] ?? 'Other';
    if ((filters.inStockOnly && !inStock) || (filters.category && category !== filters.category) ||
        priceCents < lower || priceCents > upper) {
      if (Number.isFinite(rank)) excluded++;
    } else if (Number.isFinite(rank)) {
      matches.push({ rank, item: { partNumber, description, inStock, priceCents, category } });
    } else if (!suggest) {
      eligible.push(part);
    }
  }
  if (!matches.length) {
    if (!suggest && excluded) return { ...empty, excluded };
    const correction = suggest ? undefined : suggestCorrection(filters, eligible);
    return correction ? { ...empty, correction } : empty;
  }

  // Stable sort preserves part number order for ties, including equal rounded prices.
  matches.sort((a, b) => {
    switch (filters.sort) {
      case 'price-asc': return a.item.priceCents - b.item.priceCents;
      case 'price-desc': return b.item.priceCents - a.item.priceCents;
      case 'stock': return Number(b.item.inStock) - Number(a.item.inStock) || a.rank - b.rank;
      case 'code': return 0;
      default: return a.rank - b.rank;
    }
  });
  const total = matches.length;
  const pages = Math.ceil(total / SEARCH_LIMIT);
  const page = suggest ? 1 : Math.max(1, Math.min(filters.page, pages));
  const start = (page - 1) * SEARCH_LIMIT;
  return { parts: matches.slice(start, start + (suggest ? 5 : SEARCH_LIMIT)).map(m => m.item), total, page, pages };
}
