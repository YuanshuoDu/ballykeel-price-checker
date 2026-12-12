-- Historical orders retain their recorded net amounts. A null rate indicates
-- that VAT was not part of the original review. Old quotes require re-review.
ALTER TABLE cart_quotes ADD COLUMN vat_rate_percent INTEGER CHECK (vat_rate_percent BETWEEN 0 AND 100);
ALTER TABLE cart_quotes ADD COLUMN vat_cents INTEGER CHECK (vat_cents >= 0);
ALTER TABLE orders ADD COLUMN vat_rate_percent INTEGER CHECK (vat_rate_percent BETWEEN 0 AND 100);
ALTER TABLE orders ADD COLUMN vat_cents INTEGER CHECK (vat_cents >= 0);
