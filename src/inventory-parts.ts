import { readPart, type Part } from './catalogue.js';
import type { Database } from './database.js';
import { InventoryError } from './inventory.js';

type PartRequest = { partNumber: string; reason: string };
type NewPartRequest = PartRequest & { description: string; price: string; stock: string };
type Mutation = { action: 'create'; part: Part } | { action: 'delete'; part: Pick<Part, 'partNumber'> };

const STAFF_ACCESS = "actor.id = ? AND actor.role = 'staff' AND actor.status = 'active'";
const CLAIMED = 'EXISTS (SELECT 1 FROM inventory_context WHERE id = 1 AND reference = ?)';

// Ready also represents dispatched deliveries. Closed orders keep their own item snapshots.
const DELETABLE = `EXISTS (
  SELECT 1 FROM parts WHERE part_number = ? AND NOT EXISTS (
    SELECT 1 FROM order_items item JOIN orders placed ON placed.id = item.order_id
    WHERE item.part_number = parts.part_number AND placed.status IN ('Submitted', 'Ready')
  )
)`;

export async function createInventoryPart(
  db: Database, staffId: string, input: NewPartRequest, revision: number,
): Promise<void> {
  const part = readPart([input.partNumber, input.description, input.price, input.stock].map(value => value.trim()));
  if (typeof part === 'string') throw new InventoryError(422, part);
  return writePart(db, staffId, { action: 'create', part }, input.reason.trim(), revision);
}

export async function deleteInventoryPart(
  db: Database, staffId: string, input: PartRequest, revision: number,
): Promise<void> {
  const code = input.partNumber.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$/.test(code)) {
    throw new InventoryError(422, 'Choose a valid part to delete.');
  }
  const part = { partNumber: code.toUpperCase() };
  return writePart(db, staffId, { action: 'delete', part }, input.reason.trim(), revision);
}

async function writePart(
  db: Database, staffId: string, change: Mutation, reason: string, revision: number,
): Promise<void> {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new InventoryError(422, 'Refresh inventory before changing the catalogue.');
  }
  if (!reason || reason.length > 240 || reason.includes('\0')) {
    throw new InventoryError(422, 'Enter a reason of 1 to 240 characters.');
  }

  const code = change.part.partNumber;
  const reference = crypto.randomUUID();
  const allowed = change.action === 'create'
    ? 'NOT EXISTS (SELECT 1 FROM parts WHERE part_number = ?)'
    : DELETABLE;
  // The audit context doubles as a write claim. No part, cart or import changes
  // can run unless this staff member claimed the displayed revision in this batch.
  const [claim] = await db.batch([
    db.prepare(`
      INSERT INTO inventory_context (id, source, actor_id, actor_name, reason, reference)
      SELECT 1, 'manual', actor.id, actor.name, ?, ? FROM users actor
      JOIN catalogue_state state ON state.id = 1 AND state.revision = ?
      WHERE ${STAFF_ACCESS} AND ${allowed}
    `).bind(reason, reference, revision, staffId, code),
    ...(change.action === 'create' ? [
      db.prepare(`
        INSERT INTO parts (part_number, description, list_price_cents, stock)
        SELECT ?, ?, ?, ? WHERE ${CLAIMED}
      `).bind(code, change.part.description, change.part.listPriceCents, change.part.stock, reference),
    ] : [
      // Check the snapshot too. A customer may have removed the line since review.
      db.prepare(`
        DELETE FROM cart_quotes WHERE ${CLAIMED} AND EXISTS (
          SELECT 1 FROM json_each(cart_quotes.items_json) item WHERE item.value ->> '$.partNumber' = ?
        )
      `).bind(reference, code),
      db.prepare(`DELETE FROM cart_items WHERE part_number = ? AND ${CLAIMED}`).bind(code, reference),
      db.prepare(`DELETE FROM parts WHERE part_number = ? AND ${CLAIMED}`).bind(code, reference),
    ]),
    db.prepare(`DELETE FROM catalogue_undo WHERE ${CLAIMED}`).bind(reference),
    db.prepare(`
      UPDATE catalogue_state SET revision = revision + 1, undo_available = 0 WHERE id = 1 AND ${CLAIMED}
    `).bind(reference),
    db.prepare('DELETE FROM inventory_context WHERE id = 1 AND reference = ?').bind(reference),
  ]);
  if (claim.meta.changes === 1) return;

  const state = await db.prepare(`
    SELECT revision, EXISTS (SELECT 1 FROM parts WHERE part_number = ?) AS present
    FROM catalogue_state JOIN users actor ON ${STAFF_ACCESS} WHERE catalogue_state.id = 1
  `).bind(code, staffId).first<{ revision: number; present: number }>();
  if (!state) throw new InventoryError(403, 'Only active staff can manage parts.');
  if (change.action === 'create' && state.present) {
    throw new InventoryError(409, 'That part number already exists. Choose another number or manage the existing part.');
  }
  if (change.action === 'delete' && !state.present) {
    throw new InventoryError(404, 'That part is no longer in the catalogue.');
  }
  if (state.revision !== revision) {
    throw new InventoryError(409, 'The catalogue changed. Review the latest inventory and try again.');
  }
  throw new InventoryError(409, 'This part is on an open order. Complete the order before deleting the part.');
}
