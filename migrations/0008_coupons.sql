CREATE TABLE coupons (
  code TEXT PRIMARY KEY NOT NULL CHECK (
    length(code) BETWEEN 1 AND 32
    AND code GLOB '[A-Z0-9]*' AND code NOT GLOB '*[^A-Z0-9_-]*'
  ),
  kind TEXT NOT NULL CHECK (kind IN ('percent', 'fixed')),
  amount INTEGER NOT NULL CHECK (
    (kind = 'percent' AND amount BETWEEN 1 AND 100)
    OR (kind = 'fixed' AND amount BETWEEN 1 AND 99999999)
  ),
  min_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_cents BETWEEN 0 AND 99999999),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  expires_at INTEGER,
  usage_limit INTEGER CHECK (usage_limit > 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
) STRICT;

ALTER TABLE orders ADD COLUMN coupon_code TEXT REFERENCES coupons(code);

-- A cancelled order keeps its audit record and frees both redemption limits.
CREATE UNIQUE INDEX orders_coupon_customer_redeemed ON orders(coupon_code, customer_id)
  WHERE coupon_code IS NOT NULL AND status <> 'Cancelled';

INSERT INTO coupons (code, kind, amount, min_cents) VALUES
  ('SAVE10', 'percent', 10, 0),
  ('GARAGE5', 'fixed', 500, 4000);
