-- Historical orders without sale pricing already contain their final trade unit price.
ALTER TABLE order_items ADD COLUMN trade_unit_cents INTEGER CHECK (trade_unit_cents >= 0);
ALTER TABLE order_items ADD COLUMN sale_percent INTEGER CHECK (sale_percent BETWEEN 1 AND 95);
