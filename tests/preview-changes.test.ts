import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyCatalogue,
  getCatalogueStatus,
  parseCatalogue,
  prepareCataloguePreview,
  undoCatalogue,
  type Part,
} from '../src/catalogue';
import type { Database } from '../src/database';
import { SqliteDatabase } from '../src/hosting/sqlite';

const pads: Part = {
  partNumber: 'BRK-1042', description: 'Front brake pads Ford Focus 2015-2018', listPriceCents: 5200, stock: 22,
};
const filter: Part = {
  partNumber: 'FLT-0310', description: 'Oil filter VW 1.6 TDI', listPriceCents: 995, stock: 140,
};
const bulb: Part = { partNumber: 'LMP-5540', description: 'Headlamp bulb', listPriceCents: 595, stock: 25 };

describe('catalogue comparisons', () => {
  let sqlite: DatabaseSync;
  let db: Database;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const migration of ['0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce',
      '0010_inventory', '0011_discounts', '0012_images', '0016_upload_history']) {
      sqlite.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
    }
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  it('shows previous values in upload order and publishes only new or changed parts', async () => {
    const updated = { ...pads, listPriceCents: 5800 };
    const { changes, previewId } = await prepareCataloguePreview(db, 'staff', [filter, bulb, updated]);
    expect(changes).toEqual([
      { kind: 'unchanged', part: filter, previous: filter },
      { kind: 'new', part: bulb, previous: null },
      { kind: 'updated', part: updated, previous: pads },
    ]);
    expect(await getCatalogueStatus(db)).toEqual({ partCount: 5, revision: 0, undoAvailable: false });
    expect(await applyCatalogue(db, previewId, 'staff')).toEqual({ partCount: 2 });
    expect(await undoCatalogue(db, 1, 'staff')).toEqual({ partCount: 2 });
    expect((await prepareCataloguePreview(db, 'staff', [pads, filter])).previewId).toBe('');
  });

  it('keeps the previous undo available after empty and identical uploads without writing', async () => {
    const parts = [{ ...filter, stock: 0 }, { ...pads, description: 'Brake pads' }];
    const first = await prepareCataloguePreview(db, 'staff', parts);
    expect(first.changes.map(change => change.kind)).toEqual(['updated', 'updated']);
    await applyCatalogue(db, first.previewId, 'staff', true);
    const writes = sqlite.prepare('SELECT total_changes() AS count');
    const before = writes.get();
    expect(await prepareCataloguePreview(db, 'staff', [])).toEqual({ previewId: '', changes: [] });
    const same = await prepareCataloguePreview(db, 'staff', parts);
    expect(same.previewId).toBe('');
    expect(same.changes.map(change => change.kind)).toEqual(['unchanged', 'unchanged']);
    expect(writes.get()).toEqual(before);
    await expect(applyCatalogue(db, same.previewId, 'staff')).rejects.toThrow('no longer available');
    expect(await undoCatalogue(db, 1, 'staff')).toEqual({ partCount: 2 });
  });

  it('rejects a comparison if a different import commits before the preview can be saved', async () => {
    const winner = await prepareCataloguePreview(db, 'staff', [bulb]);
    const competing: Database = {
      prepare: query => db.prepare(query),
      async batch(statements) {
        await applyCatalogue(db, winner.previewId, 'staff');
        return db.batch(statements);
      },
    };
    await expect(prepareCataloguePreview(competing, 'staff', [bulb])).rejects.toThrow('catalogue changed');
    expect(sqlite.prepare('SELECT count(*) AS n FROM catalogue_previews').get()?.n).toBe(0);
    expect(await getCatalogueStatus(db)).toEqual({ partCount: 6, revision: 1, undoAvailable: true });
  });

  it('cleans up expired previews without discarding other pending uploads', async () => {
    const expired = await prepareCataloguePreview(db, 'staff', [bulb]);
    sqlite.prepare('UPDATE catalogue_previews SET expires_at = 0 WHERE id = ?').run(expired.previewId);
    await expect(applyCatalogue(db, expired.previewId, 'staff')).rejects.toThrow('no longer available');
    const current = await prepareCataloguePreview(db, 'staff', [bulb]);
    const other = await prepareCataloguePreview(db, 'staff', [{ ...pads, stock: 0 }]);
    const ids = sqlite.prepare('SELECT id FROM catalogue_previews').all().map(row => row.id);
    expect(ids.sort()).toEqual([current.previewId, other.previewId].sort());
    await expect(applyCatalogue(db, current.previewId, 'someone-else')).rejects.toThrow('no longer available');
    expect(await applyCatalogue(db, current.previewId, 'staff')).toEqual({ partCount: 1 });
    await expect(applyCatalogue(db, other.previewId, 'staff')).rejects.toThrow('no longer available');
  });

  it('compares a full upload without a separate SQL parameter for each part', async () => {
    const csv = ['part_number,description,list_price,stock',
      ...Array.from({ length: 500 }, (_, i) => `BULB-${i},Headlamp bulb,5.95,25`),
    ].join('\n');
    const { parts } = parseCatalogue(csv);
    const first = await prepareCataloguePreview(db, 'staff', parts);
    expect(first.changes.every(change => change.kind === 'new')).toBe(true);
    expect(await applyCatalogue(db, first.previewId, 'staff')).toEqual({ partCount: 500 });
    const second = await prepareCataloguePreview(db, 'staff', parts);
    expect(second.changes).toHaveLength(500);
    expect(second.previewId).toBe('');
  });
});
