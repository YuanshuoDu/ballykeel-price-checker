CREATE TABLE cart_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  part_number TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  PRIMARY KEY (user_id, part_number)
) STRICT;

-- A single current quote per customer bounds storage and retires older reviews.
CREATE TABLE cart_quotes (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  tier TEXT NOT NULL CHECK (tier IN ('Bronze', 'Silver', 'Gold')),
  items_json TEXT NOT NULL CHECK (json_valid(items_json)),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  item_count INTEGER NOT NULL CHECK (item_count > 0),
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE orders (
  id TEXT PRIMARY KEY NOT NULL,
  customer_id TEXT NOT NULL REFERENCES users(id),
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('Bronze', 'Silver', 'Gold')),
  status TEXT NOT NULL CHECK (status IN ('Submitted', 'Ready', 'Collected', 'Cancelled')),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  item_count INTEGER NOT NULL CHECK (item_count > 0),
  quote_token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  mutation_nonce TEXT
) STRICT;
CREATE INDEX orders_customer_created ON orders (customer_id, created_at DESC, id DESC);
CREATE INDEX orders_status_created ON orders (status, created_at DESC, id DESC);
CREATE INDEX orders_created ON orders (created_at DESC, id DESC);

CREATE TABLE order_items (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  part_number TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  list_price_cents INTEGER NOT NULL CHECK (list_price_cents >= 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (order_id, part_number)
) STRICT;
