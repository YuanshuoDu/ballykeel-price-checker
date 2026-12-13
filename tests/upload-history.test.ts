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
import { changeCart, getCart, quoteCart } from '../src/commerce';
import type { Database, Statement } from '../src/database';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { getInventoryPart, updateStock } from '../src/inventory';
import { createInventoryPart, deleteInventoryPart } from '../src/inventory-parts';
import { listUploads, prepareCorrection, uploadDetail } from '../src/upload-history';

const schema = [
  '0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce', '0007_addresses', '0008_coupons',
  '0009_checkout', '0010_inventory', '0011_discounts', '0012_images', '0013_sale_prices', '0014_order_vat',
  '0015_account_status', '0016_upload_history',
].map(file => readFileSync(`migrations/${file}.sql`, 'utf8')).join('\n');

const staff = 'staff';
const buyer = 'harbour';
const pads: Part = {
  partNumber: 'BRK-1042', description: 'Front brake pads Ford Focus 2015-2018', listPriceCents: 5200, stock: 22,
};
const filter: Part = {
  partNumber: 'FLT-0310', description: 'Oil filter VW 1.6 TDI', listPriceCents: 995, stock: 140,
};
const bulb: Part = { partNumber: 'LMP-5540', description: 'Headlamp bulb', listPriceCents: 595, stock: 25 };

describe('catalogue upload history and recovery', () => {
  let sqlite: DatabaseSync;
  let db: Database;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    sqlite.exec(schema);
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  async function publish(parts: Part[], filename = 'stock.csv') {
    const preview = await prepareCataloguePreview(db, staff, parts, { filename });
    await applyCatalogue(db, preview.previewId, staff, true);
  }

  async function setStock(partNumber: string, quantity: number) {
    const part = (await getInventoryPart(db, partNumber))!;
    await updateStock(db, staff, {
      partNumber, expectedStock: part.stock, expectedVersion: part.version, mode: 'set', quantity, reason: 'Stock count',
    });
  }

  function livePart(partNumber: string) {
    return sqlite.prepare(`
      SELECT part_number AS partNumber, description, list_price_cents AS listPriceCents, stock
      FROM parts WHERE part_number = ?
    `).get(partNumber);
  }

  it('records only changed parts with the winning source line, prior values and both staff names', async () => {
    const parsed = parseCatalogue([
      'part_number,description,list_price,stock',
      'BRK-1042,Earlier duplicate,52.00,10',
      'FLT-0310,Oil filter VW 1.6 TDI,9.95,140',
      'LMP-5540,Headlamp bulb,5.95,25',
      'EXH-0001,Exhaust clamp,,6',
      'BRK-1042,Updated brake pads,30.00,0',
    ].join('\n'));
    const preview = await prepareCataloguePreview(db, staff, parsed.parts, { filename: 'Friday update.csv', csv: parsed });
    await expect(applyCatalogue(db, preview.previewId, staff)).rejects.toThrow('needs confirmation');
    expect(await listUploads(db)).toEqual([]);
    expect(await applyCatalogue(db, preview.previewId, staff, true)).toEqual({ partCount: 2 });
    expect(await listUploads(db)).toMatchObject([{
      revision: 1, filename: 'Friday update.csv', appliedBy: 'Ballykeel Staff', skipped: 1, duplicates: 1,
      flagged: 1, added: 1, updated: 1, canUndo: 1, undoneBy: null, undoneAt: null, correctionOf: null,
    }]);
    const uploaded = { ...pads, description: 'Updated brake pads', listPriceCents: 3000, stock: 0 };
    expect((await uploadDetail(db, 1))?.lines).toMatchObject([
      { line: 4, part: bulb, previous: null, kind: 'new' },
      { line: 6, part: uploaded, previous: pads, kind: 'updated' },
    ]);

    sqlite.exec(`INSERT INTO users (id, name, email, role, password_salt, password_hash, status)
      VALUES ('reviewer', 'Stock Supervisor', 'reviewer@example.test', 'staff', 'fixture', 'fixture', 'active')`);
    expect(await undoCatalogue(db, 1, 'reviewer')).toEqual({ partCount: 2 });
    const undone = await uploadDetail(db, 1);
    expect(undone).toMatchObject({
      upload: {
        appliedBy: 'Ballykeel Staff', undoneBy: 'Stock Supervisor', undoneAt: expect.any(Number), canUndo: 0,
      },
      corrections: [],
    });
    expect(undone?.lines[1]).toMatchObject({ part: uploaded, previous: pads });
    expect(livePart(pads.partNumber)).toEqual(pads);
    expect(livePart(bulb.partNumber)).toBeUndefined();
  });

  it('keeps the ten latest uploads and cascades retention to their change rows', async () => {
    for (let revision = 1; revision <= 12; revision++) {
      await publish([{ ...pads, stock: pads.stock + revision }], `upload-${revision}.csv`);
    }

    const retained = Array.from({ length: 10 }, (_, index) => 12 - index);
    expect((await listUploads(db, 100)).map(upload => upload.revision)).toEqual(retained);
    expect(sqlite.prepare('SELECT revision FROM catalogue_changes ORDER BY revision DESC').all())
      .toEqual(retained.map(revision => ({ revision })));
    expect(await uploadDetail(db, 2)).toBeNull();
    expect(livePart(pads.partNumber)).toEqual({ ...pads, stock: 34 });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('does not consume or rewrite history for expired, competing and replayed previews or a stale undo', async () => {
    await publish([{ ...pads, stock: 23 }], 'first.csv');
    const expired = await prepareCataloguePreview(db, staff, [bulb], { filename: 'expired.csv' });
    const stale = await prepareCataloguePreview(db, staff, [{ ...filter, stock: 1 }], { filename: 'stale.csv' });
    const winner = await prepareCataloguePreview(db, staff, [{ ...pads, stock: 24 }], { filename: 'winner.csv' });
    sqlite.prepare('UPDATE catalogue_previews SET expires_at = 0 WHERE id = ?').run(expired.previewId);
    const before = await listUploads(db);
    await expect(applyCatalogue(db, expired.previewId, staff, true)).rejects.toThrow('no longer available');
    expect(await listUploads(db)).toEqual(before);
    await applyCatalogue(db, winner.previewId, staff, true);
    const after = await listUploads(db);
    await expect(applyCatalogue(db, stale.previewId, staff, true)).rejects.toThrow('no longer available');
    await expect(applyCatalogue(db, winner.previewId, staff, true)).rejects.toThrow('no longer available');
    await expect(undoCatalogue(db, 1, staff)).rejects.toThrow('no longer be undone');
    expect(await listUploads(db)).toEqual(after);
    expect(after.map(upload => upload.filename)).toEqual(['winner.csv', 'first.csv']);
    expect(livePart(filter.partNumber)).toEqual(filter);
    expect(livePart(bulb.partNumber)).toBeUndefined();
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 2, undoAvailable: true });
  });

  it.each([
    ['photo', "INSERT INTO part_images VALUES ('LMP-5540', 'sample', 'image/png', 1, 1, 1, 'AA==')"],
    ['discount', "INSERT INTO part_discounts (part_number, percent) VALUES ('LMP-5540', 20)"],
  ])('protects an imported part if staff later attach a %s', async (_label, attachment) => {
    await publish([bulb]);
    sqlite.exec(attachment);
    expect(await getCatalogueStatus(db)).toMatchObject({ revision: 1, undoAvailable: false });
    const before = await listUploads(db);
    expect(before).toMatchObject([{ revision: 1, canUndo: 0, protectedParts: 1, undoneAt: null }]);
    await expect(undoCatalogue(db, 1, staff)).rejects.toThrow('no longer be undone');
    expect(await listUploads(db)).toEqual(before);
    expect(livePart(bulb.partNumber)).toEqual(bulb);
    expect(sqlite.prepare('SELECT count(*) AS n FROM catalogue_undo').get()?.n).toBe(1);
  });

  it('removes an undone new part from baskets and existing quote snapshots while preserving unrelated lines', async () => {
    await publish([bulb]);
    await changeCart(db, buyer, bulb.partNumber, 'add');
    await quoteCart(db, buyer);
    await changeCart(db, 'lee', bulb.partNumber, 'add');
    await changeCart(db, 'lee', filter.partNumber, 'add');
    await quoteCart(db, 'lee');
    await changeCart(db, 'lee', bulb.partNumber, 'remove');
    await changeCart(db, 'oak', filter.partNumber, 'add');
    const unrelated = await quoteCart(db, 'oak');
    expect(sqlite.prepare('SELECT count(*) AS n FROM cart_quotes').get()?.n).toBe(3);

    await undoCatalogue(db, 1, staff);
    expect(livePart(bulb.partNumber)).toBeUndefined();
    expect((await getCart(db, buyer)).items).toEqual([]);
    expect((await getCart(db, 'lee')).items).toMatchObject([{ partNumber: filter.partNumber }]);
    expect(sqlite.prepare('SELECT token FROM cart_quotes').all()).toEqual([{ token: unrelated.quoteToken }]);
  });

  it('keeps later stock movements and guards correction review, preparation and confirmation against newer revisions', async () => {
    await publish([{ ...pads, listPriceCents: 6100, stock: 16 }]);
    await setStock(pads.partNumber, 10);
    await setStock(pads.partNumber, 16);
    const detail = (await uploadDetail(db, 1))!;
    expect(detail.lines).toMatchObject([{ note: 'Keep current stock · restore details' }]);
    expect(detail.corrections).toEqual([{ ...pads, stock: 16 }]);
    await expect(prepareCorrection(db, staff, 1, detail.currentRevision - 1)).rejects.toThrow('no longer available');

    const competing: Database = {
      prepare: query => db.prepare(query),
      async batch<T>(statements: Statement[]) {
        const result = await db.batch<T>(statements);
        await setStock(pads.partNumber, 12);
        return result;
      },
    };
    await expect(prepareCorrection(competing, staff, 1, detail.currentRevision)).rejects.toThrow('catalogue changed');
    const current = (await uploadDetail(db, 1))!;
    const stale = await prepareCorrection(db, staff, 1, current.currentRevision);
    await setStock(pads.partNumber, 11);
    await expect(applyCatalogue(db, stale.previewId, staff, true)).rejects.toThrow('no longer available');
    expect((await listUploads(db)).map(upload => upload.revision)).toEqual([1]);
    expect(livePart(pads.partNumber)).toEqual({ ...pads, listPriceCents: 6100, stock: 11 });

    const newest = (await uploadDetail(db, 1))!;
    const correction = await prepareCorrection(db, staff, 1, newest.currentRevision);
    await expect(applyCatalogue(db, correction.previewId, staff)).rejects.toThrow('needs confirmation');
    await applyCatalogue(db, correction.previewId, staff, true);
    expect(livePart(pads.partNumber)).toEqual({ ...pads, stock: 11 });
    expect(await listUploads(db)).toMatchObject([
      { filename: 'Correction for upload #1', correctionOf: 1, updated: 1 },
      { revision: 1, undoneAt: null },
    ]);
  });

  it('excludes a deleted and re-created code and a newer upload even when their values match again', async () => {
    const newPads = { ...pads, description: 'Different brake pads', listPriceCents: 5700 };
    const newFilter = { ...filter, listPriceCents: 1095 };
    const battery = { partNumber: 'BAT-0075', description: '075 car battery 12V 60Ah', listPriceCents: 11200, stock: 6 };
    await publish([newPads, newFilter, { ...battery, listPriceCents: 11500 }]);

    await deleteInventoryPart(db, staff, { partNumber: pads.partNumber, reason: 'Discontinued batch' }, 1);
    await createInventoryPart(db, staff, {
      partNumber: newPads.partNumber, description: newPads.description, price: '57.00', stock: '22', reason: 'Replacement batch',
    }, 2);
    await publish([{ ...newFilter, listPriceCents: 1150 }], 'newer.csv');
    await publish([newFilter], 'newer-revised.csv');
    expect(livePart(pads.partNumber)).toEqual(newPads);
    expect(livePart(filter.partNumber)).toEqual(newFilter);

    const detail = (await uploadDetail(db, 1))!;
    expect(detail.lines).toMatchObject([
      { part: { partNumber: battery.partNumber }, correction: battery },
      { part: { partNumber: pads.partNumber }, note: 'Removed or replaced · skipped' },
      { part: { partNumber: filter.partNumber }, note: 'Newer catalogue edit · skipped' },
    ]);
    expect(detail.corrections).toEqual([battery]);
    expect(await prepareCorrection(db, staff, 1, detail.currentRevision)).toMatchObject({ excluded: 2 });
  });

  it('allows only the active staff owner to apply a preview and only active staff to undo', async () => {
    const trader = await prepareCataloguePreview(db, buyer, [bulb]);
    const preview = await prepareCataloguePreview(db, staff, [bulb]);
    await expect(applyCatalogue(db, trader.previewId, buyer, true)).rejects.toThrow('no longer available');
    await expect(applyCatalogue(db, preview.previewId, buyer, true)).rejects.toThrow('no longer available');
    sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(staff);
    await expect(applyCatalogue(db, preview.previewId, staff, true)).rejects.toThrow('no longer available');
    expect(await listUploads(db)).toEqual([]);
    expect(livePart(bulb.partNumber)).toBeUndefined();

    sqlite.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(staff);
    await applyCatalogue(db, preview.previewId, staff, true);
    sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(staff);
    for (const actor of [buyer, staff]) {
      await expect(undoCatalogue(db, 1, actor)).rejects.toThrow('no longer be undone');
    }
    expect(await listUploads(db)).toMatchObject([{ undoneBy: null, undoneAt: null }]);
    expect(livePart(bulb.partNumber)).toEqual(bulb);
  });

  it('rolls back claims, parts, history, movement logs, baskets and quotes if the final revision write fails', async () => {
    await publish([bulb]);
    await changeCart(db, buyer, bulb.partNumber, 'add');
    const quote = await quoteCart(db, buyer);
    const next = await prepareCataloguePreview(db, staff, [{ ...pads, stock: 9 }]);
    const originalHistory = await listUploads(db);
    const originalUndo = sqlite.prepare('SELECT * FROM catalogue_undo').all();
    const originalLog = sqlite.prepare('SELECT * FROM inventory_log').all();
    sqlite.exec(`
      CREATE TRIGGER reject_revision BEFORE UPDATE OF revision ON catalogue_state
      BEGIN SELECT RAISE(ABORT, 'Revision failed'); END;
    `);

    await expect(applyCatalogue(db, next.previewId, staff, true)).rejects.toThrow('Revision failed');
    await expect(undoCatalogue(db, 1, staff)).rejects.toThrow('Revision failed');
    expect(await listUploads(db)).toEqual(originalHistory);
    expect(sqlite.prepare('SELECT * FROM catalogue_undo').all()).toEqual(originalUndo);
    expect(sqlite.prepare('SELECT * FROM inventory_log').all()).toEqual(originalLog);
    expect(sqlite.prepare('SELECT applied_at, apply_nonce FROM catalogue_previews WHERE id = ?').get(next.previewId))
      .toEqual({ applied_at: null, apply_nonce: null });
    expect(sqlite.prepare('SELECT undo_nonce FROM catalogue_state').get()?.undo_nonce).toBeNull();
    expect(livePart(pads.partNumber)).toEqual(pads);
    expect(livePart(bulb.partNumber)).toEqual(bulb);
    expect((await getCart(db, buyer)).items).toMatchObject([{ partNumber: bulb.partNumber }]);
    expect(sqlite.prepare('SELECT token FROM cart_quotes').all()).toEqual([{ token: quote.quoteToken }]);

    sqlite.exec('DROP TRIGGER reject_revision');
    await expect(undoCatalogue(db, 1, staff)).resolves.toEqual({ partCount: 1 });
  });
});
