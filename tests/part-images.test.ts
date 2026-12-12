import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { crc32 } from 'node:zlib';
import { beforeEach, expect, it } from 'vitest';
import type { Session } from '../src/auth';
import { SqliteDatabase } from '../src/hosting/sqlite';
import { imagePanel, imageRoute } from '../src/part-images';

const staff: Session = {
  user: { id: 'staff', name: 'Ballykeel Staff', role: 'staff', tier: null },
  tokenHash: 'staff-token', csrf: 'staff-csrf',
};
const garage: Session = {
  user: { id: 'oak', name: 'Oak Bodyworks', role: 'trade', tier: 'Gold' },
  tokenHash: 'garage-token', csrf: 'garage-csrf',
};
const endpoint = new URL('https://example.test/staff/images');
const part = 'BRK-1042';
const destination = '/staff/inventory?part=BRK-1042#part-image';

// One-pixel PNG, baseline JPEG, lossy WebP and lossless WebP samples.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const jpeg = Buffer.from('/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=', 'base64');
const lossy = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
const lossless = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');

let db: SqliteDatabase;
let sqlite: DatabaseSync;

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const migration of ['0001_schema', '0002_demo_data', '0003_search_examples', '0004_accounts', '0012_images']) {
    sqlite.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
  }
  for (const session of [staff, garage]) {
    sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?, unixepoch() + 300)').run(
      session.tokenHash, session.user.id, session.csrf,
    );
  }
  db = new SqliteDatabase(sqlite);
  return () => sqlite.close();
});

function change(bytes: Uint8Array | null, type = 'image/png', currentId = '') {
  const form = new FormData();
  form.set('csrf', staff.csrf);
  form.set('partNumber', part);
  form.set('action', bytes ? 'save' : 'remove');
  form.set('currentId', currentId);
  if (bytes) form.set('image', new File([new Uint8Array(bytes)], 'photo', { type }));
  return form;
}

const save = (form: FormData) => imageRoute(db, staff, endpoint, form);
const read = (id: string, session = garage) => imageRoute(db, session, new URL('/part-images/' + id, endpoint));
const current = () => String(sqlite.prepare('SELECT id FROM part_images WHERE part_number = ?').get(part)?.id);

it.each([
  ['image/png', png], ['image/jpeg', jpeg], ['image/webp', lossy], ['image/webp', lossless],
] as const)('serves the exact %s file to signed-in staff and garages', async (mime, bytes) => {
  const response = await save(change(bytes, mime));
  expect(response.status).toBe(303);
  expect(response.headers.get('Location')).toBe(destination);
  const panel = await imagePanel(db, staff.csrf, part);
  expect(panel).toContain(`src="/part-images/${current()}"`);
  expect(panel).toContain('1 × 1 px');
  for (const actor of [staff, garage]) {
    const result = await read(current(), actor);
    expect(result.headers.get('Content-Type')).toBe(mime);
    expect(result.headers.get('Cache-Control')).toContain('private');
    expect(result.headers.get('Vary')).toBe('Cookie');
    expect(result.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
  }
});

it('uses fresh image URLs, rejects stale forms and restores the illustration after removal', async () => {
  const initial = await imagePanel(db, staff.csrf, part);
  expect(initial).toContain('/parts/pads.svg');
  expect(initial).toContain('Upload photo');
  expect(initial).toContain(staff.csrf);
  await save(change(png));
  const first = current();
  expect((await save(change(png))).status).toBe(409);
  expect((await save(change(jpeg, 'image/jpeg', first))).status).toBe(303);
  const second = current();
  expect(second).not.toBe(first);
  await expect(read(first)).rejects.toMatchObject({ status: 404 });
  expect((await save(change(png, 'image/png', first))).status).toBe(409);
  expect((await save(change(null, '', first))).status).toBe(409);
  expect(current()).toBe(second);
  expect((await save(change(null, '', second))).status).toBe(303);
  await expect(read(second)).rejects.toMatchObject({ status: 404 });
  expect(await imagePanel(db, staff.csrf, part)).toBe(initial);
});

it('rejects spoofed, truncated, animated, empty and oversized files without overwriting an existing photo', async () => {
  await save(change(png));
  const id = current();
  const wide = Buffer.from(png);
  wide.writeUInt32BE(1025, 16);
  const animated = Buffer.from(png);
  animated.write('acTL', 37);
  for (const [mime, bytes] of [
    ['image/svg+xml', Buffer.from('<svg></svg>')], ['image/png', Buffer.from('<svg></svg>')],
    ['image/jpeg', png], ['image/png', png.subarray(0, -1)], ['image/jpeg', jpeg.subarray(0, -1)],
    ['image/webp', lossless.subarray(0, -1)], ['image/png', wide], ['image/png', animated],
    ['image/jpeg', Buffer.alloc(0)],
  ] as const) {
    const response = await save(change(bytes, mime, id));
    expect(response.status).toBe(422);
    expect(await response.text()).toContain(destination);
  }
  expect((await save(change(Buffer.alloc(131073), 'image/png', id))).status).toBe(413);
  expect(current()).toBe(id);
});

it('blocks non-staff writes, invalidated sessions and photos for deleted parts', async () => {
  await expect(imageRoute(db, garage, endpoint, change(png))).rejects.toMatchObject({ status: 403 });
  await save(change(png));
  const id = current();
  sqlite.exec('DELETE FROM sessions');
  await expect(read(id)).rejects.toMatchObject({ status: 404 });
  expect((await save(change(null, '', id))).status).toBe(404);
  expect(current()).toBe(id);
  sqlite.prepare('DELETE FROM parts WHERE part_number = ?').run(part);
  expect(sqlite.prepare('SELECT count(*) AS n FROM part_images').get()?.n).toBe(0);
});

it('caps the combined payload at 2 MiB while allowing replacements at capacity', async () => {
  // Pad a valid PNG to exactly 128 KiB with a text chunk immediately before IEND.
  const text = Buffer.alloc(128 * 1024 - png.length, 0x61);
  text.writeUInt32BE(text.length - 12);
  text.write('tEXtKey\0', 4);
  text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4);
  const full = Buffer.concat([png.subarray(0, -12), text, png.subarray(-12)]);
  sqlite.prepare(`
    INSERT INTO part_images
    SELECT part_number, part_number, 'image/png', 1, 1, ?, ?
    FROM parts WHERE part_number NOT IN (?, 'BAT-0075') LIMIT 15
  `).run(full.length, full.toString('base64'), part);
  expect((await save(change(full))).status).toBe(303);
  const another = change(png);
  another.set('partNumber', 'BAT-0075');
  expect((await save(another)).status).toBe(409);
  expect((await save(change(png, 'image/png', current()))).status).toBe(303);
  expect((await save(another)).status).toBe(303);
});
