import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../src/auth';
import { discountAdmin } from '../src/discount-admin';
import {
  ACTIVE_DISCOUNT_SQL, discountStatus, getDiscountPart, listDiscountParts, saveDiscount, setDiscountActive,
} from '../src/discounts';
import { SqliteDatabase } from '../src/hosting/sqlite';

const staffId = 'staff';
const tradeId = 'harbour';
const pads = 'BRK-1042';
const url = new URL('http://localhost/staff/discounts');
const staff: Session = {
  user: { id: staffId, name: 'Ballykeel Staff', role: 'staff', tier: null },
  csrf: 'staff-csrf-token',
  tokenHash: 'staff-session-token',
};
const trade: Session = {
  user: { id: tradeId, name: 'Harbour Motors', role: 'trade', tier: 'Bronze' },
  csrf: 'trade-csrf-token',
  tokenHash: 'trade-session-token',
};

const newRule = { partNumber: pads, percent: 20, startsAt: null, endsAt: null, expectedVersion: 0 };

function payload(fields: Record<string, string>) {
  const form = new FormData();
  for (const [field, value] of Object.entries(fields)) form.set(field, value);
  return form;
}

describe('staff part discounts', () => {
  let sqlite: DatabaseSync;
  let db: SqliteDatabase;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    for (const file of ['0001_schema', '0002_demo_data', '0004_accounts', '0011_discounts']) {
      sqlite.exec(readFileSync(`migrations/${file}.sql`, 'utf8'));
    }
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  it('starts with the original catalogue and no scheduled, active or paused promotions', async () => {
    expect(await listDiscountParts(db)).toMatchObject({ total: 5, page: 1, pageCount: 1 });
    expect(await listDiscountParts(db, { onlySaved: true })).toEqual({ total: 0, page: 1, pageCount: 1, parts: [] });
    expect(await getDiscountPart(db, pads)).toMatchObject({ listPriceCents: 5200, discount: null });
  });

  it('finds parts by code or description and paginates exact match counts', async () => {
    const insert = sqlite.prepare('INSERT INTO parts (part_number, description, list_price_cents, stock) VALUES (?, ?, 1200, 3)');
    for (let index = 1; index <= 18; index++) insert.run(`TST-${String(index).padStart(3, '0')}`, 'Demo bearing');
    insert.run('AAA-123', 'Demo bearing replacement for TST-010');
    const result = await listDiscountParts(db, { query: 'demo BEARING', page: 99 });
    expect(result).toMatchObject({ total: 19, page: 2, pageCount: 2 });
    expect(result.parts).toHaveLength(4);
    const exact = await listDiscountParts(db, { query: 'tst-010' });
    expect(exact.parts.map(part => part.partNumber)).toEqual(['TST-010', 'AAA-123']);
    expect((await listDiscountParts(db, { query: '%' })).parts).toEqual([]);
  });

  it('creates one rule per part and increments the version for edits and status actions', async () => {
    await saveDiscount(db, staffId, newRule);
    await expect(saveDiscount(db, staffId, { ...newRule, percent: 40 })).rejects.toMatchObject({ status: 409 });
    await setDiscountActive(db, staffId, pads, 1, false);
    await expect(saveDiscount(db, staffId, { ...newRule, expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });
    await saveDiscount(db, staffId, { ...newRule, percent: 25, expectedVersion: 2 });
    expect(await getDiscountPart(db, pads)).toMatchObject({ discount: { percent: 25, active: false, version: 3 } });
    await expect(setDiscountActive(db, staffId, pads, 2, true)).rejects.toMatchObject({ status: 409 });
    await setDiscountActive(db, staffId, pads, 3, true);
    expect(await listDiscountParts(db, { onlySaved: true })).toMatchObject({
      total: 1, parts: [{ partNumber: pads, discount: { percent: 25, active: true, version: 4 } }],
    });
  });

  it('requires active staff, a valid existing part, a 1–95 percentage and a valid date window', async () => {
    await expect(saveDiscount(db, tradeId, newRule)).rejects.toMatchObject({ status: 403 });
    await expect(saveDiscount(db, staffId, { ...newRule, partNumber: 'MISSING' })).rejects.toMatchObject({ status: 404 });
    for (const percent of [0, 95.1, 96]) {
      await expect(saveDiscount(db, staffId, { ...newRule, percent })).rejects.toMatchObject({ status: 422 });
    }
    await expect(saveDiscount(db, staffId, { ...newRule, startsAt: 2001, endsAt: 2000 }))
      .rejects.toMatchObject({ status: 422 });
    await saveDiscount(db, staffId, { ...newRule, percent: 95 });
    sqlite.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(staffId);
    await expect(setDiscountActive(db, staffId, pads, 1, false)).rejects.toMatchObject({ status: 403 });
    await expect(saveDiscount(db, staffId, { ...newRule, percent: 5, expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
    expect(await getDiscountPart(db, pads)).toMatchObject({ discount: { percent: 95, active: true, version: 1 } });
  });

  it('uses the same inclusive start, exclusive end and paused rules for SQL and staff status', async () => {
    await saveDiscount(db, staffId, newRule);
    const effective = () => db.prepare(`
      SELECT promo.percent FROM parts AS part
      LEFT JOIN part_discounts AS promo ON promo.part_number = part.part_number AND ${ACTIVE_DISCOUNT_SQL}
      WHERE part.part_number = ?
    `).bind(pads).first();
    expect(await effective()).toEqual({ percent: 20 });
    sqlite.exec('UPDATE part_discounts SET starts_at = unixepoch() + 120, ends_at = unixepoch() + 240');
    const rule = (await getDiscountPart(db, pads))!.discount!;
    expect(discountStatus(rule, rule.startsAt! - 1)).toBe('Scheduled');
    expect(discountStatus(rule, rule.startsAt!)).toBe('Active');
    expect(discountStatus(rule, rule.endsAt! - 1)).toBe('Active');
    expect(discountStatus(rule, rule.endsAt!)).toBe('Expired');
    expect(await effective()).toEqual({ percent: null });
    sqlite.exec('UPDATE part_discounts SET starts_at = unixepoch(), ends_at = unixepoch() + 120');
    expect(await effective()).toEqual({ percent: 20 });
    await setDiscountActive(db, staffId, pads, 1, false);
    expect(await effective()).toEqual({ percent: null });
    expect(discountStatus((await getDiscountPart(db, pads))!.discount!)).toBe('Paused');
    sqlite.exec('UPDATE part_discounts SET active = 1, starts_at = NULL, ends_at = unixepoch()');
    expect(await effective()).toEqual({ percent: null });
  });

  it('removes a rule when its owning part is deleted', async () => {
    await saveDiscount(db, staffId, newRule);
    sqlite.prepare('DELETE FROM parts WHERE part_number = ?').run(pads);
    expect(await getDiscountPart(db, pads)).toBeNull();
    expect(await listDiscountParts(db, { onlySaved: true })).toMatchObject({ total: 0, parts: [] });
  });

  it('renders the preselected form, saves a same-day UTC window and shows exact unit price previews', async () => {
    await expect(discountAdmin(db, trade, url)).rejects.toMatchObject({ status: 403 });
    const initial = await (await discountAdmin(db, staff, new URL('?part=BRK-1042', url))).text();
    expect(initial).toContain('New part discount');
    expect(initial).toContain('Select BRK-1042');
    expect(initial).toContain('Discount percentage');
    expect(initial).toContain('staff-csrf-token');
    const sameDay = '2099-12-10';
    const form = payload({
      action: 'save', partNumber: pads, version: '0', percent: '20', startDate: sameDay, endDate: sameDay,
    });
    const response = await discountAdmin(db, staff, url, form);
    expect(response.status).toBe(303);
    expect(await getDiscountPart(db, pads)).toMatchObject({
      discount: {
        startsAt: Date.parse(sameDay + 'T00:00:00Z') / 1000,
        endsAt: Date.parse(sameDay + 'T00:00:00Z') / 1000 + 86_400,
      },
    });
    const target = new URL(response.headers.get('Location')!, url);
    expect(target.searchParams.get('part')).toBe(pads);
    const html = await (await discountAdmin(db, staff, target)).text();
    expect(html).toContain('Discount saved.');
    expect(html).toContain('Scheduled');
    expect(html).toContain('Edit BRK-1042');
    expect(html).toContain('€37.44');
    expect(html).toContain('€35.36');
    expect(html).toContain('€33.28');
  });

  it('rejects malformed dates and renders the latest saved fields after a conflicting edit', async () => {
    await saveDiscount(db, staffId, newRule);
    const invalid = await discountAdmin(db, staff, url, payload({
      action: 'save', partNumber: pads, version: '1', percent: '20', startDate: '2099-02-31',
    }));
    expect(invalid.status).toBe(422);
    expect(await invalid.text()).toContain('Enter a valid calendar date');

    await saveDiscount(db, staffId, { ...newRule, expectedVersion: 1, percent: 25 });
    const stale = await discountAdmin(db, staff, url, payload({
      action: 'save', partNumber: pads, version: '1', percent: '50',
    }));
    expect(stale.status).toBe(409);
    const html = await stale.text();
    expect(html).toContain('This discount has changed.');
    expect(html).toContain('value="25"');
    expect(html).not.toContain('value="50"');
  });
});
