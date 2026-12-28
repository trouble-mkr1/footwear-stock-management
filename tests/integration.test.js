"use strict";

// EXPLICIT OPT-IN. This file writes test records into a disposable PostgreSQL database.
// Never run it against your normal footwear_inventory_new database.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");

require("dotenv").config({ path: path.join(__dirname, "../.env") });
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");

const root = path.resolve(__dirname, "..");
const testDb = process.env.TEST_DB_NAME;

function requireDedicatedDatabase() {
    if (!(["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST || "localhost"))) {
        throw new Error("Integration tests must use a local PostgreSQL host, never Railway.");
    }
    if (process.env.RUN_DB_TESTS !== "YES_I_WANT_TO_TEST") {
        throw new Error("Integration tests are disabled. Set RUN_DB_TESTS=YES_I_WANT_TO_TEST explicitly.");
    }
    if (!testDb || !/^[a-z][a-z0-9_]*_test$/i.test(testDb) ||
        testDb === process.env.DB_NAME) {
        throw new Error("Set TEST_DB_NAME to a dedicated database ending with _test (different from DB_NAME).");
    }
}

async function findUnusedPort() {
    const server = net.createServer();
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const port = server.address().port;
            server.close(() => resolve(port));
        });
    });
}

async function pollUntilReady(url, child) {
    for (let n = 0; n < 80; n++) {
        if (child.exitCode !== null) throw new Error(`Server exited with code ${child.exitCode}`);
        try {
            const response = await fetch(`${url}/api/auth/session`);
            if (response.ok) return;
        } catch (_) { /* Server still starting */ }
        await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error("Test server did not become ready");
}

// One test sequence keeps state changes deterministic and always cleans up fixtures.
test("Order API lifecycle against an isolated PostgreSQL test database", { timeout: 90000 }, async t => {
    requireDedicatedDatabase();

    const pool = new Pool({
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT || 5432),
        database: testDb,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD
    });
    let child;
    const suffix = crypto.randomBytes(5).toString("hex");
    const art = `TEST_${suffix}`;
    const matrixArt = `TESTM_${suffix}`;
    const tempImageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hawa-inventory-test-'));
    const company = `Automated fixture ${suffix}`;
    let variantId;
    let cookie;
    let customerCookie;
    let otherCustomerCookie;
    const fixturePhones = new Set();
    function testPhone() { const phone=String(crypto.randomInt(6000000000,9999999999)); fixturePhones.add(phone); return phone; }
    const customerPhone = testPhone();
    const otherPhone = testPhone();
    let customerId;
    let otherCustomerId;
    let fixtureAdminId;
    const shopName = `${company} customer shop`;
    let base;
    let output = "";

    async function currentQty() {
        const r = await pool.query("SELECT quantity FROM stock WHERE variant_id=$1 AND size=8", [variantId]);
        return Number(r.rows[0]?.quantity);
    }
    async function api(method, route, payload, authenticated = true) {
        const headers = {};
        if (authenticated && cookie) headers.Cookie = cookie;
        if (payload !== undefined) headers["Content-Type"] = "application/json";
        const response = await fetch(base + route, {
            method, headers, body: payload === undefined ? undefined : JSON.stringify(payload)
        });
        let body;
        try { body = await response.json(); } catch (_) { body = null; }
        return { status: response.status, body, headers: response.headers };
    }
    async function authPost(route, payload, browserCookie) {
        const headers={"Content-Type":"application/json"};
        if(browserCookie) headers.Cookie=browserCookie;
        const response=await fetch(base+route,{method:"POST",headers,body:JSON.stringify(payload)});
        return {status:response.status,body:await response.json(),headers:response.headers};
    }
    async function otpProof(phone,purpose="signup",checks=false) {
        const sent=await authPost("/api/auth/otp/send",{phone,purpose});
        assert.equal(sent.status,200,JSON.stringify(sent.body));
        const browserCookie=sent.headers.get("set-cookie")?.split(";")[0];
        assert.ok(browserCookie);
        const payload={phone,purpose,challenge_id:sent.body.challenge_id,otp:"654321"};
        if(checks){
            assert.equal((await authPost("/api/auth/otp/verify",payload)).status,400,"OTP must be browser-bound");
            assert.equal((await authPost("/api/auth/otp/verify",{...payload,otp:"111111"},browserCookie)).status,400);
            assert.equal((await authPost("/api/auth/otp/verify",{...payload,purpose:"reset"},browserCookie)).status,400);
            assert.equal((await authPost("/api/auth/otp/send",{phone,purpose},browserCookie)).status,429);
        }
        const verified=await authPost("/api/auth/otp/verify",payload,browserCookie);
        assert.equal(verified.status,200,JSON.stringify(verified.body));
        assert.equal(verified.body.verified,true);
        return {browserCookie,challenge_id:sent.body.challenge_id};
    }
    async function signup(payload,checks=false) {
        const proof=await otpProof(payload.phone,"signup",checks);
        return authPost("/api/auth/signup",{...payload,confirm_password:payload.password,challenge_id:proof.challenge_id},proof.browserCookie);
    }
    const item = quantity => [{ art_number: art, colour: "Blue", size: 8, quantity }];
    async function customerApi(method, route, payload, useOtherCustomer = false) {
        const headers = { Cookie: useOtherCustomer ? otherCustomerCookie : customerCookie };
        if (payload !== undefined) headers["Content-Type"] = "application/json";
        const response = await fetch(base + route, {
            method, headers, body: payload === undefined ? undefined : JSON.stringify(payload)
        });
        return {
            status: response.status,
            body: await response.json().catch(() => null),
            headers: response.headers
        };
    }

    try {
        // Verify what PostgreSQL actually connected to BEFORE any test writes.
        const identity = await pool.query("SELECT current_database() AS name");
        assert.equal(identity.rows[0].name, testDb, "Unexpected DB connection — refusing writes");
        assert.ok(testDb.endsWith("_test"));

        // Seed unique records in dedicated DB only.
        await pool.query("INSERT INTO products (art_number, price, mrp) VALUES ($1, $2, $3)",
            [art, 499.99, 799.99]);
        const vr = await pool.query(
            "INSERT INTO product_variant (art_number, colour, image) VALUES ($1,$2,$3) RETURNING id",
            [art, "Blue", "test-fixture.jpg"]);
        variantId = vr.rows[0].id;
        await pool.query("INSERT INTO stock (variant_id, size, quantity) VALUES ($1,8,20)", [variantId]);

        const port = await findUnusedPort();
        base = `http://127.0.0.1:${port}`;
        const adminUser = "integration_admin";
        const adminPassword = `Test-${crypto.randomBytes(16).toString("hex")}`;
        const hash = await bcrypt.hash(adminPassword, 10);
        const adminFixture = await pool.query(
            `INSERT INTO admin_users (username,display_name,password_hash,role)
             VALUES ($1,$2,$3,'staff') RETURNING id`, [adminUser,"Integration Test",hash]);
        fixtureAdminId = adminFixture.rows[0].id;
        child = spawn(process.execPath, ["--require",path.join(root,"tests/fixtures/mock-msg91.js"),path.join(root, "server/server.js")], {
            cwd: root,
            env: {
                ...process.env,
                DB_NAME: testDb,
                ADMIN_USERNAME: adminUser,
                ADMIN_PASSWORD_HASH: hash,
                SESSION_SECRET: crypto.randomBytes(32).toString("hex"),
                NODE_ENV: "test", PORT: String(port), IMAGE_STORAGE_MODE:"local", IMAGE_UPLOAD_DIR: tempImageDir, CUSTOMER_SIGNUP_ENABLED: "true", CUSTOMER_OTP_ENABLED:"true", MSG91_AUTH_KEY:"integration-mock-key", MSG91_WIDGET_ID:"integration-mock-widget", OTP_DAILY_LIMIT:"100", PUBLIC_ORIGIN:base
            },
            stdio: ["ignore", "pipe", "pipe"]
        });
        child.stdout.on("data", data => { output = (output + data.toString()).slice(-4000); });
        child.stderr.on("data", data => { output = (output + data.toString()).slice(-4000); });
        await pollUntilReady(base, child);

        await t.test("Health endpoint reports PostgreSQL readiness without authentication", async () => {
            const r = await api("GET", "/healthz", undefined, false);
            assert.equal(r.status, 200, JSON.stringify(r.body));
            assert.deepEqual(r.body, { status: "ok" });
        });
        await t.test("Analytics API requires admin login", async () => {
            const forbidden = await api("GET", "/api/analytics", undefined, false);
            assert.equal(forbidden.status, 401);
        });
        await t.test("Private API requires login", async () => {
            assert.equal((await api("GET", "/api/products", undefined, false)).status, 401);
            assert.equal((await api("POST", "/api/orders", {
                company_name: company, address: "test", items: item(1)
            }, false)).status, 401);
        });
        await t.test("Login validates credentials and saves session", async () => {
            assert.equal((await api("POST", "/api/auth/login", {
                username: adminUser, password: "wrong"
            }, false)).status, 401);
            const result = await api("POST", "/api/auth/login", {
                username: adminUser, password: adminPassword
            }, false);
            assert.equal(result.status, 200, JSON.stringify(result.body));
            cookie = result.headers.get("set-cookie")?.split(";")[0];
            assert.ok(cookie?.startsWith("footwear.sid="), "Session cookie not returned");
            assert.equal((await api("GET", "/api/auth/session")).body.authenticated, true);
        });
        await t.test("Staff cannot manage accounts or read owner activity", async () => {
            assert.equal((await api("GET", "/api/admin/staff")).status, 403);
            assert.equal((await api("GET", "/api/admin/activity")).status, 403);
            assert.equal((await api("POST", "/api/admin/staff", {
                username:"attempted_admin",display_name:"Forbidden",password:"LongPassword123"
            })).status,403);
        });
        async function bulk(mode, data, numberOfImages = 0) {
            const form = new FormData();
            form.append('data', JSON.stringify({ mode, ...data }));
            const jpg = fs.readFileSync(path.join(root, 'public/images/Blue-1001.jpg'));
            for (let n = 0; n < numberOfImages; n++) {
                form.append('images', new Blob([jpg], { type:'image/jpeg' }), `test-${n}.jpg`);
            }
            const response = await fetch(base + '/api/inventory/bulk', {
                method:'POST', headers: {Cookie:cookie}, body:form
            });
            return {status:response.status, body:await response.json()};
        }
        await t.test('Bulk inventory rejects duplicates and rolls back without leaving uploads', async () => {
            const bad = await bulk('product', {
                art_number:matrixArt,brand:'Test Brand',price:499,mrp:799,tags:['Men'],
                variants:[{colour:'Black',sizes:[{size:8,quantity:10},{size:8,quantity:2}]}]
            }, 1);
            assert.equal(bad.status, 400, JSON.stringify(bad.body));
            assert.equal((await pool.query('SELECT * FROM products WHERE art_number=$1',[matrixArt])).rowCount,0);
            // Image unlink is asynchronous; allow it to complete before asserting.
            for (let n=0; n<25 && fs.readdirSync(tempImageDir).length; n++)
                await new Promise(resolve => setTimeout(resolve,20));
            assert.equal(fs.readdirSync(tempImageDir).length,0);
        });
        await t.test('Bulk new product persists multi-colour sizes, brand and tags', async () => {
            const result = await bulk('product', {
                art_number:matrixArt,brand:'Test Brand',price:499,mrp:799,tags:['Men','Sports'],
                variants:[
                    {colour:'Black',sizes:[{size:6,quantity:10},{size:9,quantity:5}]},
                    {colour:'Brown',sizes:[{size:8,quantity:3}]}
                ]
            }, 2);
            assert.equal(result.status,201,JSON.stringify(result.body));
            const admin = await api('GET','/api/products');
            const found=admin.body.find(p=>p.art_number===matrixArt);
            assert.equal(found.brand,'Test Brand');
            assert.deepEqual(found.tags,['Men','Sports']);
            assert.equal(found.variants.length,2);
            assert.equal(found.variants.find(v=>v.colour==='Black').stock.length,2);
        });
        await t.test('Bulk stock increments sizes and a new colour can be added', async () => {
            const stock = await bulk('stock',{
                art_number:matrixArt,variants:[{colour:'Black',sizes:[{size:6,quantity:2},{size:7,quantity:9}]}]
            });
            assert.equal(stock.status,200,JSON.stringify(stock.body));
            const colour = await bulk('colour', {
                art_number:matrixArt,variants:[{colour:'Green',sizes:[{size:8,quantity:4}]}]
            },1);
            assert.equal(colour.status,201,JSON.stringify(colour.body));
            const rows=await pool.query(`SELECT pv.colour,s.size,s.quantity FROM stock s
                JOIN product_variant pv ON pv.id=s.variant_id WHERE pv.art_number=$1`,[matrixArt]);
            assert.equal(Number(rows.rows.find(r=>r.colour==='Black' && r.size===6).quantity),12);
            assert.equal(Number(rows.rows.find(r=>r.colour==='Black' && r.size===7).quantity),9);
            assert.equal(Number(rows.rows.find(r=>r.colour==='Green' && r.size===8).quantity),4);
        });

        await t.test('Bulk mixed stock and new colour saves atomically', async () => {
            const result = await bulk('stock', {
                art_number: matrixArt,
                variants: [
                    {colour:'Black',new_colour:false,sizes:[{size:6,quantity:3}]},
                    {colour:'Purple',new_colour:true,sizes:[{size:44,quantity:7}]}
                ]
            },1);
            assert.equal(result.status,200,JSON.stringify(result.body));
            const rows = await pool.query(`SELECT pv.colour,s.size,s.quantity FROM stock s
                JOIN product_variant pv ON pv.id=s.variant_id WHERE pv.art_number=$1`,[matrixArt]);
            assert.equal(Number(rows.rows.find(r=>r.colour==='Black' && r.size===6).quantity),15);
            assert.equal(Number(rows.rows.find(r=>r.colour==='Purple' && r.size===44).quantity),7);
        });
        await t.test('Bulk mixed submission rolls back stock on duplicate new colour', async () => {
            const before = await pool.query(`SELECT s.quantity FROM stock s
                JOIN product_variant pv ON pv.id=s.variant_id
                WHERE pv.art_number=$1 AND pv.colour='Black' AND s.size=6`,[matrixArt]);
            const failed = await bulk('stock',{
                art_number:matrixArt,
                variants:[
                    {colour:'Black',new_colour:false,sizes:[{size:6,quantity:8}]},
                    {colour:'Purple',new_colour:true,sizes:[{size:44,quantity:2}]}
                ]
            },1);
            assert.equal(failed.status,409,JSON.stringify(failed.body));
            const after = await pool.query(`SELECT s.quantity FROM stock s
                JOIN product_variant pv ON pv.id=s.variant_id
                WHERE pv.art_number=$1 AND pv.colour='Black' AND s.size=6`,[matrixArt]);
            assert.equal(Number(after.rows[0].quantity),Number(before.rows[0].quantity));
        });

        await t.test("Invalid and over-stock order requests do not change stock", async () => {
            assert.equal((await api("POST", "/api/orders", {
                company_name: company, address: "test", items: []
            })).status, 400);
            const bad = await api("POST", "/api/orders", {
                company_name: company, address: "test", items: item(50)
            });
            assert.equal(bad.status, 409, JSON.stringify(bad.body));
            assert.equal(await currentQty(), 20);
        });

        let orderId;
        await t.test("Create order deducts stock and captures price", async () => {
            const r = await api("POST", "/api/orders", {
                company_name: company, address: "test", items: item(3)
            });
            assert.equal(r.status, 201, JSON.stringify(r.body));
            orderId = r.body.order_id;
            assert.ok(Number.isInteger(Number(orderId)));
            assert.equal(await currentQty(), 17);
            const details = await api("GET", `/api/orders/${orderId}`);
            assert.equal(details.status, 200);
            assert.equal(Number(details.body.items[0].unit_price), 499.99);
        });
        await t.test("Edit changes stock, but keeps historical unit price", async () => {
            await pool.query("UPDATE products SET price = 600 WHERE art_number=$1", [art]);
            const r = await api("PUT", `/api/orders/${orderId}`, {
                company_name: company, address: "revised", items: item(5)
            });
            assert.equal(r.status, 200, JSON.stringify(r.body));
            assert.equal(await currentQty(), 15);
            const details = await api("GET", `/api/orders/${orderId}`);
            assert.equal(Number(details.body.items[0].unit_price), 499.99);
        });
        await t.test("Failed edit rolls back quantities and original order", async () => {
            const r = await api("PUT", `/api/orders/${orderId}`, {
                company_name: company, address: "invalid", items: item(999)
            });
            assert.equal(r.status, 409, JSON.stringify(r.body));
            assert.equal(await currentQty(), 15);
            const details = await api("GET", `/api/orders/${orderId}`);
            assert.equal(Number(details.body.items[0].quantity), 5);
            assert.equal(details.body.address, "revised");
        });
        await t.test("Delete pending order restores stock", async () => {
            const r = await api("DELETE", `/api/orders/${orderId}`);
            assert.equal(r.status, 200, JSON.stringify(r.body));
            assert.equal(await currentQty(), 20);
        });
        await t.test("Completed order cannot be edited or deleted", async () => {
            const c = await api("POST", "/api/orders", {
                company_name: company, address: "test", items: item(2)
            });
            assert.equal(c.status, 201, JSON.stringify(c.body));
            const id = c.body.order_id;
            assert.equal(await currentQty(), 18);
            assert.equal((await api("PUT", `/api/orders/${id}/complete`)).status, 200);
            assert.equal((await api("DELETE", `/api/orders/${id}`)).status, 409);
            assert.equal((await api("PUT", `/api/orders/${id}`, {
                company_name: company, address: "test", items: item(1)
            })).status, 409);
            assert.equal(await currentQty(), 18);
        });

        await t.test("Sales analytics report delivered snapshots and delivery date", async () => {
            const report=await api("GET", "/api/analytics");
            assert.equal(report.status, 200, JSON.stringify(report.body));
            assert.ok(report.body.summary.deliveredOrders >= 1);
            assert.ok(report.body.summary.pairsDelivered >= 2);
            assert.ok(report.body.articles.some(row => row.artNumber === art && row.units >= 2));
            assert.ok(report.body.sizes.some(row => row.size === 8));
            // Existing test data may legitimately outrank the new fixture. Determine its rank
            // from complete shop totals rather than assuming it always appears in the top ten.
            const ranked = await pool.query(`WITH totals AS (
                SELECT CASE WHEN o.customer_id IS NULL THEN 'manual:'||lower(btrim(o.company_name)) ELSE 'customer:'||o.customer_id::text END AS shop_key,
                    max(coalesce(nullif(btrim(c.shop_name),''),nullif(btrim(o.company_name),''),'Unnamed shop')) AS shop,
                    sum(oi.quantity) AS units
                FROM orders o JOIN order_items oi ON oi.order_id=o.id LEFT JOIN customers c ON c.id=o.customer_id
                WHERE lower(btrim(o.status))='completed' GROUP BY 1
            ) SELECT shop_key,units,rank() OVER (ORDER BY units DESC,shop) AS position FROM totals`);
            const fixture=ranked.rows.find(row=>row.shop_key==='manual:'+company.toLowerCase());
            assert.ok(fixture && Number(fixture.units)>=2);
            const returned=report.body.shops.find(row=>row.shop===company);
            if(Number(fixture.position)<=10){assert.ok(returned);assert.equal(returned.topArtNumber,art);assert.equal(returned.shopTotal,Number(fixture.units));}
            else {assert.equal(returned,undefined);assert.equal(report.body.shops.length,10);}
            assert.equal(report.body.trends.length, 8);
            // A newly completed order gets its actual timestamp; historical
            // undated rows remain untouched after migration.
            const complete = await pool.query(
                "SELECT completed_at FROM orders WHERE company_name=$1 AND status='Completed' ORDER BY id DESC LIMIT 1",[company]
            );
            assert.ok(complete.rows[0]?.completed_at);
        });
        await t.test("Signup rejects unverified phone numbers and mismatched passwords",async()=>{
            const phone=testPhone(), payload={phone,name:"Unverified",shop_name:"Test",address:"Test",password:"Password123",confirm_password:"Password123"};
            assert.equal((await authPost("/api/auth/signup",payload)).status,400);
            assert.equal((await authPost("/api/auth/signup",{...payload,confirm_password:"different"})).status,400);
            assert.equal((await pool.query("SELECT 1 FROM customers WHERE phone=$1",[phone])).rowCount,0);
        });
        await t.test("Customers can sign up by phone and cannot pick an admin role", async () => {
            const sign = await signup({
                phone: customerPhone, name: "Test Customer", shop_name: shopName,
                address: "Test customer address", password: "CustomerPassword-123", role: "admin"
            }, true);
            assert.equal(sign.status, 201, JSON.stringify(sign.body));
            const dbCustomer = await pool.query("SELECT id, password_hash FROM customers WHERE phone=$1", [customerPhone]);
            customerId = dbCustomer.rows[0].id;
            assert.ok(dbCustomer.rows[0].password_hash.startsWith("$2"));
            const secondSignup = await api("POST", "/api/auth/signup", {
                phone: customerPhone, name: "Duplicate", shop_name: shopName,
                address: "Test", password: "CustomerPassword-123", confirm_password:"CustomerPassword-123"
            }, false);
            assert.equal(secondSignup.status, 409);
        });
        await t.test("Shared login creates a customer session and rejects bad passwords", async () => {
            const bad = await api("POST", "/api/auth/login", {
                username: customerPhone, password: "incorrect-password"
            }, false);
            assert.equal(bad.status, 401);
            const logged = await api("POST", "/api/auth/login", {
                username: customerPhone, password: "CustomerPassword-123"
            }, false);
            assert.equal(logged.status, 200, JSON.stringify(logged.body));
            assert.equal(logged.body.role, "customer");
            assert.equal(logged.body.redirect, "/customer");
            customerCookie = logged.headers.get("set-cookie")?.split(";")[0];
            assert.ok(customerCookie?.startsWith("footwear.sid="));
            const status = await customerApi("GET", "/api/auth/session");
            assert.equal(status.body.role, "customer");
            assert.equal(status.body.authenticated, true);
        });
        await t.test("Customer cannot access admin sales analytics", async () => {
            const forbidden=await customerApi("GET", "/api/analytics");
            assert.equal(forbidden.status, 401);
        });
        await t.test("Customer can only access customer APIs and never sees stock numbers", async () => {
            assert.equal((await customerApi("GET", "/api/products")).status, 401);
            assert.equal((await customerApi("GET", "/api/orders")).status, 401);
            assert.equal((await customerApi("GET", "/api/dashboard")).status, 401);
            assert.equal((await api("GET", "/api/customer/products")).status, 401,
                "Admin must not be treated as customer");
            await pool.query("INSERT INTO stock (variant_id, size, quantity) VALUES ($1, 12, 0)", [variantId]);
            const products = await customerApi("GET", "/api/customer/products");
            assert.equal(products.status, 200, JSON.stringify(products.body));
            const testProduct = products.body.find(p => p.art_number === art);
            assert.ok(testProduct, "Test product missing from catalogue");
            assert.deepEqual(testProduct.variants[0].sizes, [8]);
            assert.equal(JSON.stringify(products.body).includes('"quantity"'), false);
            assert.equal(JSON.stringify(products.body).includes('"stock"'), false);
        });
        await t.test("Customer announcements distinguish new products, restocks, expiry and failed writes", async () => {
            const getMatrix = async () => {
                const r = await customerApi("GET", "/api/customer/products");
                assert.equal(r.status, 200, JSON.stringify(r.body));
                const p = r.body.find(p => p.art_number === matrixArt);
                assert.ok(p);
                return p;
            };
            const initial = await getMatrix();
            assert.ok(initial.new_arrival_at);
            assert.ok(initial.stock_added_at);
            await pool.query("UPDATE products SET announced_new_at=now()-interval '73 hours', announced_stock_at=now()-interval '73 hours' WHERE art_number=$1", [matrixArt]);
            const expired = await getMatrix();
            assert.equal(expired.new_arrival_at, null);
            assert.equal(expired.stock_added_at, null);
            const failed = await bulk('stock', {art_number:matrixArt, variants:[{colour:'MissingColour', sizes:[{size:6,quantity:1}]}]});
            assert.equal(failed.status, 409);
            assert.equal((await getMatrix()).stock_added_at, null);
            // Restore fixture timestamps for subsequent tests.
            await pool.query("UPDATE products SET announced_new_at=$1, announced_stock_at=$2 WHERE art_number=$3", [initial.new_arrival_at, initial.stock_added_at, matrixArt]);
        });
        await t.test("Over-stock customer order rolls back without exposing the stock count", async () => {
            const before = await currentQty();
            const r = await customerApi("POST", "/api/customer/orders", {items: item(999)});
            assert.equal(r.status, 409, JSON.stringify(r.body));
            assert.match(r.body.error, /Not enough stock/);
            assert.equal(r.body.code, "INSUFFICIENT_STOCK");
            assert.deepEqual(r.body.item, { art_number: art, colour: "Blue", size: 8 });
            assert.equal(JSON.stringify(r.body).includes('available_quantity'), false);
            assert.equal(await currentQty(), before);
            const partial = await customerApi("POST", "/api/customer/orders", {
                items: [...item(1), ...item(999)]
            });
            assert.equal(partial.status, 409);
            assert.equal(partial.body.code, "INSUFFICIENT_STOCK");
            assert.deepEqual(partial.body.item, { art_number: art, colour: "Blue", size: 8 });
            assert.equal(await currentQty(), before);
        });
        await t.test("All unavailable cart lines are returned together, without stock counts or deductions", async () => {
            const before = await currentQty();
            const secondBefore = await pool.query(`SELECT s.quantity FROM stock s
                JOIN product_variant pv ON pv.id=s.variant_id
                WHERE pv.art_number=$1 AND pv.colour='Black' AND s.size=6`, [matrixArt]);
            const r = await customerApi("POST", "/api/customer/orders", {
                items: [
                    { art_number: art, colour: "Blue", size: 8, quantity: 999 },
                    { art_number: matrixArt, colour: "Black", size: 6, quantity: 999 },
                    { art_number: matrixArt, colour: "Black", size: 9, quantity: 1 }
                ]
            });
            assert.equal(r.status, 409, JSON.stringify(r.body));
            assert.equal(r.body.code, "MULTIPLE_ITEMS_UNAVAILABLE");
            assert.equal(r.body.issues.length, 2);
            assert.deepEqual(r.body.issues.map(issue => issue.item.art_number).sort(), [art, matrixArt].sort());
            assert.ok(r.body.issues.every(issue => issue.code === "INSUFFICIENT_STOCK"));
            assert.equal(JSON.stringify(r.body).includes('available_quantity'), false);
            assert.equal(JSON.stringify(r.body).includes('remaining_quantity'), false);
            assert.equal(await currentQty(), before);
            const secondAfter = await pool.query(`SELECT s.quantity FROM stock s
                JOIN product_variant pv ON pv.id=s.variant_id
                WHERE pv.art_number=$1 AND pv.colour='Black' AND s.size=6`, [matrixArt]);
            assert.equal(secondAfter.rows[0].quantity, secondBefore.rows[0].quantity);
        });
        await t.test("Repeated same item is checked by its combined quantity", async () => {
            const before = await currentQty();
            const r = await customerApi("POST", "/api/customer/orders", {
                items: [...item(11), ...item(11)]
            });
            assert.equal(r.status, 409, JSON.stringify(r.body));
            assert.equal(r.body.issues.length, 1);
            assert.equal(await currentQty(), before);
        });
        await t.test("Only admin may download a PDF generated from saved order prices", async () => {
            const quantityBefore = await currentQty();
            const result = await api("POST", "/api/orders", {
                company_name: company, address: "Test Street", items: item(1)
            });
            assert.equal(result.status, 201, JSON.stringify(result.body));
            const invoiceId = result.body.order_id;
            assert.equal(await currentQty(), quantityBefore - 1,
                "Creating the invoice's order should deduct one pair");
            // Check the saved order-item price, not the product's original seed price.
            // An earlier edit test intentionally changes the current product price to 600.
            const snapshot = await pool.query(
                "SELECT unit_price FROM order_items WHERE order_id=$1 ORDER BY id LIMIT 1",
                [invoiceId]
            );
            assert.equal(snapshot.rows.length, 1);
            const savedUnitPrice = Number(snapshot.rows[0].unit_price).toLocaleString("en-IN", {
                minimumFractionDigits: 2, maximumFractionDigits: 2
            });
            const forbidden = await fetch(`${base}/api/billing/orders/${invoiceId}/pdf`, {
                headers: {Cookie: customerCookie}
            });
            assert.equal(forbidden.status, 401);
            const response = await fetch(`${base}/api/billing/orders/${invoiceId}/pdf`, {
                headers: {Cookie: cookie}
            });
            assert.equal(response.status, 200);
            assert.match(response.headers.get("content-type"), /application\/pdf/);
            assert.equal(response.headers.get("cache-control"), "private, no-store");
            const pdf = Buffer.from(await response.arrayBuffer());
            assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
            assert.ok(pdf.includes(Buffer.from(`Invoice / Order No.: #${invoiceId}`)));
            assert.ok(pdf.includes(Buffer.from(savedUnitPrice)),
                `PDF should include the saved unit price Rs. ${savedUnitPrice}`);
        });
        await t.test("Customer order uses account identity and is not editable by customer", async () => {
            const quantityBefore = await currentQty();
            const r = await customerApi("POST", "/api/customer/orders", {
                company_name: "Spoofed shop", address: "Spoofed address", items: item(3)
            });
            assert.equal(r.status, 201, JSON.stringify(r.body));
            const data = await pool.query("SELECT customer_id, company_name, address, status FROM orders WHERE id=$1", [r.body.order_id]);
            assert.equal(data.rows[0].customer_id, customerId);
            assert.equal(data.rows[0].company_name, shopName);
            assert.equal(data.rows[0].address, "Test customer address");
            assert.equal(await currentQty(), quantityBefore - 3);
            const listing = await customerApi("GET", "/api/customer/orders");
            assert.equal(listing.status, 200);
            assert.equal(listing.body.find(o => o.id === r.body.order_id).status, "Yet to Receive");
            assert.equal((await customerApi("PUT", `/api/orders/${r.body.order_id}`, {
                company_name: shopName, address: "x", items: item(1)
            })).status, 401);
            assert.equal((await customerApi("DELETE", `/api/orders/${r.body.order_id}`)).status, 401);
        });
        await t.test("Other customers cannot see someone else's order history", async () => {
            const sign = await signup({
                phone: otherPhone, name: "Other Customer", shop_name: "Unrelated Shop",
                address: "Somewhere else", gst_number: "29ABCDE1234F1Z5",
                password: "CustomerPassword-456"
            });
            assert.equal(sign.status, 201, JSON.stringify(sign.body));
            otherCustomerId = (await pool.query("SELECT id FROM customers WHERE phone=$1", [otherPhone])).rows[0].id;
            const login = await api("POST", "/api/auth/login", {
                username: otherPhone, password: "CustomerPassword-456"
            }, false);
            assert.equal(login.status, 200, JSON.stringify(login.body));
            otherCustomerCookie = login.headers.get("set-cookie")?.split(";")[0];
            const orders = await customerApi("GET", "/api/customer/orders", undefined, true);
            assert.equal(orders.status, 200);
            assert.deepEqual(orders.body, []);
        });
        await t.test("Admin customer directory shows optional GSTIN, not password hashes", async () => {
            const notAdmin = await customerApi("GET", "/api/admin/customers");
            assert.equal(notAdmin.status, 401);
            const publicRequest = await api("GET", "/api/admin/customers", undefined, false);
            assert.equal(publicRequest.status, 401);
            const list = await api("GET", "/api/admin/customers");
            assert.equal(list.status, 200);
            const record = list.body.find(row => Number(row.id) === Number(otherCustomerId));
            assert.ok(record);
            assert.equal(record.gst_number, "29ABCDE1234F1Z5");
            assert.equal(record.phone, otherPhone);
            assert.equal(Object.hasOwn(record,"password_hash"), false);
            assert.equal(Object.hasOwn(record,"password"), false);
            const invalidPhone = testPhone();
            const invalid = await api("POST", "/api/auth/signup", {
                phone:invalidPhone, name:"Invalid", shop_name:"Invalid Shop",
                address:"Test", gst_number:"123NOTGST", password:"CustomerPassword-123"
            }, false);
            assert.equal(invalid.status,400);
        });
        await t.test("Customer can edit only their own account details without altering past orders", async () => {
            const old = await customerApi("GET", "/api/customer/profile");
            assert.equal(old.status, 200);
            assert.equal(old.body.phone, customerPhone);
            const oldHash = (await pool.query("SELECT password_hash FROM customers WHERE id=$1", [customerId])).rows[0].password_hash;
            const oldOrders = await pool.query("SELECT id, company_name, address FROM orders WHERE customer_id=$1 ORDER BY id", [customerId]);
            const badGst = await customerApi("PUT", "/api/customer/profile", {
                name:"Updated Name",shop_name:"Updated Shop",address:"Updated Address",gst_number:"INVALID"
            });
            assert.equal(badGst.status, 400);
            const otherBefore = await customerApi("GET", "/api/customer/profile", undefined, true);
            assert.equal(otherBefore.status, 200);
            try {
                const edit = await customerApi("PUT", "/api/customer/profile", {
                    name:"Updated Name",shop_name:"Updated Shop",address:"Updated Address",
                    gst_number:"29ABCDE1234F1Z5",phone:"0000000000",role:"admin",password_hash:"bad"
                });
                assert.equal(edit.status, 200, JSON.stringify(edit.body));
                assert.equal(edit.body.name,"Updated Name");
                assert.equal(edit.body.shop_name,"Updated Shop");
                assert.equal(edit.body.address,"Updated Address");
                assert.equal(edit.body.gst_number,"29ABCDE1234F1Z5");
                assert.equal(edit.body.phone,customerPhone);
                assert.equal(Object.hasOwn(edit.body,"password_hash"),false);
                const fresh = await customerApi("GET", "/api/customer/profile");
                assert.equal(fresh.body.shop_name,"Updated Shop");
                const otherAfter = await customerApi("GET", "/api/customer/profile", undefined, true);
                assert.deepEqual(otherAfter.body,otherBefore.body);
                const savedHash = (await pool.query("SELECT password_hash FROM customers WHERE id=$1", [customerId])).rows[0].password_hash;
                assert.equal(savedHash,oldHash);
                const ordersAfter = await pool.query("SELECT id, company_name, address FROM orders WHERE customer_id=$1 ORDER BY id", [customerId]);
                assert.deepEqual(ordersAfter.rows,oldOrders.rows);
            } finally {
                const restore = await customerApi("PUT", "/api/customer/profile", {
                    name:old.body.name,shop_name:old.body.shop_name,address:old.body.address,
                    gst_number:old.body.gst_number || ""
                });
                assert.equal(restore.status,200,JSON.stringify(restore.body));
            }
        });
        await t.test("Signup rejects seven-character passwords and accepts eight", async () => {
            const shortPhone = testPhone();
            const short = await api("POST", "/api/auth/signup", {
                phone:shortPhone,name:"Short Password",shop_name:"Test Shop",
                address:"Test Address",password:"short77"
            }, false);
            assert.equal(short.status,400);
            const phone = testPhone();
            try {
                const created = await signup({
                    phone,name:"Eight Password",shop_name:"Test Shop",
                    address:"Test Address",password:"eight888"
                });
                assert.equal(created.status,201,JSON.stringify(created.body));
            } finally {
                await pool.query("DELETE FROM customers WHERE phone=$1",[phone]);
            }
        });
        await t.test("Admin completion displays as Received; reorder is a NEW order", async () => {
            const before = await customerApi("GET", "/api/customer/orders");
            const id = before.body[0].id;
            assert.equal((await api("PUT", `/api/orders/${id}/complete`)).status, 200);
            const delivered = await customerApi("GET", "/api/customer/orders");
            assert.equal(delivered.body.find(o => o.id === id).status, "Received");
            const quantityBeforeReorder = await currentQty();
            const reorder = await customerApi("POST", "/api/customer/orders", {items: item(2)});
            assert.equal(reorder.status, 201, JSON.stringify(reorder.body));
            assert.notEqual(reorder.body.order_id, id);
            assert.equal(await currentQty(), quantityBeforeReorder - 2);
        });
        await t.test("Analytics Delivered Orders matches Dashboard even when a Completed order has no saved items", async () => {
            // A past data cleanup could leave a completed order without item lines.
            // Keep the total accurate, but do not invent missing quantities.
            const row = await pool.query(
                "INSERT INTO orders (company_name, address, status) VALUES ($1,$2,'Completed') RETURNING id",
                [company + " itemless", "Integration fixture"]);
            const emptyOrderId = row.rows[0].id;
            try {
                const dashboard = await api("GET", "/api/dashboard");
                const report = await api("GET", "/api/analytics");
                assert.equal(dashboard.status, 200);
                assert.equal(report.status, 200, JSON.stringify(report.body));
                assert.equal(report.body.summary.deliveredOrders, dashboard.body.completedOrders);
                assert.ok(report.body.summary.ordersWithoutItems >= 1);
            } finally {
                await pool.query("DELETE FROM orders WHERE id=$1",[emptyOrderId]);
            }
        });
        await t.test("Admin can edit price, brand and tags without rewriting historical order prices", async () => {
            const url = `/api/products/${encodeURIComponent(art)}/details`;
            const savedBefore = await pool.query(
                "SELECT id, unit_price, mrp FROM order_items WHERE art_number=$1 ORDER BY id",[art]);
            assert.ok(savedBefore.rows.length >= 1);
            const body = {brand:"Integration Brand",price:599.29,mrp:899.99,tags:["Men","Sneakers"]};
            const forbidden = await customerApi("PUT", url, body);
            assert.equal(forbidden.status,401);
            const response = await api("PUT", url, body);
            assert.equal(response.status,200,JSON.stringify(response.body));
            const row = await pool.query("SELECT brand,price,mrp FROM products WHERE art_number=$1",[art]);
            assert.equal(row.rows[0].brand,"Integration Brand");
            assert.equal(Number(row.rows[0].price),599.29);
            assert.equal(Number(row.rows[0].mrp),899.99);
            const tags = await pool.query("SELECT tag FROM product_tags WHERE art_number=$1 ORDER BY tag",[art]);
            assert.deepEqual(tags.rows.map(r=>r.tag),["Men","Sneakers"]);
            const savedAfter = await pool.query(
                "SELECT id, unit_price, mrp FROM order_items WHERE art_number=$1 ORDER BY id",[art]);
            assert.deepEqual(savedAfter.rows,savedBefore.rows,"Historical order snapshots must remain unchanged");
            const bad = await api("PUT",url,{...body,tags:["Sports","sports"]});
            assert.equal(bad.status,400);
            const unchanged = await pool.query("SELECT brand,price FROM products WHERE art_number=$1",[art]);
            assert.equal(unchanged.rows[0].brand,"Integration Brand");
            assert.equal(Number(unchanged.rows[0].price),599.29);
        });
        await t.test("Product deletion blocks pending orders and keeps completed invoices", async () => {
            const delArt = `TESTDEL_${suffix}`;
            let orderId;
            try {
                await pool.query("INSERT INTO products (art_number, price, mrp, brand) VALUES ($1,450,750,$2)",
                    [delArt,"Archived Brand"]);
                await pool.query("INSERT INTO product_tags (art_number,tag) VALUES ($1,'Casual')",[delArt]);
                const variant = await pool.query(
                    "INSERT INTO product_variant (art_number,colour,image) VALUES ($1,'Black','test-fixture.jpg') RETURNING id",[delArt]);
                await pool.query("INSERT INTO stock (variant_id,size,quantity) VALUES ($1,8,10)",[variant.rows[0].id]);
                const forbidden = await customerApi("DELETE",`/api/products/${encodeURIComponent(delArt)}`);
                assert.equal(forbidden.status,401);
                const created = await api("POST","/api/orders",{
                    company_name:company+" deleted",address:"Delete demo",
                    items:[{art_number:delArt,colour:"Black",size:8,quantity:2}]
                });
                assert.equal(created.status,201,JSON.stringify(created.body));
                orderId=created.body.order_id;
                const inventoryPath = `/api/products/${encodeURIComponent(delArt)}/inventory`;
                const oldGeneration = (await pool.query("SELECT generation_id FROM products WHERE art_number=$1",[delArt])).rows[0].generation_id;
                const correction = {action:"set_quantity",variant_id:variant.rows[0].id,size:8,expected_quantity:8,quantity:7};
                assert.equal((await customerApi("PATCH",inventoryPath,correction)).status,401);
                assert.equal((await api("PATCH",inventoryPath,{...correction,expected_quantity:10})).status,409);
                assert.equal((await api("PATCH",inventoryPath,correction)).status,200);
                assert.equal((await api("PATCH",inventoryPath,{action:"delete_size",variant_id:variant.rows[0].id,size:8,expected_quantity:7})).status,409);
                const pending = await api("DELETE",`/api/products/${encodeURIComponent(delArt)}`);
                assert.equal(pending.status,409,JSON.stringify(pending.body));
                assert.equal((await pool.query("SELECT COUNT(*) AS count FROM products WHERE art_number=$1",[delArt])).rows[0].count,"1");
                const completed = await api("PUT",`/api/orders/${orderId}/complete`);
                assert.equal(completed.status,200);
                const deleted = await api("DELETE",`/api/products/${encodeURIComponent(delArt)}`);
                assert.equal(deleted.status,200,JSON.stringify(deleted.body));
                const oldItems = await pool.query("SELECT art_number,quantity,unit_price,mrp FROM order_items WHERE order_id=$1",[orderId]);
                assert.equal(oldItems.rows.length,1);
                assert.equal(oldItems.rows[0].art_number,delArt);
                assert.equal(Number(oldItems.rows[0].unit_price),450);
                assert.equal((await pool.query("SELECT COUNT(*) AS count FROM products WHERE art_number=$1",[delArt])).rows[0].count,"0");
                assert.equal((await pool.query("SELECT COUNT(*) AS count FROM product_variant WHERE art_number=$1",[delArt])).rows[0].count,"0");
                assert.equal((await pool.query("SELECT COUNT(*) AS count FROM product_tags WHERE art_number=$1",[delArt])).rows[0].count,"0");
                const tombstone=await pool.query("SELECT brand FROM deleted_products WHERE art_number=$1",[delArt]);
                assert.equal(tombstone.rows[0].brand,"Archived Brand");
                const invoice=await api("GET", `/api/orders/${orderId}`);
                assert.equal(invoice.status,200);
                const analytics=await api("GET","/api/analytics");
                assert.equal(analytics.status,200);
                assert.ok(analytics.body.brands.some(b=>b.brand==="Archived Brand"));
                const recreated = await bulk("product", {art_number:delArt,brand:"Replacement Brand",price:600,mrp:999,tags:[],variants:[{colour:"Black",sizes:[{size:8,quantity:5},{size:9,quantity:3}]},{colour:"White",sizes:[{size:8,quantity:2}]}]},2);
                assert.equal(recreated.status,201,JSON.stringify(recreated.body));
                const refreshed = (await api("GET","/api/products")).body.find(p=>p.art_number===delArt);
                assert.notEqual(refreshed.generation_id,oldGeneration);
                const black=refreshed.variants.find(v=>v.colour==="Black");
                const white=refreshed.variants.find(v=>v.colour==="White");
                assert.equal((await customerApi("POST","/api/customer/orders",{items:[{art_number:delArt,colour:"Black",size:8,quantity:1,generation_id:oldGeneration}]})).status,409);
                assert.equal((await api("PATCH",inventoryPath,{action:"delete_size",variant_id:black.id,size:9,expected_quantity:3})).status,200);
                assert.equal((await api("PATCH",inventoryPath,{action:"delete_colour",variant_id:white.id,expected_stock:white.stock})).status,200);
                const historic=(await pool.query("SELECT brand_snapshot,product_generation_id,unit_price FROM order_items WHERE order_id=$1",[orderId])).rows[0];
                assert.equal(historic.brand_snapshot,"Archived Brand");
                assert.equal(historic.product_generation_id,oldGeneration);
                assert.equal(Number(historic.unit_price),450);
                assert.equal((await api("DELETE",`/api/products/${encodeURIComponent(delArt)}`,{expected_generation:oldGeneration})).status,409);
                assert.equal((await api("DELETE",`/api/products/${encodeURIComponent(delArt)}`)).status,200);

            } finally {
                if (orderId) {
                    await pool.query("DELETE FROM order_items WHERE order_id=$1",[orderId]);
                    await pool.query("DELETE FROM orders WHERE id=$1",[orderId]);
                }
                await pool.query("DELETE FROM stock WHERE variant_id IN (SELECT id FROM product_variant WHERE art_number=$1)",[delArt]);
                await pool.query("DELETE FROM product_variant WHERE art_number=$1",[delArt]);
                await pool.query("DELETE FROM product_tags WHERE art_number=$1",[delArt]);
                await pool.query("DELETE FROM products WHERE art_number=$1",[delArt]);
                await pool.query("DELETE FROM deleted_products WHERE art_number=$1",[delArt]);
            }
        });
        await t.test("Expired and exhausted OTP challenges cannot be verified",async()=>{
            const phone=testPhone();
            const sent=await authPost("/api/auth/otp/send",{phone,purpose:"signup"});
            assert.equal(sent.status,200);
            const cookie=sent.headers.get("set-cookie").split(";")[0];
            const payload={phone,purpose:"signup",challenge_id:sent.body.challenge_id,otp:"654321"};
            await pool.query("UPDATE customer_otp_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",[payload.challenge_id]);
            assert.equal((await authPost("/api/auth/otp/verify",payload,cookie)).status,400);
            await pool.query("UPDATE customer_otp_challenges SET expires_at=now()+interval '5 minutes',attempts=5 WHERE id=$1",[payload.challenge_id]);
            assert.equal((await authPost("/api/auth/otp/verify",payload,cookie)).status,400);
        });
        await t.test("Password recovery consumes OTP once and revokes old customer sessions",async()=>{
            // Move only this fixture's signup request outside the resend cooldown.
            await pool.query("UPDATE customer_otp_challenges SET created_at=now()-interval '61 seconds' WHERE phone=$1",[customerPhone]);
            const proof=await otpProof(customerPhone,"reset");
            const payload={phone:customerPhone,challenge_id:proof.challenge_id,password:"NewPassword-123",confirm_password:"NewPassword-123"};
            assert.equal((await authPost("/api/auth/password/reset",payload)).status,400);
            assert.equal((await authPost("/api/auth/password/reset",{...payload,confirm_password:"WrongPassword"},proof.browserCookie)).status,400);
            assert.equal((await authPost("/api/auth/password/reset",payload,proof.browserCookie)).status,200);
            assert.equal((await authPost("/api/auth/password/reset",payload,proof.browserCookie)).status,400);
            assert.equal((await customerApi("GET","/api/customer/profile")).status,401);
            assert.equal((await authPost("/api/auth/login",{username:customerPhone,password:"CustomerPassword-123"})).status,401);
            assert.equal((await authPost("/api/auth/login",{username:"+91"+customerPhone,password:payload.password})).status,200);
        });
    } catch (err) {
        err.message += `\nTest server output:\n${output}`;
        throw err;
    } finally {
        if (child && child.exitCode === null) child.kill();
        if (fixtureAdminId) {
            try { await pool.query("DELETE FROM admin_users WHERE id=$1",[fixtureAdminId]); }
            catch(e) { console.error("Admin fixture cleanup failed:",e.message); }
        }

        // Clean up ONLY our isolated fixture, even after a failed assertion.
        // Test order IDs are located using their unique company name.
        try {
            await pool.query("DELETE FROM customer_otp_challenges WHERE phone=ANY($1::text[])",[[...fixturePhones]]);
            // Delete customer fixture orders before the customer rows (FK restrict).
            for (const phone of [customerPhone, otherPhone]) {
                const customers = await pool.query("SELECT id FROM customers WHERE phone=$1", [phone]);
                for (const row of customers.rows) {
                    await pool.query("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id=$1)", [row.id]);
                    await pool.query("DELETE FROM orders WHERE customer_id=$1", [row.id]);
                    await pool.query("DELETE FROM customers WHERE id=$1", [row.id]);
                }
            }
            // Bulk matrix fixture and its tags/images are separate from the order fixture.
            await pool.query('DELETE FROM stock WHERE variant_id IN (SELECT id FROM product_variant WHERE art_number=$1)',[matrixArt]);
            await pool.query('DELETE FROM product_variant WHERE art_number=$1',[matrixArt]);
            await pool.query('DELETE FROM product_tags WHERE art_number=$1',[matrixArt]);
            await pool.query('DELETE FROM products WHERE art_number=$1',[matrixArt]);
            if (variantId !== undefined) {
                await pool.query("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE company_name=$1)", [company]);
                await pool.query("DELETE FROM orders WHERE company_name=$1", [company]);
                await pool.query("DELETE FROM stock WHERE variant_id=$1", [variantId]);
                await pool.query("DELETE FROM product_variant WHERE id=$1", [variantId]);
                await pool.query("DELETE FROM products WHERE art_number=$1", [art]);
            } else {
                await pool.query("DELETE FROM products WHERE art_number=$1", [art]);
            }
        } catch (cleanupError) {
            console.error("Test fixture cleanup failed:", cleanupError);
        }
        await pool.end();
        fs.rmSync(tempImageDir,{recursive:true,force:true});
    }
});
