import { SEARCH_LIMIT, type Part } from './catalogue.js';
import { categories, classify, makes, typesByCategory, type Category } from './classification.js';
import type { Database } from './database.js';
import { makeMatcher, type Scope } from './matching.js';
import { tradePriceCents, type Tier } from './pricing.js';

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
  category: Category | '';
  partType: string;
  make: string;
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
  partType: string;
};

export type CatalogueCounts = {
  total: number;
  categories: Map<Category, number>;
  types: Map<string, number>;
  makes: Map<string, number>;
};

export type SearchPage = {
  counts: CatalogueCounts;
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
  const category = categories.find(c => c === params.get('category'));
  const partType = params.get('type') ?? '';
  const parent = categories.find(c => typesByCategory[c].includes(partType));
  const make = params.get('make') ?? '';
  const sort = params.get('sort') ?? '';
  const page = params.get('page') ?? '';
  return {
    query: (params.get('q') ?? '').trim().slice(0, 100),
    scope: scope === 'code' || scope === 'description' ? scope : 'all',
    category: category ?? parent ?? '',
    partType: parent && (!category || category === parent) ? partType : '',
    make: make === 'Unspecified' || makes.includes(make) ? make : '',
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
  if (filters.partType) params.set('type', filters.partType);
  if (filters.make) params.set('make', filters.make);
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
  const counts: CatalogueCounts = { total: 0, categories: new Map(), types: new Map(), makes: new Map() };
  const empty = { parts: [], total: 0, page: 1, pages: 0, counts };
  const lower = cents(filters.min, 0);
  const upper = cents(filters.max, Infinity);
  let error: string | undefined;
  if (Number.isNaN(lower) || Number.isNaN(upper)) {
    error = 'Enter prices from 0 to 999999.99 with up to two decimal places.';
  } else if (lower > upper) {
    error = 'The minimum price must be at most the maximum price.';
  }
  if (suggest && (error || filters.query.length < 2)) return empty;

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
    const { category, partType, make } = classify(description);
    const vehicle = make || 'Unspecified';
    // Browsing links show totals for the whole catalogue, independent of the current search.
    if (!suggest) {
      counts.total++;
      counts.categories.set(category, (counts.categories.get(category) ?? 0) + 1);
      counts.types.set(partType, (counts.types.get(partType) ?? 0) + 1);
      counts.makes.set(vehicle, (counts.makes.get(vehicle) ?? 0) + 1);
    }
    if (error) continue;
    const rank = score(part);
    const priceCents = tradePriceCents(part.listPriceCents, tier);
    const inStock = part.stock > 0;
    if ((filters.inStockOnly && !inStock) || (filters.category && category !== filters.category) ||
        (filters.partType && partType !== filters.partType) || (filters.make && vehicle !== filters.make) ||
        priceCents < lower || priceCents > upper) {
      if (Number.isFinite(rank)) excluded++;
    } else if (Number.isFinite(rank)) {
      matches.push({ rank, item: { partNumber, description, inStock, priceCents, category, partType } });
    } else if (!suggest) {
      eligible.push(part);
    }
  }
  if (error) return { ...empty, error };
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
  return { parts: matches.slice(start, start + (suggest ? 5 : SEARCH_LIMIT)).map(m => m.item), total, page, pages, counts };
}
