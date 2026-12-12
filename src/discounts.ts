import type { Database } from './database.js';

// Keep this predicate on the promo join so parts without a current rule retain their normal price.
export const ACTIVE_DISCOUNT_SQL = `promo.active = 1
  AND (promo.starts_at IS NULL OR promo.starts_at <= unixepoch())
  AND (promo.ends_at IS NULL OR promo.ends_at > unixepoch())`;

export type PartDiscount = {
  percent: number;
  active: boolean;
  startsAt: number | null;
  endsAt: number | null;
  version: number;
};

export type DiscountPart = {
  partNumber: string;
  description: string;
  listPriceCents: number;
  discount: PartDiscount | null;
};

type DiscountInput = {
  partNumber: string;
  percent: number;
  startsAt: number | null;
  endsAt: number | null;
  expectedVersion: number;
};

const PART_CODE = /^[A-Z0-9][A-Z0-9_.\/-]{0,39}$/;
const STAFF_ACCESS = "person.id = ? AND person.role = 'staff' AND person.status = 'active'";
const PAGE_SIZE = 15;
const FIRST_UTC_DAY = Date.parse('0001-01-01T00:00:00Z') / 1000;
const LAST_UTC_END = 253402300800;

const PART_COLUMNS = `
  part.part_number AS partNumber, part.description, part.list_price_cents AS listPriceCents,
  promo.percent, promo.active, promo.starts_at AS startsAt, promo.ends_at AS endsAt, promo.version
`;
type PartRow = Omit<DiscountPart, 'discount'> & { percent: number | null; active: number | null;
  startsAt: number | null; endsAt: number | null; version: number };
type ResultPage = { total: number; page: number; pageCount: number };
export type DiscountPage = ResultPage & { parts: DiscountPart[] };

export class DiscountError extends Error {
  constructor(public readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
    this.name = 'DiscountError';
  }
}

export function normalizeDiscountPart(value: string): string {
  const normal = value.trim().toUpperCase();
  return PART_CODE.test(normal) ? normal : '';
}

export function discountStatus(discount: PartDiscount, now = Math.floor(Date.now() / 1000)) {
  if (!discount.active) return 'Paused';
  if (discount.startsAt !== null && discount.startsAt > now) return 'Scheduled';
  if (discount.endsAt !== null && discount.endsAt <= now) return 'Expired';
  return 'Active';
}

function toPart({ percent, active, startsAt, endsAt, version, ...part }: PartRow): DiscountPart {
  return { ...part, discount: percent === null ? null : { percent, active: active === 1, startsAt, endsAt, version } };
}

export async function getDiscountPart(db: Database, partNumber: string): Promise<DiscountPart | null> {
  const row = await db.prepare(`
    SELECT ${PART_COLUMNS} FROM parts AS part
    LEFT JOIN part_discounts AS promo ON promo.part_number = part.part_number
    WHERE part.part_number = ?
  `).bind(partNumber).first<PartRow>();
  return row ? toPart(row) : null;
}

export async function listDiscountParts(
  db: Database,
  { query = '', page = 1, onlySaved = false }: { query?: string; page?: number; onlySaved?: boolean } = {},
): Promise<DiscountPage> {
  const requested = Number.isSafeInteger(page) && page > 0 ? page : 1;
  const join = onlySaved ? 'JOIN' : 'LEFT JOIN';
  const { results } = await db.prepare(`
    WITH options AS (
      SELECT lower(?) AS query, CAST(? AS INTEGER) AS requested, CAST(? AS INTEGER) AS size
    ), matching AS (
      SELECT ${PART_COLUMNS} FROM parts AS part
      ${join} part_discounts AS promo ON promo.part_number = part.part_number
      CROSS JOIN options
      WHERE query = '' OR instr(lower(part.part_number), query) > 0 OR instr(lower(part.description), query) > 0
    ), counts AS (
      SELECT count(*) AS total FROM matching
    ), computed AS (
      SELECT counts.total, max(1, (counts.total + size - 1) / size) AS pageCount,
        min(requested, max(1, (counts.total + size - 1) / size)) AS page
      FROM counts, options
    ), selected AS (
      SELECT * FROM matching
      ORDER BY (lower(partNumber) = (SELECT query FROM options)) DESC, partNumber
      LIMIT (SELECT size FROM options) OFFSET (SELECT (computed.page - 1) * options.size FROM computed, options)
    )
    SELECT computed.total, computed.pageCount, computed.page, selected.*
    FROM computed LEFT JOIN selected ON true
    ORDER BY (lower(selected.partNumber) = (SELECT query FROM options)) DESC, selected.partNumber
  `).bind(query.trim().slice(0, 100), requested, PAGE_SIZE)
    .all<ResultPage & (PartRow | { partNumber: null })>();
  const { total, pageCount, page: current } = results[0];
  return {
    total, pageCount, page: current,
    parts: results.flatMap(row => {
      if (row.partNumber === null) return [];
      const { total: _total, page: _page, pageCount: _pages, ...part } = row;
      return [toPart(part)];
    }),
  };
}

async function checkWrite(db: Database, staffId: string, partNumber: string, ruleRequired = false): Promise<never> {
  const staff = await db.prepare(`SELECT 1 FROM users AS person WHERE ${STAFF_ACCESS}`).bind(staffId).first();
  if (!staff) throw new DiscountError(403, 'Only active staff can manage discounts.');
  const part = await getDiscountPart(db, partNumber);
  if (!part || (ruleRequired && !part.discount)) {
    throw new DiscountError(404, 'That part or discount is no longer in the catalogue.');
  }
  throw new DiscountError(409, 'This discount has changed. Check the latest details and try again.');
}

export async function saveDiscount(db: Database, staffId: string, input: DiscountInput): Promise<void> {
  const partNumber = normalizeDiscountPart(input.partNumber);
  const { percent, startsAt, endsAt, expectedVersion } = input;
  if (!partNumber || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new DiscountError(422, 'Choose a part and open its latest discount details.');
  }
  if (!Number.isInteger(percent) || percent < 1 || percent > 95) {
    throw new DiscountError(422, 'Enter a whole discount percentage from 1 to 95.');
  }
  const validDate = (time: number | null) => time === null ||
    (Number.isSafeInteger(time) && time >= FIRST_UTC_DAY && time <= LAST_UTC_END);
  if (!validDate(startsAt) || !validDate(endsAt) || (startsAt !== null && endsAt !== null && startsAt >= endsAt)) {
    throw new DiscountError(422, 'Choose valid dates with the end date on or after the start date.');
  }

  const write = expectedVersion === 0
    ? db.prepare(`
        INSERT INTO part_discounts (part_number, percent, starts_at, ends_at)
        SELECT part.part_number, ?, ?, ? FROM parts AS part
        JOIN users AS person ON ${STAFF_ACCESS} WHERE part.part_number = ?
        ON CONFLICT(part_number) DO NOTHING
      `).bind(percent, startsAt, endsAt, staffId, partNumber)
    : db.prepare(`
        UPDATE part_discounts SET percent = ?, starts_at = ?, ends_at = ?, version = version + 1
        WHERE part_number = ? AND version = ?
          AND EXISTS (SELECT 1 FROM users AS person WHERE ${STAFF_ACCESS})
      `).bind(percent, startsAt, endsAt, partNumber, expectedVersion, staffId);
  if ((await write.run()).meta.changes !== 1) await checkWrite(db, staffId, partNumber);
}

export async function setDiscountActive(
  db: Database, staffId: string, value: string, expectedVersion: number, active: boolean,
): Promise<void> {
  const partNumber = normalizeDiscountPart(value);
  if (!partNumber || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new DiscountError(422, 'Open the latest discount details before changing its status.');
  }
  const flag = active ? 1 : 0;
  const result = await db.prepare(`
    UPDATE part_discounts SET active = ?, version = version + 1 WHERE part_number = ? AND version = ? AND active <> ?
      AND EXISTS (SELECT 1 FROM users AS person WHERE ${STAFF_ACCESS})
  `).bind(flag, partNumber, expectedVersion, flag, staffId).run();
  if (result.meta.changes !== 1) await checkWrite(db, staffId, partNumber, true);
}
