import { activeTradeSession } from './accounts.js';
import type { Session } from './auth.js';
import type { Database } from './database.js';
import { field, RequestError } from './http.js';

export const addressFields = {
  recipient: { label: 'Recipient name', max: 100 },
  line1: { label: 'Address line 1', max: 120 },
  line2: { label: 'Address line 2 (optional)', max: 120 },
  city: { label: 'Town or city', max: 80 },
  county: { label: 'County', max: 50 },
  postcode: { label: 'Eircode (optional)', max: 8 },
  phone: { label: 'Phone number', max: 25 },
};
type Field = keyof typeof addressFields;
export const fieldNames = Object.keys(addressFields) as Field[];
export type AddressInput = Record<Field, string>;
export type Address = AddressInput & { id: string; isDefault: boolean; version: number };
export const addressLimit = 20;

export async function listAddresses(db: Database, userId: string): Promise<Address[]> {
  const { results } = await db.prepare(`
    SELECT a.id, a.recipient, a.line1, a.line2, a.city, a.county, a.postcode, a.phone,
      a.is_default AS isDefault, a.version
    FROM addresses a JOIN users u ON a.user_id = u.id
    WHERE u.id = ? AND u.role = 'trade' AND u.status = 'active'
    ORDER BY a.is_default DESC, a.rowid
  `).bind(userId).all<Omit<Address, 'isDefault'> & { isDefault: number }>();
  return results.map(row => ({ ...row, isDefault: row.isDefault === 1 }));
}

export function addressInput(form: FormData): AddressInput {
  return Object.fromEntries(fieldNames.map(key => [key, field(form, key).trim()])) as AddressInput;
}

function validate(input: AddressInput): AddressInput {
  for (const key of fieldNames) {
    const { label, max } = addressFields[key];
    const value = input[key];
    if (!value && (key === 'postcode' || key === 'line2')) continue;
    if (value.length > max || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/u.test(value)) {
      throw new RequestError(422, `${label} must fit on one line of up to ${max} characters.`);
    }
    if ((key !== 'line2' && value.length < 2) || !/[\p{L}\p{N}]/u.test(value)) {
      throw new RequestError(422, `Enter a valid ${label.toLowerCase()}.`);
    }
  }
  const digits = input.phone.replace(/\D/g, '');
  if (!/^\+?[0-9 ()-]+$/.test(input.phone) || digits.length < 7 || digits.length > 15) {
    throw new RequestError(422, 'Enter a phone number with 7 to 15 digits.');
  }
  const code = input.postcode.toUpperCase().replace(/ /g, '');
  // Check the shape of the example Eircode only. No external address lookup is required.
  if (code && !/^(?:[A-Z]\d{2}|D6W)[A-Z0-9]{4}$/.test(code)) {
    throw new RequestError(422, 'Enter an Eircode such as T12 AB34, or leave it blank.');
  }
  return { ...input, postcode: code ? code.slice(0, 3) + ' ' + code.slice(3) : '' };
}

const ownedVersion = `id = ? AND version = ? AND user_id = (SELECT id FROM users WHERE ${activeTradeSession})`;
const conflict = 'The address book changed. Check the latest details and try again.';
const sameDetails = `recipient = ? AND line1 = ? AND line2 = ? AND city = ? AND county = ? AND postcode = ? AND phone = ?`;

export async function saveAddress(db: Database, session: Session, input: AddressInput, existing?: Address) {
  const values = validate(input);
  const fields = fieldNames.map(key => values[key]);
  const owner = [session.user.id, session.tokenHash];
  if (existing) {
    const result = await db.prepare(`
      UPDATE addresses SET recipient = ?, line1 = ?, line2 = ?, city = ?, county = ?, postcode = ?, phone = ?,
        version = version + 1 WHERE ${ownedVersion}
        AND NOT EXISTS (
          SELECT 1 FROM addresses a WHERE a.user_id = addresses.user_id AND a.id <> addresses.id AND ${sameDetails}
        )
    `).bind(...fields, existing.id, existing.version, ...owner, ...fields).run();
    if (!result.meta.changes) throw new RequestError(409, conflict);
    return existing.id;
  }

  // Decide the default, enforce the limit and reject a repeated submission in
  // the insert itself, so two open tabs cannot race between a count and a write.
  const id = crypto.randomUUID();
  const result = await db.prepare(`
    INSERT INTO addresses (id, user_id, recipient, line1, line2, city, county, postcode, phone, is_default)
    SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, NOT EXISTS (SELECT 1 FROM addresses WHERE user_id = users.id)
    FROM users WHERE ${activeTradeSession}
      AND (SELECT count(*) FROM addresses WHERE user_id = users.id) < ?
      AND NOT EXISTS (
        SELECT 1 FROM addresses WHERE user_id = users.id AND ${sameDetails}
      )
  `).bind(id, ...fields, ...owner, addressLimit, ...fields).run();
  if (!result.meta.changes) {
    throw new RequestError(409, `Check for a duplicate address or remove a saved address if you have reached the limit of ${addressLimit}.`);
  }
  return id;
}

export async function changeAddress(
  db: Database, session: Session, address: Address, action: 'delete' | 'default', previousDefault: string,
) {
  const target = [address.id, address.version, session.user.id, session.tokenHash];
  const statement = action === 'delete'
    ? db.prepare(`DELETE FROM addresses WHERE ${ownedVersion}`).bind(...target)
    : db.prepare(`
        UPDATE addresses SET is_default = 1, version = version + 1
        WHERE ${ownedVersion} AND is_default = 0 AND EXISTS (
          SELECT 1 FROM addresses a WHERE a.user_id = addresses.user_id AND a.is_default = 1
            AND a.id || ':' || a.version = ?
        )
      `).bind(...target, previousDefault);
  if (!(await statement.run()).meta.changes) throw new RequestError(409, conflict);
}
