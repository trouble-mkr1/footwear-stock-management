-- Apply BEFORE deploying article-reuse code. Back up first; run on test DB first.
BEGIN;
SET LOCAL search_path = public, pg_temp;
CREATE SEQUENCE IF NOT EXISTS product_generation_id_seq AS bigint;
ALTER TABLE products ADD COLUMN IF NOT EXISTS generation_id bigint NOT NULL DEFAULT nextval('product_generation_id_seq');
CREATE UNIQUE INDEX IF NOT EXISTS products_generation_uidx ON products(generation_id);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS product_generation_id bigint;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS brand_snapshot text;
-- A deleted historical article has generation 0; never associate it with a later live product.
-- Legacy brand values can only be reconstructed from the catalogue/archive at migration time.
UPDATE order_items oi SET
    product_generation_id = COALESCE((SELECT p.generation_id FROM products p WHERE p.art_number=oi.art_number), 0),
    brand_snapshot = COALESCE(NULLIF(BTRIM((SELECT p.brand FROM products p WHERE p.art_number=oi.art_number)), ''),
                              NULLIF(BTRIM((SELECT dp.brand FROM deleted_products dp WHERE dp.art_number=oi.art_number)), ''),
                              'Unspecified brand')
WHERE oi.product_generation_id IS NULL;
CREATE INDEX IF NOT EXISTS order_items_product_generation_idx ON order_items(product_generation_id);
-- Also supports old app versions during the migration/deployment interval.
CREATE OR REPLACE FUNCTION snapshot_order_article() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
    IF NEW.product_generation_id IS NULL THEN
        SELECT p.generation_id, COALESCE(NULLIF(BTRIM(p.brand),''),'Unspecified brand')
        INTO NEW.product_generation_id, NEW.brand_snapshot
        FROM products p WHERE p.art_number=NEW.art_number;
        IF NOT FOUND THEN
            NEW.product_generation_id := 0;
            NEW.brand_snapshot := 'Unspecified brand';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS order_article_snapshot ON order_items;
CREATE TRIGGER order_article_snapshot BEFORE INSERT ON order_items
FOR EACH ROW EXECUTE FUNCTION snapshot_order_article();
COMMIT;
