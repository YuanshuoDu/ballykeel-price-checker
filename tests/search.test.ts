import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SEARCH_LIMIT } from '../src/catalogue';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { findParts, readFilters, searchLink } from '../src/search';
import { tradeContent } from '../src/trade-view';

describe('trade catalogue search', () => {
  let sqlite: DatabaseSync;
  let db: SqliteDatabase;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const migration of ['0001_schema', '0011_discounts', '0012_images']) {
      sqlite.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
    }
    db = new SqliteDatabase(sqlite);
  });

  afterEach(() => sqlite.close());

  function add(code: string, description: string, stock = 1, priceCents = 995) {
    sqlite.prepare('INSERT INTO parts (part_number, description, list_price_cents, stock) VALUES (?, ?, ?, ?)')
      .run(code, description, priceCents, stock);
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
        parts: [{
          partNumber: 'BRK-1042', description: 'Front brake pads Ford Focus', priceCents: 896,
          stock: 1, category: 'Brakes', partType: 'Brake pads', tradeCents: 896, salePercent: null, imageId: null,
        }],
        total: 1, page: 1, pages: 1,
        counts: {
          total: 3,
          categories: new Map([['Brakes', 2], ['Filters', 1]]),
          types: new Map([['Brake pads', 2], ['Other filters', 1]]),
          makes: new Map([['Ford', 3]]),
        },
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
    expect(await search('wiper', true, 4)).toEqual({
      parts: [], total: 0, page: 1, pages: 0, excluded: 1,
      counts: {
        total: 1,
        categories: new Map([['Wipers', 1]]),
        types: new Map([['Wiper blades', 1]]),
        makes: new Map([['Unspecified', 1]]),
      },
    });
  });

  it('round-trips the filters and discards unrelated or invalid parameters', () => {
    const url = new URL('https://portal.example/trade?q=AT%26T&category=Filters&type=Cabin+filters&make=Citroën&scope=code&stock=1&sale=1&view=grid&min=0&max=20&sort=price-asc&page=2&tier=Gold');
    const filters = readFilters(url.searchParams);
    expect(filters).toEqual({
      query: 'AT&T', category: 'Filters', partType: 'Cabin filters', make: 'Citroën', scope: 'code',
      inStockOnly: true, onSaleOnly: true, view: 'grid', min: '0', max: '20', sort: 'price-asc', page: 2,
    });
    const link = searchLink(filters);
    expect(link).not.toContain('tier');
    expect(readFilters(new URL(link, url).searchParams)).toEqual(filters);
    const invalid = readFilters(new URLSearchParams('category=Unknown&type=Unknown&make=Unknown&scope=ALL&sort=constructor&page=-1&sale=yes&view=tiles'));
    expect(invalid).toMatchObject({
      category: '', partType: '', make: '', scope: 'all', sort: 'relevance', page: 1, onSaleOnly: false, view: 'list',
    });
    expect(searchLink(invalid)).toBe('/trade');
  });

  it('infers a missing parent category but clears a type conflicting with an explicit one', () => {
    expect(readFilters(new URLSearchParams('type=Timing+belts&make=Land+Rover')))
      .toMatchObject({ category: 'Engine', partType: 'Timing belts', make: 'Land Rover' });
    expect(readFilters(new URLSearchParams('category=Brakes&type=Oil+filters&make=Unspecified')))
      .toMatchObject({ category: 'Brakes', partType: '', make: 'Unspecified' });
  });

  it('intersects query, type, make, stock and trade price while keeping whole-catalogue counts', async () => {
    add('A', 'Front cabin air filter VW Golf');
    add('B', 'Front air filter VW Golf');
    add('C', 'Front pollen filter Ford Focus');
    add('D', 'Front pollen filter Volkswagen Golf', 0);
    add('E', 'Front cabin filter VW Golf', 1, 1995);
    add('F', 'Pollen filter VW Polo');
    add('G', 'Trim clip');
    const filters = readFilters(new URLSearchParams({
      q: 'Front', category: 'Filters', type: 'Cabin filters', make: 'Volkswagen', stock: '1', min: '8.96', max: '8.96',
    }));
    const result = await findParts(db, filters, 'Bronze');
    expect(result.parts.map(part => part.partNumber)).toEqual(['A']);
    expect(result.counts).toEqual({
      total: 7,
      categories: new Map([['Filters', 6], ['Other', 1]]),
      types: new Map([['Cabin filters', 5], ['Air filters', 1], ['Other parts', 1]]),
      makes: new Map([['Volkswagen', 5], ['Ford', 1], ['Unspecified', 1]]),
    });
    const missing = await findParts(db, { ...filters, query: 'Nonexistent' }, 'Bronze');
    expect(missing.parts).toEqual([]);
    expect(missing.counts).toEqual(result.counts);
  });

  it('moves an unrecognised make out of Unspecified when an updated description identifies it', async () => {
    add('A', 'Universal wiper blade');
    add('B', 'Brake pads Ford');
    const filters = readFilters(new URLSearchParams('make=Unspecified'));
    const before = await findParts(db, filters, 'Gold');
    expect(before.parts.map(part => part.partNumber)).toEqual(['A']);
    sqlite.exec("UPDATE parts SET description = 'Brake disc Ford' WHERE part_number = 'A'");
    const after = await findParts(db, filters, 'Gold');
    expect(after.parts).toEqual([]);
    expect(after.counts).toEqual({
      total: 2,
      categories: new Map([['Brakes', 2]]),
      types: new Map([['Brake discs', 1], ['Brake pads', 1]]),
      makes: new Map([['Ford', 2]]),
    });
  });

  it('uses the rounded account price for both limits, including a zero maximum', async () => {
    add('A', 'Oil filter');
    add('B', 'Bolt', 1, 0);
    const limits = readFilters(new URLSearchParams('min=8,96&max=8.96'));
    const bronze = await findParts(db, limits, 'Bronze');
    expect(bronze.parts.map(p => p.partNumber)).toEqual(['A']);
    expect((await findParts(db, limits, 'Gold')).total).toBe(0);
    const free = readFilters(new URLSearchParams('max=0'));
    expect((await findParts(db, free, 'Silver')).parts[0]).toMatchObject({ category: 'Other', priceCents: 0 });
  });

  it('sorts and filters by the actual sale price after rounding the account discount', async () => {
    add('A', 'Oil filter', 2, 995);
    add('B', 'Air filter', 2, 900);
    sqlite.exec("INSERT INTO part_discounts (part_number, percent) VALUES ('A', 20)");
    const filters = readFilters(new URLSearchParams('q=filter&sort=price-asc'));
    const result = await findParts(db, filters, 'Bronze');
    expect(result.parts.map(part => part.partNumber)).toEqual(['A', 'B']);
    expect(result.parts[0]).toMatchObject({ tradeCents: 896, priceCents: 717, salePercent: 20 });
    const descending = await findParts(db, { ...filters, sort: 'price-desc' }, 'Bronze');
    expect(descending.parts.map(part => part.partNumber)).toEqual(['B', 'A']);
    const exact = { ...filters, min: '7.17', max: '7.17' };
    expect((await findParts(db, exact, 'Bronze')).parts).toEqual([result.parts[0]]);
    expect((await findParts(db, exact, 'Gold')).total).toBe(0);
    expect((await findParts(db, { ...filters, onSaleOnly: true }, 'Bronze', true)).parts).toEqual([result.parts[0]]);
  });

  it('excludes paused, future, expired and sub-cent promotions from sale results and badges', async () => {
    for (const code of ['ACTIVE', 'PAUSED', 'FUTURE', 'EXPIRED', 'TINY']) {
      add(code, 'Clip', code === 'ACTIVE' ? 0 : 1, code === 'TINY' ? 1 : 100);
    }
    sqlite.exec(`INSERT INTO part_discounts (part_number, percent, active, starts_at, ends_at) VALUES
      ('ACTIVE', 10, 1, unixepoch() - 60, unixepoch() + 60),
      ('PAUSED', 10, 0, NULL, NULL),
      ('FUTURE', 10, 1, unixepoch() + 60, NULL),
      ('EXPIRED', 10, 1, NULL, unixepoch()),
      ('TINY', 10, 1, NULL, NULL)`);
    const filters = readFilters(new URLSearchParams('sale=1'));
    const sale = await findParts(db, filters, 'Bronze');
    expect(sale.parts.map(part => part.partNumber)).toEqual(['ACTIVE']);
    expect(sale.counts.total).toBe(5);
    expect((await findParts(db, { ...filters, inStockOnly: true }, 'Bronze')).total).toBe(0);
    const all = await search('', false, 1);
    expect(all.parts.map(part => part.salePercent)).toEqual([10, null, null, null, null]);
    expect(all.parts.map(part => part.priceCents)).toEqual([81, 90, 90, 90, 1]);
  });

  it('retains the selected view and sale filter through search, ordering, pagination and cart forms', async () => {
    for (let i = 0; i <= SEARCH_LIMIT; i++) add(`BRK-${i}`, 'Brake pads', 10, 5200);
    sqlite.exec(`INSERT INTO part_discounts (part_number, percent) SELECT part_number, 10 FROM parts;
      INSERT INTO part_images (part_number, id, mime_type, width, height, byte_size, data_base64)
        VALUES ('BRK-0', 'photo-id', 'image/png', 1, 1, 1, 'AA==')`);
    const filters = readFilters(new URLSearchParams('q=brake&sale=1&view=grid&sort=price-asc'));
    const results = await findParts(db, filters, 'Bronze');
    const data = {
      filters, results, tier: 'Bronze' as const, name: 'Garage', csrf: 'token', added: '', quantities: new Map(), cartCount: 0,
    };
    const grid = tradeContent(data);
    const link = 'q=brake&amp;sale=1&amp;view=grid&amp;sort=price-asc';
    expect(grid).toContain('class="catalogue-grid"');
    expect(grid).toMatch(/aria-label="Grid view"\s+aria-current="page"/);
    expect(grid).toContain('name="view" value="grid"');
    expect(grid).toContain('name="sale" value="1" checked');
    expect(grid).toContain(`name="filters" value="${link}"`);
    expect(grid).toContain(`href="/trade?${link}&amp;page=2#results-title"`);
    expect(grid).toContain('href="/trade?category=Brakes&amp;view=grid#browse"');
    expect(grid).toContain('href="/trade?view=grid" class="clear-filters"');
    expect(grid).toContain('href="/trade?q=brake&amp;sale=1&amp;sort=price-asc&amp;view=list#results-title" aria-label="List view"');
    const list = tradeContent({ ...data, filters: { ...filters, view: 'list' } });
    expect(list).toContain('class="panel catalogue-list"');
    expect(list).toMatch(/aria-label="List view"\s+aria-current="page"/);
    expect(list).not.toContain('name="view"');
    for (const html of [grid, list]) {
      expect(html).toContain('class="part-image" src="/part-images/photo-id"');
      expect(html).toContain('class="part-image" src="/parts/pads.svg"');
      expect(html).toContain('class="sale-badge">10% off');
      expect(html).toContain('<del>€46.80</del>');
      expect(html).toContain('<strong>€42.12</strong>');
      expect(html).not.toContain('€52.00');
    }
  });

  it('rejects invalid price ranges without falling back to an unfiltered search', async () => {
    add('A', 'Oil filter');
    for (const params of ['min=20&max=10', 'min=-1', 'max=8.999', 'min=0x100', 'min=1e2', 'max=1000000']) {
      const result = await findParts(db, readFilters(new URLSearchParams(params)), 'Gold');
      expect(result.error).toBeTruthy();
      expect(result.parts).toEqual([]);
      expect(result.counts).toEqual({
        total: 1,
        categories: new Map([['Filters', 1]]),
        types: new Map([['Oil filters', 1]]),
        makes: new Map([['Unspecified', 1]]),
      });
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
    expect(stocked.parts.slice(0, 25).every(p => p.stock > 0)).toBe(true);
    expect(stocked.parts[25].stock).toBe(0);
  });

  it('shows exact stock once, with low quantities distinguished from sold-out parts', async () => {
    const filters = readFilters(new URLSearchParams());
    add('A', 'Bulb', 0);
    for (const stock of [0, 1, 5, 6, 140, 1_000_000]) {
      sqlite.prepare("UPDATE parts SET stock = ? WHERE part_number = 'A'").run(stock);
      const results = await findParts(db, filters, 'Bronze');
      expect(results.parts[0].stock).toBe(stock);
      const html = tradeContent({
        filters, results, tier: 'Bronze', name: 'Garage', csrf: 'token', added: '', quantities: new Map(), cartCount: 0,
      });
      const count = `<strong class="stock-count">${stock}</strong>`;
      expect(html.match(/class="stock-count"/g)).toHaveLength(1);
      expect(html).toContain(stock > 0 ? '>In stock</span>' : '>Out of stock</span>');
      expect(html).toContain(stock > 0 && stock <= 5 ? `Only ${count} left` : `${count} units`);
      expect(html.includes('stock-low')).toBe(stock > 0 && stock <= 5);
    }
  });

  it('limits further additions by the smaller of stock and 99 without reserving cart units', async () => {
    const filters = readFilters(new URLSearchParams());
    add('A', 'Bulb', 0);
    for (const [stock, quantity, remaining] of [
      [0, 0, 0], [3, 0, 3], [3, 2, 1], [3, 3, 0], [3, 4, 0], [140, 1, 98], [140, 98, 1], [140, 99, 0],
    ] as const) {
      sqlite.prepare("UPDATE parts SET stock = ? WHERE part_number = 'A'").run(stock);
      const results = await findParts(db, filters, 'Bronze');
      const html = tradeContent({
        filters, results, tier: 'Bronze', name: 'Garage', csrf: 'token', added: 'A',
        quantities: new Map([['A', quantity]]), cartCount: quantity,
      });
      expect(html).toContain(`class="stock-count">${stock}</strong>`);
      const form = html.split('action="/cart/add"')[1].split('</form>')[0];
      const input = form.match(/<input type="number"[^>]+>/)![0];
      expect(input).toContain('name="quantity" aria-label="Quantity for A"');
      expect(input).toContain(`max="${remaining}"`);
      expect(input).toContain(remaining ? 'min="1"' : 'disabled');
      expect(input).toContain(remaining ? 'value="1" required' : 'value="0" disabled');
      expect(form).toContain('aria-label="Decrease quantity for A" data-step="-1" hidden disabled');
      expect(form.includes('data-step="1" hidden disabled')).toBe(remaining <= 1);
      expect(form).toContain('Add to cart');
      expect(form.includes('type="submit" disabled')).toBe(remaining === 0);
    }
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
