-- One selection per garage. Coupons are consumed only by successful orders.
CREATE TABLE cart_coupons (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL REFERENCES coupons(code)
) STRICT;

CREATE TRIGGER clear_empty_cart_coupon
AFTER DELETE ON cart_items
WHEN NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id = OLD.user_id)
BEGIN
  DELETE FROM cart_coupons WHERE user_id = OLD.user_id;
END;

ALTER TABLE cart_quotes ADD COLUMN coupon_code TEXT;
ALTER TABLE cart_quotes ADD COLUMN coupon_version INTEGER;
ALTER TABLE cart_quotes ADD COLUMN coupon_discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (coupon_discount_cents >= 0);
ALTER TABLE cart_quotes ADD COLUMN address_json TEXT CHECK (address_json IS NULL OR json_valid(address_json));

-- Historical orders keep their prices and delivery data independent of later edits.
-- NULL addresses represent collection, including all pre-upgrade orders.
ALTER TABLE orders ADD COLUMN coupon_discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (coupon_discount_cents >= 0);
ALTER TABLE orders ADD COLUMN address_json TEXT CHECK (address_json IS NULL OR json_valid(address_json));
