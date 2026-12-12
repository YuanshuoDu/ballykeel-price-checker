import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SEARCH_LIMIT } from '../src/catalogue';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { findParts } from '../src/search';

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

  it('finds compact codes and requires every term across the part number and description', async () => {
    add('BRK-1042', 'Front brake pads Ford Focus');
    add('BRK-1043', 'Rear brake pads Ford Focus');
    add('FLT-1042', 'Front filter Ford Focus');
    for (const query of ['brk1042', ' BrK   1042 ', 'FOCUS brk front', 'pads 1042 Ford']) {
      expect(await findParts(db, query, false, 1)).toEqual({
        parts: [{ partNumber: 'BRK-1042', description: 'Front brake pads Ford Focus', listPriceCents: 995, stock: 1 }],
        total: 1, page: 1, pages: 1,
      });
    }
  });

  it('treats punctuation literally, including SQL wildcards and apostrophes', async () => {
    add('SET_1', "Driver's kit, 50% larger");
    add('SET-1', 'Drivers kit, 500 larger');
    for (const query of ['_', '50%', "driver's", 'set_1']) {
      const { parts } = await findParts(db, query, false, 1);
      expect(parts.map(part => part.partNumber)).toEqual(['SET_1']);
    }
  });

  it('ranks exact codes before compact matches, prefixes and other matches', async () => {
    add('Z-123', 'Cap');
    add('Z123-A', 'Cap');
    add('A000', 'Fits the Z123');
    add('Z123', 'Cap');
    add('B-Z123', 'Cap');
    const { parts } = await findParts(db, 'z123', false, 1);
    expect(parts.map(part => part.partNumber)).toEqual(['Z123', 'Z-123', 'Z123-A', 'A000', 'B-Z123']);
  });

  it('browses and filters before counting, with stable pages and out-of-range handling', async () => {
    add('A', 'Clip', 0);
    const codes = Array.from({ length: SEARCH_LIMIT + 1 }, (_, i) => `B-${String(i).padStart(3, '0')}`);
    for (const code of codes) add(code, 'Clip');
    expect((await findParts(db, '  ', false, 1)).total).toBe(codes.length + 1);
    const first = await findParts(db, '', true, -1);
    const last = await findParts(db, 'clip', true, 9999);
    expect(first).toMatchObject({ total: codes.length, page: 1, pages: 2 });
    expect(first.parts).toHaveLength(SEARCH_LIMIT);
    expect(last).toMatchObject({ total: codes.length, page: 2, pages: 2 });
    expect([...first.parts, ...last.parts].map(part => part.partNumber)).toEqual(codes);
  });

  it('returns an empty first page when no stocked part matches', async () => {
    add('WPR-2400', 'Wiper blade', 0);
    expect(await findParts(db, 'wiper', true, 4)).toEqual({ parts: [], total: 0, page: 1, pages: 0 });
  });
});
