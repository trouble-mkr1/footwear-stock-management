"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Grid = require("../public/js/order-size-grid");
const { groupInvoiceItems } = require("../public/js/invoice-groups");
const { buildInvoicePdf } = require("../server/invoice-pdf");
const { create } = require("../public/js/app-navigation");

const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");

test("Order grid includes exactly the available sizes, plus an edited order's reserved sizes", () => {
    const black = { stock: [
        { size: 9, quantity: 5 },
        { size: 5, quantity: 20 },
        { size: 6, quantity: 0 },
        { size: 8, quantity: 10 }
    ] };
    const blue = { stock: [{ size: 7, quantity: 4 }] };
    assert.deepEqual(Grid.adminSizes(black), [5, 8, 9]);
    assert.deepEqual(Grid.adminSizes(blue), [7]);
    assert.deepEqual(Grid.adminSizes(black, { 6: 2, 10: 1 }), [5, 6, 8, 9, 10]);
    assert.deepEqual(Grid.adminSizes({ stock: [{ size: 3, quantity: 0 }] }), []);
});

class Element {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.dataset = {};
        this.attributes = {};
        this.validity = { badInput: false };
    }
    appendChild(child) {
        this.children.push(child);
        return child;
    }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener() {}
    createTHead() { return this.appendChild(new Element("thead")); }
    createTBody() { return this.appendChild(new Element("tbody")); }
    insertRow() { return this.appendChild(new Element("tr")); }
    insertCell() { return this.appendChild(new Element("td")); }
    querySelectorAll(selector) {
        assert.equal(selector, "input[data-size]");
        const items = this.tag === "input" && this.dataset.size ? [this] : [];
        return items.concat(this.children.flatMap(child => child.querySelectorAll(selector)));
    }
}

test("Grid renders two aligned rows of only existing sizes and input quantities", () => {
    const oldDocument = global.document;
    global.document = { createElement: tag => new Element(tag) };
    try {
        const container = new Element("div");
        Grid.create(container, [9, 5, 8, 5], {
            values: { 5: 20, 9: 5 },
            maxForSize: size => size === 8 ? 10 : 20
        });
        const table = container.children[0].children[0];
        const headings = table.children[0].children[0].children;
        assert.deepEqual(headings.map(th => th.textContent), ["5", "8", "9"]);
        const inputs = container.querySelectorAll("input[data-size]");
        assert.deepEqual(inputs.map(input => input.dataset.size), ["5", "8", "9"]);
        assert.deepEqual(inputs.map(input => input.max), ["20", "10", "20"]);
        assert.deepEqual(Grid.read(container, () => 20), [
            { size: 5, quantity: 20 }, { size: 9, quantity: 5 }
        ]);
        inputs[1].value = "2";
        assert.deepEqual(Grid.read(container, () => 20).map(item => item.quantity), [20, 2, 5]);
        inputs[1].value = "-1";
        assert.throws(() => Grid.read(container), /valid quantity/);
        Grid.create(container, [], {});
        assert.equal(container.children[0].tag, "p");
        assert.deepEqual(container.querySelectorAll("input[data-size]"), []);
    } finally {
        global.document = oldDocument;
    }
});

test("Blank and zero quantities are ignored; invalid and over-stock numbers are rejected", () => {
    assert.deepEqual(Grid.readValues({ 5: "20", 8: "", 9: 0 }), [{ size: 5, quantity: 20 }]);
    for (const quantity of ["-1", "1.5", "1001", "NaN"]) {
        assert.throws(() => Grid.readValues({ 5: quantity }, () => 1000), /valid quantity/);
    }
    assert.throws(() => Grid.readValues({ 8: 11 }, () => 10), /valid quantity/);
});

const cartItem = (size, quantity, colour = "Black", generation_id = "42") =>
    ({ art_number: "CD-005", colour, size, quantity, generation_id });

test("Cart additions across colours and sizes are atomic, with a 30-line limit", () => {
    const cart = [cartItem(5, 10)];
    const additions = [cartItem(5, 20), cartItem(8, 3), cartItem(5, 1, "Blue")];
    const merged = Grid.mergeCustomerCart(cart, additions);
    assert.deepEqual(merged.map(item => item.quantity), [30, 3, 1]);
    assert.equal(cart[0].quantity, 10);
    assert.throws(() => Grid.mergeCustomerCart(cart, [cartItem(8, 2), cartItem(5, 999)]), /1,000/);
    assert.equal(cart.length, 1);
    assert.throws(() => Grid.mergeCustomerCart([], Array.from({ length: 31 }, (_, i) => cartItem(i + 1, 1))), /Maximum 30/);
    assert.equal(Grid.mergeCustomerCart(cart, [cartItem(5, 1, "Black", "43")]).length, 2);
});

const invoiceItem = (size, quantity, colour = "Black", price = "499.00", mrp = "899.00", generation = "42") => ({
    art_number: "CD-005", colour, size, quantity, unit_price: price, mrp, product_generation_id: generation
});

test("Invoices group by article/colour and saved prices, never by present catalogue prices", () => {
    const items = [
        invoiceItem(9, 5),
        invoiceItem(5, 20),
        invoiceItem(7, 10),
        invoiceItem(5, 2),
        invoiceItem(5, 1, "Blue"),
        invoiceItem(8, 1, "Black", "399.00"),
        invoiceItem(9, 1, "Black", "499.00", null),
        invoiceItem(5, 1, "Black", "499.00", "899.00", "43")
    ];
    const grouped = groupInvoiceItems(items);
    assert.equal(grouped.rows.length, 5);
    assert.deepEqual(grouped.rows[0].sizes, [
        { size: 5, quantity: 22 }, { size: 7, quantity: 10 }, { size: 9, quantity: 5 }
    ]);
    assert.equal(grouped.rows[0].amountPaise, 37 * 49900);
    assert.equal(grouped.totalPaise, 40 * 49900 + 39900);
    assert.throws(() => groupInvoiceItems([invoiceItem(5, 1, "Black", null)]), /invalid prices/);
});

test("Shared PDF displays stacked size and quantity separately with compact grouped totals", () => {
    const items = [invoiceItem(5, 20), invoiceItem(7, 10), invoiceItem(9, 5)];
    const pdf = buildInvoicePdf({ id: 1, company_name: "Test Shop", address: "Market", items });
    const source = pdf.toString("latin1");
    assert.match(source, /\(Size \/ Qty\)/);
    assert.match(source, /\(17,465\.00\)/);
    assert.equal((source.match(/\(CD-005\)/g) || []).length, 1);
    assert.match(source, /\(5\) Tj ET/);
    assert.match(source, /\(20\) Tj ET/);
    assert.match(source, /\/Count 1\b/);
    const many = Array.from({ length: 240 }, (_, i) => invoiceItem(2000 + i, 1));
    const multipage = buildInvoicePdf({ id: 2, company_name: "Large order", address: "Market", items: many }).toString("latin1");
    assert.match(multipage, /\/Count [2-9]\b/);
    for (let i = 0; i < many.length; i++) {
        assert.ok(multipage.includes(`(${2000 + i}) Tj ET`), `Lost size ${2000 + i}`);
    }
});

function mockBrowser() {
    const external = { state: null, url: "https://example.com" };
    const entries = [external, { state: null, url: "/customer" }];
    let index = 1;
    const listeners = {};
    const documentListeners = {};
    const browser = {
        document: {
            addEventListener: (event, listener) => { documentListeners[event] = listener; }
        },
        addEventListener: (event, listener) => { listeners[event] = listener; },
        history: {
            get state() { return entries[index].state; },
            replaceState(state, unused, url) { entries[index] = { state, url }; },
            pushState(state, unused, url) {
                entries.splice(index + 1);
                entries.push({ state, url });
                index++;
            },
            async back() {
                if (index > 0) {
                    index--;
                    await listeners.popstate({ state: entries[index].state });
                }
            },
            async forward() {
                if (index < entries.length - 1) {
                    index++;
                    await listeners.popstate({ state: entries[index].state });
                }
            }
        },
        click: () => documentListeners.click({ isTrusted: true }),
        entryCount: () => entries.length,
        url: () => entries[index].url
    };
    return browser;
}

test("Back navigates between product, cart and catalogue; root confirmation can stay or leave", async () => {
    const browser = mockBrowser();
    const seen = [];
    let leave = false;
    let confirmations = 0;
    const nav = create({
        scope: "customer", initial: { page: "products" },
        url: route => "#" + route.page,
        render: route => { seen.push(route); },
        confirmExit: () => { confirmations++; return leave; }
    }, browser);

    browser.click();
    await nav.go({ page: "product", art: "CD-005" });
    await nav.go({ page: "product", art: "CD-005", cart: true });
    await browser.history.back();
    assert.deepEqual(seen.at(-1), { page: "product", art: "CD-005" });
    await browser.history.back();
    assert.deepEqual(seen.at(-1), { page: "products" });
    assert.equal(confirmations, 0);
    await browser.history.forward();
    assert.equal(seen.at(-1).art, "CD-005");
    await browser.history.back();
    await browser.history.back();
    assert.equal(confirmations, 1);
    assert.equal(browser.url(), "#products");
    leave = true;
    await browser.history.back();
    assert.equal(confirmations, 2);
    assert.equal(browser.url(), "https://example.com");
});

test("Same-route rendering does not grow history; internal billing return has no root guard", async () => {
    const browser = mockBrowser();
    const nav = create({
        scope: "admin", initial: { page: "orders" },
        url: route => "#" + route.page,
        render: () => {},
        protectExit: false,
        confirmExit: () => { throw new Error("Unexpected root guard"); }
    }, browser);
    browser.click();
    assert.equal(browser.entryCount(), 2);
    await nav.go({ page: "orders" });
    assert.equal(browser.entryCount(), 2);
    await nav.go({ page: "order", id: "5" });
    assert.equal(browser.entryCount(), 3);
    await browser.history.back();
    assert.deepEqual(nav.current(), { page: "orders" });
    await browser.history.back();
    assert.equal(browser.url(), "https://example.com");
});

test("Customer availability is filtered without exposing exact stock, and modules are loaded in order", () => {
    const server = read("server/server.js");
    const catalogue = server.slice(server.indexOf('app.get("/api/customer/products"'), server.indexOf("function customerOrderStatus"));
    assert.match(catalogue, /LEFT JOIN stock s ON s\.variant_id = pv\.id AND s\.quantity > 0/);
    assert.doesNotMatch(catalogue.replace("AND s.quantity > 0", ""), /s\.quantity|row\.quantity/);
    for (const [html, pairs] of [
        ["public/index.html", [["app-navigation.js", "admin-deeplink.js"], ["order-size-grid.js", "orders.js"]]],
        ["public/customer.html", [["app-navigation.js", "customer.js"], ["order-size-grid.js", "customer.js"]]],
        ["public/billing.html", [["invoice-groups.js", "billing.js"]]]
    ]) {
        const markup = read(html);
        for (const [first, second] of pairs) {
            assert.ok(markup.indexOf(first) >= 0 && markup.indexOf(first) < markup.indexOf(second));
        }
    }
    assert.match(read("public/css/customer-product-detail.css"), /repeat\(2, minmax\(0, 1fr\)\)/);
    assert.match(read("public/css/order-size-grid.css"), /overflow-x: auto/);
});
