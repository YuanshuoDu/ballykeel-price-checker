import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { addressRoute } from '../src/address-routes';
import { addressText } from '../src/address-views';
import { addressLimit, changeAddress, listAddresses, saveAddress, type AddressInput } from '../src/addresses';
import type { Session } from '../src/auth';
import { SqliteDatabase } from '../src/hosting/sqlite';

const base = '/account/addresses';
const harbour: Session = {
  user: { id: 'harbour', name: 'Harbour Motors', role: 'trade', tier: 'Bronze' },
  tokenHash: 'first', csrf: 'first-csrf',
};
const lee: Session = {
  user: { id: 'lee', name: 'Lee Auto Repairs', role: 'trade', tier: 'Silver' },
  tokenHash: 'second', csrf: 'second-csrf',
};
const staff: Session = {
  user: { id: 'staff', name: 'Staff', role: 'staff', tier: null },
  tokenHash: 'third', csrf: 'third-csrf',
};
const sample: AddressInput = {
  recipient: "O'Brien & Sons", line1: '8 Sample Lane', line2: '', city: 'Cork', county: 'Cork',
  postcode: 't12ab34', phone: '+353 21 555 0100',
};

describe('trade address book', () => {
  let sqlite: DatabaseSync;
  let db: SqliteDatabase;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of ['0001_schema', '0002_demo_data', '0004_accounts', '0005_commerce', '0007_addresses']) {
      sqlite.exec(readFileSync(`migrations/${file}.sql`, 'utf8'));
    }
    const insert = sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?, unixepoch() + 600)');
    for (const session of [harbour, lee, staff]) insert.run(session.tokenHash, session.user.id, session.csrf);
    db = new SqliteDatabase(sqlite);
    return () => sqlite.close();
  });

  function visit(path: string, fields?: Record<string, string>, session = harbour) {
    const form = fields ? new FormData() : undefined;
    if (form && fields) {
      form.set('csrf', session.csrf);
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
    }
    return addressRoute(db, session, new URL(base + path, 'https://portal.example'), form);
  }

  it('saves a first default from checkout, normalises Eircodes and escapes details only for HTML', async () => {
    sqlite.exec("INSERT INTO cart_items VALUES ('harbour', 'BRK-1042', 3)");
    const editor = await (await visit('/new?return=cart')).text();
    expect(editor).toContain('action="/account/addresses/new?return=cart"');
    expect(editor).toContain('Only use fictional');
    expect(editor).toContain('class="cart-count">3');
    const saved = await visit('/new?return=cart', sample);
    expect(saved.status).toBe(303);
    expect(saved.headers.get('Location')).toMatch(/^\/cart\?delivery=[a-f0-9-]{36}$/);
    const [address] = await listAddresses(db, 'harbour');
    expect(address).toMatchObject({ ...sample, postcode: 'T12 AB34', isDefault: true, version: 1 });
    expect(addressText(address)).toBe("O'Brien & Sons, 8 Sample Lane, Cork, Cork, T12 AB34, +353 21 555 0100");
    const listing = await (await visit('')).text();
    expect(listing).toContain('O&#39;Brien &amp; Sons');
    expect(listing).toContain('name="csrf" value="first-csrf"');
    const edit = '/' + address.id + '/edit';
    const form = await (await visit(edit)).text();
    expect(form).toContain('value="O&#39;Brien &amp; Sons"');
    expect((await visit(edit, { ...sample, version: '1', line2: 'Unit 4', postcode: 'D6W XY01' })).status).toBe(303);
    expect((await listAddresses(db, 'harbour'))[0]).toMatchObject({ line2: 'Unit 4', postcode: 'D6W XY01', version: 2 });
  });

  it('rejects invalid details without losing other entered values or accepting redirects', async () => {
    for (const fields of [
      { recipient: '  ' }, { city: 'Cork\nTown' }, { line1: '<script>' }, { line2: 'a'.repeat(121) },
      { postcode: 'T12 34' }, { county: 'a'.repeat(51) }, { phone: '123' }, { phone: '011 1234 abc' },
    ]) {
      const response = await visit('/new', { ...sample, ...fields });
      expect(response.status).toBe(422);
      expect(await response.text()).toContain('role="alert"');
    }
    expect(await listAddresses(db, 'harbour')).toEqual([]);
    const saved = await visit('/new?return=https://example.com', { ...sample, postcode: '' });
    expect(saved.headers.get('Location')).toBe(base + '?notice=new');
    expect((await listAddresses(db, 'harbour'))[0].postcode).toBe('');
  });

  it('keeps the cart return path across address book actions and an invalid edit', async () => {
    await visit('/new', sample);
    await visit('/new', { ...sample, line1: 'Second yard' });
    const [first, second] = await listAddresses(db, 'harbour');
    const html = await (await visit('?return=cart')).text();
    for (const action of ['edit', 'default', 'delete']) {
      expect(html).toContain(`${base}/${second.id}/${action}?return=cart`);
    }
    const edit = '/' + second.id + '/edit?return=cart';
    const invalid = await visit(edit, { ...sample, version: '1', line1: 'Bay & Co', phone: '123' });
    expect(invalid.status).toBe(422);
    const retry = await invalid.text();
    expect(retry).toContain('value="Bay &amp; Co"');
    expect(retry).toContain(`action="${base}${edit}"`);
    const saved = await visit(edit, { ...sample, line1: 'Bay & Co', version: '1' });
    expect(saved.headers.get('Location')).toBe('/cart?delivery=' + second.id);
    const promoted = await visit('/' + second.id + '/default?return=cart', {
      version: '2', previousDefault: first.id + ':1',
    });
    expect(promoted.headers.get('Location')).toBe(base + '?notice=default&return=cart');
    const removed = await visit('/' + second.id + '/delete?return=cart', { version: '3' });
    expect(removed.headers.get('Location')).toBe(base + '?notice=delete&return=cart');
    expect(await (await visit('?return=other')).text()).not.toContain('return=cart');
  });

  it('checks duplicates on edit without rejecting the same address for a different garage', async () => {
    await visit('/new', sample);
    await visit('/new', { ...sample, line1: 'Another yard' });
    const [, second] = await listAddresses(db, 'harbour');
    const edit = '/' + second.id + '/edit';
    const res = await visit(edit, { ...sample, version: '1', postcode: 'T12 AB34' });
    expect(res.status).toBe(409);
    const html = await res.text();
    expect(html).toContain('id="line1"');
    expect(html).toContain('value="8 Sample Lane"');
    expect((await listAddresses(db, 'harbour'))[1]).toEqual(second);
    await visit('/new', { ...sample, line1: 'Third yard' }, lee);
    expect((await visit(edit, { ...sample, line1: 'Third yard', version: '1' })).status).toBe(303);
  });

  it('preserves one default across promotions, competing selections and deletions', async () => {
    for (const line1 of ['First yard', 'Second yard', 'Third yard']) await visit('/new', { ...sample, line1 });
    const [a, b, c] = await listAddresses(db, 'harbour');
    const original = { version: '1', previousDefault: a.id + ':1' };
    expect((await visit('/' + b.id + '/default', original)).status).toBe(303);
    expect((await visit('/' + c.id + '/default', original)).status).toBe(409);
    expect(await listAddresses(db, 'harbour')).toMatchObject([
      { id: b.id, isDefault: true, version: 2 },
      { id: a.id, isDefault: false, version: 2 },
      { id: c.id, isDefault: false, version: 1 },
    ]);
    expect((await visit('/' + b.id + '/delete', { version: '2' })).status).toBe(303);
    expect(await listAddresses(db, 'harbour')).toMatchObject([
      { id: a.id, isDefault: true, version: 3 }, { id: c.id, isDefault: false },
    ]);
    await visit('/' + c.id + '/delete', { version: '1' });
    await visit('/' + a.id + '/delete', { version: '3' });
    expect(await listAddresses(db, 'harbour')).toEqual([]);
  });

  it('blocks stale forms and checks the version again at the database write', async () => {
    await visit('/new', sample);
    const [old] = await listAddresses(db, 'harbour');
    await saveAddress(db, harbour, { ...sample, recipient: 'New recipient' }, old);
    const stale = await visit('/' + old.id + '/edit', { ...sample, version: '1' });
    expect(stale.status).toBe(409);
    const html = await stale.text();
    expect(html).toContain('New recipient');
    expect(html).not.toContain('id="recipient"');
    expect((await visit('/' + old.id + '/delete', { version: '1' })).status).toBe(409);
    await expect(saveAddress(db, harbour, sample, old)).rejects.toMatchObject({ status: 409 });
    await expect(changeAddress(db, harbour, old, 'delete', '')).rejects.toMatchObject({ status: 409 });
    expect((await listAddresses(db, 'harbour'))[0].recipient).toBe('New recipient');
  });

  it('scopes addresses by account and rejects staff, expired sessions and suspended garages', async () => {
    await visit('/new', sample);
    const [address] = await listAddresses(db, 'harbour');
    const path = '/' + address.id;
    expect(await (await visit('', undefined, lee)).text()).not.toContain(sample.line1);
    await expect(visit(path + '/edit', undefined, lee)).rejects.toMatchObject({ status: 404 });
    for (const action of ['edit', 'default', 'delete']) {
      await expect(visit(path + '/' + action, { version: '1' }, lee)).rejects.toMatchObject({ status: 404 });
    }
    await expect(saveAddress(db, lee, sample, address)).rejects.toMatchObject({ status: 409 });
    await expect(visit('/new', sample, staff)).rejects.toMatchObject({ status: 403 });
    sqlite.exec("UPDATE sessions SET expires_at = 0 WHERE user_id = 'lee'");
    await expect(visit('/new', sample, lee)).rejects.toMatchObject({ status: 403 });
    sqlite.exec("UPDATE users SET status = 'suspended' WHERE id = 'harbour'");
    await expect(visit('')).rejects.toMatchObject({ status: 403 });
    expect(await listAddresses(db, 'harbour')).toEqual([]);
    expect(sqlite.prepare('SELECT count(*) AS n FROM addresses').get()?.n).toBe(1);
  });

  it('rejects repeated submissions, unexpected actions and extra ownership fields', async () => {
    await expect(visit('/unknown', sample)).rejects.toMatchObject({ status: 404 });
    await expect(visit('/new', { ...sample, user_id: 'lee' })).rejects.toMatchObject({ status: 400 });
    await visit('/new', sample);
    const duplicate = await visit('/new', { ...sample, postcode: 'T12 AB34' });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.text()).toContain('value="8 Sample Lane"');
    for (let i = 1; i < addressLimit; i++) await saveAddress(db, harbour, { ...sample, line2: 'Unit ' + i });
    await expect(saveAddress(db, harbour, { ...sample, line2: 'Extra' })).rejects.toMatchObject({ status: 409 });
    expect(await listAddresses(db, 'harbour')).toHaveLength(addressLimit);
    const full = await visit('/new?return=cart');
    expect(full.status).toBe(409);
    const html = await full.text();
    expect(html).toContain('Back to cart');
    expect(html).not.toContain('Save address');
  });
});
