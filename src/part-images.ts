import type { Session } from './auth.js';
import { classify } from './classification.js';
import type { Database } from './database.js';
import { h } from './html.js';
import { field, page, redirect, RequestError } from './http.js';
import { icon } from './icons.js';
import { inventoryUrl, readInventoryFilters, type InventoryFilters } from './inventory.js';
import { partImage } from './part-art.js';
import { csrfField, errorView } from './views.js';

const MAX_BYTES = 128 * 1024;
const MAX_SIDE = 1024;
const MAX_TOTAL = 2 * 1024 * 1024;
type Size = { width: number; height: number };
type Photo = Size & { id: string | null; byteSize: number; description: string };

export async function imagePanel(db: Database, csrf: string, partNumber: string, filters?: InventoryFilters): Promise<string> {
  const photo = await db.prepare(`
    SELECT p.description, i.id, i.width, i.height, i.byte_size AS byteSize
    FROM parts p LEFT JOIN part_images i ON i.part_number = p.part_number WHERE p.part_number = ?
  `).bind(partNumber).first<Photo>();
  if (!photo) return '';
  const src = partImage(classify(photo.description).partType, photo.id);
  const action = filters ? inventoryUrl(filters, { part: '', historyPage: 1 }, '/staff/images') : '/staff/images';
  const fields = `${csrfField(csrf)}
    <input type="hidden" name="partNumber" value="${h(partNumber)}">
    <input type="hidden" name="currentId" value="${h(photo.id ?? '')}">`;
  return `<section class="panel portal-panel photo-panel" id="part-image" aria-labelledby="photo-heading">
    <div class="photo-frame">
      <img src="${h(src)}" alt="${photo.id ? 'Current photo' : 'Catalogue illustration'} of ${h(partNumber)}">
      <canvas role="img" aria-label="Preview of the selected photo" hidden></canvas>
    </div>
    <div class="photo-controls">
      <h2 id="photo-heading">Part photo</h2>
      <p class="muted">${h(partNumber)} · ${photo.id
        ? `${photo.width} × ${photo.height} px · ${Math.ceil(photo.byteSize / 1024)} KiB`
        : 'Garages see the catalogue illustration.'}</p>
      <form method="post" action="${h(action)}" enctype="multipart/form-data">
        ${fields}<input type="hidden" name="action" value="save">
        <div class="field">
          <label for="photo-file">Photo file</label>
          <input id="photo-file" type="file" name="image" required accept="image/jpeg,image/png,image/webp"
            aria-describedby="photo-rules photo-status photo-error"
            data-max-bytes="${MAX_BYTES}" data-max-side="${MAX_SIDE}">
          <p class="help" id="photo-rules">Choose a JPEG, PNG or WebP of the part only. Avoid personal details.
            Saved photos are limited to 128 KiB and 1024 pixels per side.</p>
          <p class="help" id="photo-status" role="status"></p>
          <p id="photo-error" role="alert" hidden></p>
        </div>
        <button type="submit" class="button button-primary">${icon('upload')} ${photo.id ? 'Replace' : 'Upload'} photo</button>
      </form>
      ${photo.id ? `<form action="${h(action)}" method="post">
        ${fields}<input type="hidden" name="action" value="remove">
        <button type="submit" class="button button-danger">Remove photo</button>
      </form>` : ''}
    </div>
  </section>`;
}

// Check the container structure and image dimensions without decompressing untrusted pixels.
function png(view: DataView): Size | undefined {
  if (view.byteLength < 57 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return;
  let data = false;
  for (let p = 33; p + 12 <= view.byteLength;) {
    const length = view.getUint32(p);
    const kind = view.getUint32(p + 4);
    p += length + 12;
    if (kind === 0x6163544c || kind === 0x49484452) return; // Animation or duplicate header.
    if (kind === 0x49444154 && length) data = true; // IDAT
    if (kind === 0x49454e44) { // IEND
      if (data && !length && p === view.byteLength) return { width: view.getUint32(16), height: view.getUint32(20) };
      return;
    }
  }
}

function jpeg(view: DataView): Size | undefined {
  const end = view.byteLength - 2;
  if (end < 10 || view.getUint16(0) !== 0xffd8 || view.getUint16(end) !== 0xffd9) return;
  let size: Size | undefined;
  let p = 2;
  while (p + 4 <= end && view.getUint8(p++) === 0xff) {
    while (p + 3 <= end && view.getUint8(p) === 0xff) p++;
    if (p + 3 > end) return;
    const marker = view.getUint8(p++);
    const length = view.getUint16(p);
    if (length < 2 || p + length > end) return;
    if (marker >= 0xc0 && marker <= 0xc2) { // Baseline, extended or progressive frame.
      if (size || length < 11 || length !== 8 + 3 * view.getUint8(p + 7)) return;
      size = { width: view.getUint16(p + 5), height: view.getUint16(p + 3) };
    }
    if (marker === 0xda) { // A scan must follow the frame, with actual compressed data.
      if (length >= 8 && p + length < end) return size;
      return;
    }
    p += length;
  }
}

function webp(view: DataView): Size | undefined {
  if (view.byteLength < 26 || view.getUint32(0) !== 0x52494646 ||
      view.getUint32(4, true) !== view.byteLength - 8 || view.getUint32(8) !== 0x57454250) return;
  let canvas: Size | undefined;
  let frame: Size | undefined;
  let p = 12;
  while (p + 8 <= view.byteLength) {
    const kind = view.getUint32(p);
    const length = view.getUint32(p + 4, true);
    p += 8;
    if (p + length > view.byteLength) return;
    if (kind === 0x56503858) { // VP8X extended header
      if (p !== 20 || length !== 10 || (view.getUint8(p) & 2)) return;
      const side = (offset: number) => 1 + view.getUint16(offset, true) + 65536 * view.getUint8(offset + 2);
      canvas = { width: side(p + 4), height: side(p + 7) };
    } else if (kind === 0x56503820) { // VP8 key frame
      if (frame || length <= 10 || (view.getUint8(p) & 1) || (view.getUint32(p + 2) & 0xffffff) !== 0x9d012a) return;
      frame = { width: view.getUint16(p + 6, true) & 0x3fff, height: view.getUint16(p + 8, true) & 0x3fff };
    } else if (kind === 0x5650384c) { // VP8L lossless frame
      if (frame || length <= 5 || view.getUint8(p) !== 0x2f) return;
      const bits = view.getUint32(p + 1, true);
      if (bits >>> 29) return;
      frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    p += length + (length & 1);
  }
  if (p !== view.byteLength || (canvas && (frame?.width !== canvas.width || frame.height !== canvas.height))) return;
  return frame;
}

function encode(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

const activeSession = `EXISTS (
  SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = ? AND s.expires_at > unixepoch() AND u.id = ? AND u.status = 'active' AND u.role = ?
)`;

async function servePhoto(db: Database, session: Session, path: string): Promise<Response> {
  const id = /^\/part-images\/([a-f0-9-]{36})$/.exec(path)?.[1];
  const photo = id && await db.prepare(`
    SELECT mime_type AS mime, data_base64 AS data FROM part_images WHERE id = ? AND ${activeSession}
  `).bind(id, session.tokenHash, session.user.id, session.user.role).first<{ mime: string; data: string }>();
  if (!photo) throw new RequestError(404, 'This photo is no longer available.');
  return new Response(Uint8Array.from(atob(photo.data), c => c.charCodeAt(0)), {
    headers: {
      'Content-Type': photo.mime, 'Cache-Control': 'private, max-age=300, immutable', Vary: 'Cookie',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

export async function imageRoute(db: Database, session: Session, url: URL, form?: FormData): Promise<Response> {
  if (!form) return servePhoto(db, session, url.pathname);
  if (session.user.role !== 'staff') throw new RequestError(403, 'Only staff can change part photos.');
  const part = field(form, 'partNumber');
  const current = field(form, 'currentId');
  const action = field(form, 'action');
  const backHref = inventoryUrl(readInventoryFilters(url.searchParams), { part, historyPage: 1 }) + '#part-image';
  const fail = (status: number, message: string) =>
    page(errorView({ status, title: 'Photo not saved', message, backHref }), status);
  if (url.pathname !== '/staff/images' || !/^[A-Z0-9][A-Z0-9_./-]{0,39}$/.test(part) ||
      !['action', 'partNumber', 'currentId'].every(key => form.getAll(key).length === 1 && typeof form.get(key) === 'string')) {
    return fail(400, 'Reopen the part in inventory and try again.');
  }

  const actor = [session.tokenHash, session.user.id, session.user.role];
  let result;
  if (action === 'remove' && current) {
    result = await db.prepare(`DELETE FROM part_images WHERE part_number = ? AND id = ? AND ${activeSession}`)
      .bind(part, current, ...actor).run();
  } else if (action === 'save') {
    const file = form.get('image');
    if (!(file instanceof File) || !file.size || form.getAll('image').length !== 1) {
      return fail(422, 'Choose one non-empty photo.');
    }
    if (file.size > MAX_BYTES) return fail(413, 'Choose a photo up to 128 KiB or enable browser resizing.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const size = file.type === 'image/png' ? png(view) : file.type === 'image/jpeg' ? jpeg(view)
      : file.type === 'image/webp' ? webp(view) : undefined;
    if (!size || !size.width || !size.height) return fail(422, 'Choose a valid, still JPEG, PNG or WebP photo.');
    if (Math.max(size.width, size.height) > MAX_SIDE) return fail(422, 'Resize the photo to 1024 pixels per side or smaller.');

    // Check the previous URL and total size in the same statement as the write.
    // Replacing a photo gives its old bytes back to the shared budget.
    result = await db.prepare(`
      INSERT INTO part_images (part_number, id, mime_type, width, height, byte_size, data_base64)
      SELECT p.part_number, ?, ?, ?, ?, ?, ? FROM parts p
      LEFT JOIN part_images i ON i.part_number = p.part_number
      WHERE p.part_number = ? AND COALESCE(i.id, '') = ? AND ${activeSession}
        AND (SELECT COALESCE(sum(byte_size), 0) FROM part_images WHERE part_number <> ?) <= ?
      ON CONFLICT(part_number) DO UPDATE SET id = excluded.id, mime_type = excluded.mime_type,
        width = excluded.width, height = excluded.height, byte_size = excluded.byte_size, data_base64 = excluded.data_base64
    `).bind(crypto.randomUUID(), file.type, size.width, size.height, file.size, encode(bytes),
      part, current, ...actor, part, MAX_TOTAL - file.size).run();
  } else {
    return fail(400, 'Select a photo to upload or an existing photo to remove.');
  }
  if (result.meta.changes === 1) return redirect(backHref);
  const state = await db.prepare(`
    SELECT COALESCE(i.id, '') AS id FROM parts p LEFT JOIN part_images i ON i.part_number = p.part_number
    WHERE p.part_number = ? AND ${activeSession}
  `).bind(part, ...actor).first<{ id: string }>();
  if (!state) return fail(404, 'The part or session is no longer available. Check inventory and sign in again if needed.');
  if (state.id !== current) return fail(409, 'The photo has changed. Check the latest photo before trying again.');
  return fail(409, 'Photo storage is full. Use a smaller file or remove another photo to stay within the 2 MiB demo limit.');
}
