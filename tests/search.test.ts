import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SEARCH_LIMIT } from '../src/catalogue';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { findParts, readFilters, searchLink } from '../src/search';

describe('trade catalogue search', () => {
  let sqlite: DatabaseSync;
  let db: SqliteDatabase;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(readFileSync('migrations/0001_schema.sql', 'utf8'));
    db = new SqliteDatabase(sqlite);
  });

  afterEach(() => sqlite.close());

  function add(code: string, description: string, stock = 1) {
    sqlite.prepare('INSERT INTO parts (part_number, description, list_price_cents, stock) VALUES (?, ?, 995, ?)')
      .run(code, description, stock);
  }

  function search(query: string, stock: boolean, page: number) {
    return findParts(db, { ...readFilters(new URLSearchParams()), query, inStockOnly: stock, page }, 'Bronze');
  }

  it('finds compact codes and requires every term across the part number and description', async () => {
    add('BRK-1042', 'Front brake pads Ford Focus');
    add('BRK-1043', 'Rear brake pads Ford Focus');
    add('FLT-1042', 'Front filter Ford Focus');
    for (const query of ['brk1042', ' BrK   1042 ', 'FOCUS brk front', 'pads 1042 Ford']) {
      expect(await search(query, false, 1)).toEqual({
        parts: [{ partNumber: 'BRK-1042', description: 'Front brake pads Ford Focus', priceCents: 896, inStock: true, category: 'Brakes' }],
        total: 1, page: 1, pages: 1,
      });
    }
  });

  it('treats punctuation literally, including SQL wildcards and apostrophes', async () => {
    add('SET_1', "Driver's kit, 50% larger");
    add('SET-1', 'Drivers kit, 500 larger');
    for (const query of ['_', '50%', "driver's", 'set_1']) {
      const { parts } = await search(query, false, 1);
      expect(parts.map(part => part.partNumber)).toEqual(['SET_1']);
    }
  });

  it('ranks exact codes before compact matches, prefixes and other matches', async () => {
    add('Z-123', 'Cap');
    add('Z123-A', 'Cap');
    add('A000', 'Fits the Z123');
    add('Z123', 'Cap');
    add('B-Z123', 'Cap');
    const { parts } = await search('z123', false, 1);
    expect(parts.map(part => part.partNumber)).toEqual(['Z123', 'Z-123', 'Z123-A', 'A000', 'B-Z123']);
  });

  it('browses and filters before counting, with stable pages and out-of-range handling', async () => {
    add('A', 'Clip', 0);
    const codes = Array.from({ length: SEARCH_LIMIT + 1 }, (_, i) => `B-${String(i).padStart(3, '0')}`);
    for (const code of codes) add(code, 'Clip');
    expect((await search('  ', false, 1)).total).toBe(codes.length + 1);
    const first = await search('', true, -1);
    const last = await search('clip', true, 9999);
    expect(first).toMatchObject({ total: codes.length, page: 1, pages: 2 });
    expect(first.parts).toHaveLength(SEARCH_LIMIT);
    expect(last).toMatchObject({ total: codes.length, page: 2, pages: 2 });
    expect([...first.parts, ...last.parts].map(part => part.partNumber)).toEqual(codes);
  });

  it('returns an empty first page when no stocked part matches', async () => {
    add('WPR-2400', 'Wiper blade', 0);
    expect(await search('wiper', true, 4)).toEqual({ parts: [], total: 0, page: 1, pages: 0, excluded: 1 });
  });

  it('round-trips the filters and discards unrelated or invalid parameters', () => {
    const url = new URL('https://portal.example/trade?q=AT%26T&category=Filters&scope=code&stock=1&min=0&max=20&sort=price-asc&page=2&tier=Gold');
    const filters = readFilters(url.searchParams);
    const link = searchLink(filters);
    expect(link).not.toContain('tier');
    expect(readFilters(new URL(link, url).searchParams)).toEqual(filters);
    expect(readFilters(new URLSearchParams('category=Unknown&scope=ALL&sort=constructor&page=-1')))
      .toMatchObject({ category: '', scope: 'all', sort: 'relevance', page: 1 });
  });

  it('uses the rounded account price for both limits, including a zero maximum', async () => {
    add('A', 'Oil filter');
    add('B', 'Bolt');
    sqlite.exec("UPDATE parts SET list_price_cents = 0 WHERE part_number = 'B'");
    const limits = readFilters(new URLSearchParams('min=8,96&max=8.96'));
    const bronze = await findParts(db, limits, 'Bronze');
    expect(bronze.parts.map(p => p.partNumber)).toEqual(['A']);
    expect((await findParts(db, limits, 'Gold')).total).toBe(0);
    const free = readFilters(new URLSearchParams('max=0'));
    expect((await findParts(db, free, 'Silver')).parts[0]).toMatchObject({ category: 'Other', priceCents: 0 });
  });

  it('rejects invalid price ranges without falling back to an unfiltered search', async () => {
    add('A', 'Oil filter');
    for (const params of ['min=20&max=10', 'min=-1', 'max=8.999', 'min=0x100', 'min=1e2', 'max=1000000']) {
      const result = await findParts(db, readFilters(new URLSearchParams(params)), 'Gold');
      expect(result.error).toBeTruthy();
      expect(result.parts).toEqual([]);
    }
  });

  it('limits suggestions and orders all matches before pagination', async () => {
    for (let i = 0; i < 50; i++) add('FLT-' + i, 'Oil filter VW Golf', i % 2);
    sqlite.exec("UPDATE parts SET list_price_cents = 3000 WHERE part_number = 'FLT-9'");
    const filters = readFilters(new URLSearchParams('q=Volkswagen&category=Filters&sort=price-desc'));
    const choices = await findParts(db, filters, 'Gold', true);
    expect(choices.parts).toHaveLength(5);
    expect(choices.parts[0]).toMatchObject({ partNumber: 'FLT-9', priceCents: 2400 });
    expect((await findParts(db, { ...filters, query: 'V' }, 'Gold', true)).parts).toEqual([]);
    const stocked = await findParts(db, { ...filters, sort: 'stock' }, 'Gold');
    expect(stocked.parts.slice(0, 25).every(p => p.inStock)).toBe(true);
    expect(stocked.parts[25].inStock).toBe(false);
  });

  it('offers only real, eligible word corrections and never silently replaces input', async () => {
    add('A', 'Front brake pads Focus');
    add('B', 'Battery Corolla', 0);
    expect(await search('brkae Focus', false, 1)).toMatchObject({ parts: [], correction: 'brake focus' });
    for (const q of ['brkae Corolla', 'brk1043', 'battrey', 'focuss VW']) {
      expect((await search(q, true, 1)).correction).toBeUndefined();
    }
  });
});
