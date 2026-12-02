-- Apply after 007 and before deploying the customer updates feature.
BEGIN;
SET LOCAL search_path = public, pg_temp;
-- Existing products are not new arrivals. Only future INSERTs get a default.
ALTER TABLE products ADD COLUMN IF NOT EXISTS announced_new_at timestamptz;
ALTER TABLE products ADD COLUMN IF NOT EXISTS announced_stock_at timestamptz;
ALTER TABLE products ALTER COLUMN announced_new_at SET DEFAULT now();
COMMIT;
