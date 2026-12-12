CREATE TABLE inventory_log (
  id INTEGER PRIMARY KEY,
  part_number TEXT NOT NULL,
  description TEXT NOT NULL,
  old_stock INTEGER,
  new_stock INTEGER,
  delta INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual', 'checkout', 'cancellation', 'catalogue')),
  actor_id TEXT,
  actor_name TEXT,
  reason TEXT,
  reference TEXT,
  created_at INTEGER NOT NULL,
  CHECK (old_stock IS NOT NULL OR new_stock IS NOT NULL),
  CHECK (delta = COALESCE(new_stock, 0) - COALESCE(old_stock, 0))
) STRICT;

CREATE INDEX inventory_log_part_recent ON inventory_log(part_number, id DESC);

-- A writer inserts and clears this context inside the same atomic batch as
-- its stock changes. Ordinary catalogue writes use the triggers' default.
CREATE TABLE inventory_context (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  source TEXT NOT NULL CHECK (source IN ('manual', 'checkout', 'cancellation')),
  actor_id TEXT,
  actor_name TEXT,
  reason TEXT,
  reference TEXT NOT NULL,
  CHECK (source <> 'manual' OR (actor_id IS NOT NULL AND actor_name IS NOT NULL AND length(reason) BETWEEN 1 AND 240))
) STRICT;

CREATE TRIGGER inventory_log_stock_update
AFTER UPDATE OF stock ON parts
WHEN OLD.stock <> NEW.stock
BEGIN
  INSERT INTO inventory_log (part_number, description, old_stock, new_stock, delta,
    source, actor_id, actor_name, reason, reference, created_at)
  SELECT NEW.part_number, NEW.description, OLD.stock, NEW.stock, NEW.stock - OLD.stock,
    COALESCE(context.source, 'catalogue'), context.actor_id, context.actor_name, context.reason,
    context.reference, unixepoch()
  FROM (SELECT 1) LEFT JOIN inventory_context AS context ON context.id = 1;
END;

CREATE TRIGGER inventory_log_stock_insert
AFTER INSERT ON parts
BEGIN
  INSERT INTO inventory_log (part_number, description, old_stock, new_stock, delta,
    source, actor_id, actor_name, reason, reference, created_at)
  SELECT NEW.part_number, NEW.description, NULL, NEW.stock, NEW.stock,
    COALESCE(context.source, 'catalogue'), context.actor_id, context.actor_name, context.reason,
    context.reference, unixepoch()
  FROM (SELECT 1) LEFT JOIN inventory_context AS context ON context.id = 1;
END;

CREATE TRIGGER inventory_log_stock_delete
AFTER DELETE ON parts
BEGIN
  INSERT INTO inventory_log (part_number, description, old_stock, new_stock, delta,
    source, actor_id, actor_name, reason, reference, created_at)
  SELECT OLD.part_number, OLD.description, OLD.stock, NULL, -OLD.stock,
    COALESCE(context.source, 'catalogue'), context.actor_id, context.actor_name, context.reason,
    context.reference, unixepoch()
  FROM (SELECT 1) LEFT JOIN inventory_context AS context ON context.id = 1;
END;
