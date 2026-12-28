"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), {spawnSync} = require("node:child_process");
const root = path.resolve(__dirname, "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
for (const filename of ["public/js/customers-admin.js", "public/js/signup.js", "public/js/product-edit.js", "public/js/script.js", "public/js/customer.js", "server/server.js", "server/analytics.js"]) {
    test(`New customer/project JavaScript parses: ${filename}`, () => {
        const result = spawnSync(process.execPath, ["--check", path.join(root, filename)], {encoding:"utf8"});
        assert.equal(result.status, 0, result.stderr);
    });
}
test("Brand filter chips appear below both catalogue searches", () => {
    assert.match(read("public/index.html"), /id="admin-brand-filters"/);
    assert.match(read("public/customer.html"), /id="customer-brand-filters"/);
    assert.match(read("public/js/script.js"), /renderAdminBrandFilters/);
    assert.match(read("public/js/customer.js"), /renderBrandFilters/);
    assert.match(read("public/css/client-updates.css"), /overflow-x:\s*auto/);
    assert.match(read("public/css/client-updates.css"), /aria-pressed/);
});
test("Product deletion is transactional, blocked for pending orders, and preserves invoice history", () => {
    const code = read("server/server.js");
    const start = code.indexOf('app.delete("/api/products/:artNumber"');
    const stop = code.indexOf('app.get("/api/products"', start);
    assert.ok(start > code.indexOf('app.use("/api", requireAdmin)'));
    const route = code.slice(start, stop);
    assert.match(route, /BEGIN/);
    assert.match(route, /FOR UPDATE/);
    assert.match(route, /pending/);
    assert.match(route, /DELETE FROM stock/);
    assert.match(route, /DELETE FROM product_variant/);
    assert.match(route, /DELETE FROM products/);
    assert.match(route, /deleted_products/);
    assert.doesNotMatch(route, /DELETE FROM order_items|DELETE FROM orders/);
    assert.match(read("public/js/product-edit.js"), /HawaUI\.confirm/);
    assert.match(read("public/js/product-edit.js"), /destructive:\s*true/);
    assert.match(read("server/analytics.js"), /oi\.brand_snapshot/);
});
test("Customer signup accepts an optional validated GSTIN and directory never returns password hashes", () => {
    const server = read("server/server.js");
    assert.match(read("public/signup.html"), /id="signup-gst"/);
    assert.match(read("public/js/signup.js"), /gst_number/);
    assert.match(server, /INSERT INTO customers \(phone,name,shop_name,address,password_hash,gst_number,phone_verified_at\)/);
    const start = server.indexOf('app.get("/api/admin/customers"');
    const end = server.indexOf('// Dashboard summary', start);
    assert.ok(start > server.indexOf('app.use("/api", requireAdmin)'));
    assert.doesNotMatch(server.slice(start,end), /password_hash/);
    assert.match(server.slice(start,end), /gst_number/);
    assert.match(read("public/index.html"), /id="customers-button"/);
    assert.match(read("public/index.html"), /id="customers-page"/);
});
test("Migration is additive and archives deleted product identifiers", () => {
    const sql = read("database/migrations/005_customer_gst_product_deletion.sql");
    assert.match(sql, /ADD COLUMN IF NOT EXISTS gst_number/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS deleted_products/);
    assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM customers|DELETE FROM orders/);
});

test("Reused articles preserve historical brand and generation", () => {
    const sql = read("database/migrations/007_article_reuse_history.sql");
    const server = read("server/server.js");
    assert.match(sql,/CREATE TRIGGER order_article_snapshot BEFORE INSERT ON order_items/);
    assert.match(sql,/WHERE oi.product_generation_id IS NULL/);
    assert.doesNotMatch(server,/const retired = await client.query/);
    assert.match(server,/ON CONFLICT \(art_number\) DO UPDATE SET brand=EXCLUDED.brand/);
    assert.match(server,/p.generation_id=oi.product_generation_id/);
    assert.match(server,/previousPrice\?\.brand_snapshot/);
    assert.match(read("server/analytics.js"),/GROUP BY oi.art_number, oi.product_generation_id, oi.brand_snapshot/);
});
test("Inventory correction is admin-only, transactional and rejects stale or pending stock deletions",()=>{
    const server=read("server/server.js");
    const start=server.indexOf('app.patch("/api/products/:artNumber/inventory"');
    const end=server.indexOf('// Admin-only customer directory',start);
    assert.ok(start>server.indexOf('app.use("/api", requireAdmin)'));
    const route=server.slice(start,end);
    for (const token of ["BEGIN","FOR UPDATE","COMMIT","expected_quantity","expected_stock","pending","UPDATE stock SET quantity","DELETE FROM stock","DELETE FROM product_variant"]) assert.ok(route.includes(token),token);
    assert.doesNotMatch(route,/DELETE FROM order_items|DELETE FROM orders/);
    assert.match(read("server/staff-auth.js"),/inventory.correct/);
});
test("Camera and gallery use two direct photo controls; staff billing navigation stays owner-only",()=>{
    const matrix=read("public/js/inventory-matrix.js");
    assert.doesNotMatch(matrix,/matrix-photo-button/);
    assert.match(matrix,/class="matrix-camera-button/);
    assert.match(matrix,/class="matrix-gallery-button/);
    assert.match(matrix,/capture="environment" hidden/);
    assert.match(matrix,/chosenImages.get\(card\)/);
    assert.match(matrix,/processingImages.has\(card\)/);
    assert.match(read("public/billing.html"),/id="billing-staff-button"/);
    assert.match(read("public/js/billing-staff.js"),/session.adminRole === "owner"/);
    const navigation = read("public/js/admin-deeplink.js");
    assert.match(navigation, /get\("page"\)/);
    assert.match(navigation, /route\.page === "staff"/);
    assert.match(navigation, /session\.adminRole !== "owner"/);
});
test("Inventory announcements are additive, time-limited and private to customer catalogue", () => {
    const sql = read("database/migrations/008_customer_inventory_updates.sql");
    assert.match(sql,/ADD COLUMN IF NOT EXISTS announced_new_at timestamptz;/);
    assert.match(sql,/ALTER COLUMN announced_new_at SET DEFAULT now\(\)/);
    assert.doesNotMatch(sql,/UPDATE products|DROP TABLE|DELETE FROM/i);
    const server = read("server/server.js");
    assert.ok(server.indexOf('app.use("/api/customer", requireCustomer)') < server.indexOf('app.get("/api/customer/products"'));
    assert.match(server,/announced_new_at > NOW\(\) - INTERVAL '72 hours'/);
    assert.match(server,/announced_stock_at > NOW\(\) - INTERVAL '72 hours'/);
    const bulk = server.slice(server.indexOf("app.post('/api/inventory/bulk'"),server.indexOf('app.put("/api/products/:artNumber/details"'));
    assert.match(bulk,/if \(mode !== 'product' && hasPositiveStock\) await markStockAnnouncement\(client, art\);\s*await client.query\('COMMIT'\)/);
    const correction=server.slice(server.indexOf('app.patch("/api/products/:artNumber/inventory"'),server.indexOf('app.get("/api/admin/customers"'));
    assert.doesNotMatch(correction,/markStockAnnouncement/);
    assert.match(read("public/customer.html"),/id="inventory-updates"[^>]*hidden/);
    assert.match(read("public/js/customer.js"),/72 \* 60 \* 60 \* 1000/);
});
