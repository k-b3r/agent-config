BEGIN;

CREATE TABLE IF NOT EXISTS product_names (
  product_id integer PRIMARY KEY REFERENCES products (id) ON DELETE CASCADE,
  normalized_name text NOT NULL UNIQUE
);

-- Guarded so a rerun after the column is gone does nothing instead of failing.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'products' AND column_name = 'normalized_name') THEN
    INSERT INTO product_names (product_id, normalized_name)
      SELECT id, normalized_name FROM products
      ON CONFLICT (product_id) DO NOTHING;
    ALTER TABLE products DROP COLUMN normalized_name;
  END IF;
END $$;

COMMIT;
