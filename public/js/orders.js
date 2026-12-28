// Orders page
// this contsins order cards, details, create/edit/delete options.

(() => {
"use strict";

let allOrders = [];
let editingOrderId = null;
let reservedItems = [];

const ordersButton = document.getElementById("orders-button");
const ordersPage = document.getElementById("orders-page");
const ordersContainer = document.getElementById("orders-container");
const orderSearch = document.getElementById("order-search");
const orderStatusFilter = document.getElementById("order-status-filter");
const addOrderButton = document.getElementById("add-order-button");
const addOrderForm = document.getElementById("add-order-form");
const cancelOrder = document.getElementById("cancel-order");
const orderForm = document.getElementById("order-form");
const orderFormTitle = document.getElementById("order-form-title");
const saveOrderButton = document.getElementById("save-order-button");
const orderItemsContainer = document.getElementById("order-items-container");
const addOrderItemButton = document.getElementById("add-order-item");
const orderDetailsPage = document.getElementById("order-details-page");
const orderDetailsContainer = document.getElementById("order-details-container");
const backToOrders = document.getElementById("back-to-orders");

function orderField(className, row) {
    return row.querySelector(`.${className}`);
}


// Art number suggestions are prefix-filtered; colour/size options depend on art.
// Uses the existing admin-only catalogue API, so no duplicate backend endpoint.
let orderCatalogue = [];
let orderRowSequence = 0;
async function loadOrderCatalogue() {
    const response = await fetch("/api/products", { cache: "no-store" });
    if (!response.ok) throw new Error("Unable to load the product catalogue for order entry.");
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error("Invalid product catalogue response.");
    orderCatalogue = data;
    // The form resets/recreates its rows after this fetch. The server-rendered
    // initial row intentionally has no suggestion list and is replaced entirely.
}
function option(value, label = value) {
    const el = document.createElement("option");
    el.value = String(value);
    el.textContent = String(label);
    return el;
}
function findOrderProduct(art) {
    return orderCatalogue.find(p => String(p.art_number).toLowerCase() === String(art).trim().toLowerCase());
}
function hideOrderArtSuggestions(row) {
    row.querySelector(".order-art-suggestions").hidden = true;
}
function fillOrderArtOptions(row) {
    const art = orderField("order-art-number",row);
    const list = row.querySelector(".order-art-suggestions");
    const query = art.value.trim().toLowerCase();
    list.replaceChildren();
    const matches = orderCatalogue.filter(p => String(p.art_number).toLowerCase().startsWith(query)).slice(0,30);
    if (!matches.length) {
        const empty = document.createElement("p");
        empty.className = "order-art-suggestion-empty";
        empty.textContent = "No matching art numbers";
        list.appendChild(empty);
    }
    for (const product of matches) {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "order-art-suggestion";
        choice.setAttribute("role","option");
        choice.textContent = String(product.art_number);
        // Avoid submitting the surrounding order form when selecting an article.
        choice.addEventListener("mousedown",event => event.preventDefault());
        choice.addEventListener("click",() => {
            art.value = String(product.art_number);
            fillOrderColours(row);
            art.focus({preventScroll:true});
            hideOrderArtSuggestions(row);
        });
        list.appendChild(choice);
    }
}
function itemKey(art, colour) {
    return JSON.stringify([
        String(art).trim().toLowerCase(),
        String(colour).trim().toLowerCase()
    ]);
}

function reservedFor(art, colour) {
    const quantities = {};
    for (const item of reservedItems) {
        if (itemKey(item.art_number, item.colour) === itemKey(art, colour)) {
            quantities[item.size] = (quantities[item.size] || 0) + Number(item.quantity);
        }
    }
    return quantities;
}

function availableFor(product, variant, size) {
    const stock = variant?.stock?.find(entry => Number(entry.size) === Number(size));
    return Number(stock?.quantity || 0) + Number(reservedFor(product?.art_number, variant?.colour)[size] || 0);
}

function fillOrderSizes(row, values = {}) {
    const colour = orderField("order-colour", row).value;
    const product = findOrderProduct(orderField("order-art-number", row).value);
    const variant = product?.variants?.find(v => v.colour === colour);
    const grid = row.querySelector(".order-size-grid");
    const photo = row.querySelector(".order-entry-photo");
    const fallback = row.querySelector(".order-photo-fallback");
    const image = variant?.image || (!variant && product?.variants?.[0]?.image);
    photo.classList.add("hidden");
    photo.removeAttribute("src");
    fallback.classList.toggle("hidden", !product || Boolean(image));
    if (image) {
        photo.alt = `Art ${product.art_number} – ${variant?.colour || product.variants[0].colour}`;
        photo.src = `/images/${encodeURIComponent(image)}`;
        photo.classList.remove("hidden");
    }
    const reserved = reservedFor(product?.art_number, colour);
    OrderSizeGrid.create(grid, OrderSizeGrid.adminSizes(variant, reserved), {
        values,
        maxForSize: size => availableFor(product, variant, size),
        label: `Sizes for ${product?.art_number || ""} ${colour}`,
        emptyText: !product ? "Select an art number first." :
            !variant ? "Select a colour." : "No sizes currently available."
    });
}

function fillOrderColours(row, preferredColour = "", values = {}) {
    const colours = orderField("order-colour", row);
    const product = findOrderProduct(orderField("order-art-number", row).value);
    const previousArt = row.dataset.selectedArt;
    if (product && previousArt === product.art_number && !preferredColour) return;
    row.dataset.selectedArt = product?.art_number || "";
    colours.replaceChildren(option("", "Select colour"));
    for (const variant of product?.variants || []) colours.appendChild(option(variant.colour));
    const preferred = [...colours.options].find(op =>
        op.value.toLowerCase() === String(preferredColour).toLowerCase() && op.value
    );
    if (preferred) {
        colours.value = preferred.value;
    } else if (product?.variants?.length) {
        const first = product.variants.find(variant =>
            OrderSizeGrid.adminSizes(variant, reservedFor(product.art_number, variant.colour)).length
        ) || product.variants[0];
        colours.value = first.colour;
    }
    colours.disabled = !product;
    fillOrderSizes(row, values);
}
function createOrderItemRow(item = null) {
    const row = document.createElement("div");
    row.className = "order-item";
    const id = `order-art-suggestions-${++orderRowSequence}`;
    row.innerHTML = `
        <div class="order-item-header">
            <strong class="order-item-title">Order Item</strong>
            <button type="button" class="remove-order-item secondary-action">Remove Item</button>
        </div>
        <div class="order-art-field">
            <label for="${id}-input">Art No</label>
            <input id="${id}-input" type="text" class="order-art-number" placeholder="Type art number (e.g. 1)..." autocomplete="off" aria-controls="${id}" aria-autocomplete="list" required>
            <div class="order-art-suggestions" id="${id}" role="listbox" hidden></div>
        </div>
        <label>Colour<select class="order-colour" required><option value="">Select art number first</option></select></label>
        <div class="order-photo-panel">
            <img class="order-entry-photo hidden" alt="Selected product">
            <p class="order-photo-fallback size-grid-empty hidden">Photo unavailable</p>
        </div>
        <div class="order-size-panel">
            <h4>Sizes / Quantities</h4>
            <div class="order-size-grid"></div>
        </div>
    `;
    row.querySelector(".order-entry-photo").addEventListener("error", () => {
        row.querySelector(".order-entry-photo").classList.add("hidden");
        row.querySelector(".order-photo-fallback").classList.remove("hidden");
    });
    const artInput = orderField("order-art-number",row);
    artInput.addEventListener("focus", () => {
        fillOrderArtOptions(row);
        row.querySelector(".order-art-suggestions").hidden = false;
    });
    artInput.addEventListener("input", () => {
        fillOrderArtOptions(row);
        row.querySelector(".order-art-suggestions").hidden = false;
        fillOrderColours(row);
    });
    artInput.addEventListener("keydown", event => {
        const suggestions = row.querySelector(".order-art-suggestions");
        if (event.key === "Escape") hideOrderArtSuggestions(row);
        if (event.key === "Enter" && !suggestions.hidden) {
            const first = suggestions.querySelector(".order-art-suggestion");
            if (first) { event.preventDefault(); first.click(); }
        }
        if (event.key === "ArrowDown" && !suggestions.hidden) {
            const first = suggestions.querySelector(".order-art-suggestion");
            if (first) { event.preventDefault(); first.focus(); }
        }
    });
    row.addEventListener("focusout", () => {
        setTimeout(() => {
            if (!row.querySelector(".order-art-field").contains(document.activeElement)) hideOrderArtSuggestions(row);
        },0);
    });
    orderField("order-colour",row).addEventListener("change",() => fillOrderSizes(row));
    fillOrderArtOptions(row);
    if (item) populateOrderRow(row,item);
    else fillOrderColours(row);
    return row;
}

function updateOrderItemRows() {
    const rows = [...orderItemsContainer.querySelectorAll(".order-item")];
    rows.forEach((row, index) => {
        row.querySelector(".order-item-title").textContent = `Item ${index + 1}`;
    });
    document.getElementById("order-items-empty").classList.toggle("hidden", rows.length !== 0);
}

function populateOrderRow(row, item) {
    orderField("order-art-number", row).value = item.art_number ?? "";
    fillOrderArtOptions(row);
    fillOrderColours(row, item.colour ?? "", item.values || {});
}


function resetOrderForm() {
    orderForm.reset();
    addOrderForm.dataset.orderId = "";
    addOrderForm.dataset.draftReady = "false";
    reservedItems = [];
    orderItemsContainer.replaceChildren(createOrderItemRow());
    updateOrderItemRows();
    editingOrderId = null;
    orderFormTitle.textContent = "ADD ORDER";
    saveOrderButton.textContent = "SAVE ORDER";
    saveOrderButton.disabled = false;
}

function openOrdersPage() {
    hideAllMainSections();
    ordersPage.classList.remove("hidden");
    updateActiveNav(ordersButton);
}

function makeOrderAction(label, className, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `order-action-button ${className}`;
    button.textContent = label;
    button.addEventListener("click", async event => {
        event.stopPropagation();
        if (button.disabled) return;
        button.disabled = true;
        try {
            await handler();
        } finally {
            button.disabled = false;
        }
    });
    return button;
}

function orderActions(order, fromDetails = false) {
    const actions = document.createElement("div");
    actions.className = fromDetails ? "order-details-actions" : "order-actions";

    if (String(order.status).toLowerCase() !== "pending") {
        return actions;
    }

    actions.append(
        makeOrderAction("EDIT ORDER", "edit-order-button", () => editOrder(order.id)),
        makeOrderAction("DELETE ORDER", "delete-order-button", () => deleteOrder(order.id)),
        makeOrderAction("COMPLETE ORDER", "complete-order-button", () => completeOrder(order.id))
    );
    return actions;
}

function filterOrders() {
    const query = orderSearch.value.trim().toLowerCase().replace(/^#/, "");
    const selectedStatus = orderStatusFilter.value;

    return allOrders.filter(order => {
        const actualStatus = String(order.status ?? "").trim().toLowerCase();
        const matchesStatus = selectedStatus === "all" || actualStatus === selectedStatus;
        const matchesSearch = [
            order.id, order.company_name, order.address, order.status
        ].some(value => String(value ?? "").toLowerCase().includes(query));

        return matchesStatus && matchesSearch;
    });
}

function displayOrders() {
    ordersContainer.replaceChildren();
    const orders = filterOrders();

    if (orders.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-orders-message";
        empty.textContent = "No orders found.";
        ordersContainer.appendChild(empty);
        return;
    }

    orders.forEach(order => {
        const card = document.createElement("article");
        card.className = "order-card";
        card.tabIndex = 0;
        card.setAttribute("aria-label", `Order ${order.id} for ${order.company_name}. View details.`);

        const info = document.createElement("div");
        info.className = "order-info";
        const heading = document.createElement("div");
        heading.className = "order-title-row";

        const company = document.createElement("h3");
        company.className = "order-company-name";
        company.textContent = order.company_name || "Unnamed company";

        const id = document.createElement("span");
        id.className = "order-id";
        id.textContent = `Order #${order.id}`;
        heading.append(company, id);

        const address = document.createElement("p");
        address.className = "order-address";
        address.textContent = `Address: ${order.address || "Not provided"}`;

        const status = document.createElement("span");
        status.className = `order-status ${String(order.status).toLowerCase() === "pending" ? "pending" : "completed"}`;
        status.textContent = order.status || "Unknown";

        info.append(heading, address, status);
        card.append(info, orderActions(order));

        card.addEventListener("click", () => loadOrderDetails(order.id));
        card.addEventListener("keydown", event => {
            if (event.target === card && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                loadOrderDetails(order.id);
            }
        });
        ordersContainer.appendChild(card);
    });
}

async function readOrderResponse(response) {
    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.error || `Request failed (${response.status}).`);
    }
    return data;
}

async function loadOrders() {
    try {
        const response = await fetch("/api/orders", { cache: "no-store" });
        const data = await readOrderResponse(response);
        if (!Array.isArray(data)) throw new Error("Invalid orders response.");
        allOrders = data;
        displayOrders();
        return true;
    } catch (error) {
        console.error("Loading orders failed:", error);
        ordersContainer.textContent = error.message;
        return false;
    }
}

async function refreshOrderAndStock() {
    const [ordersOk, productsOk] = await Promise.all([
        loadOrders(), refreshProducts()
    ]);
    loadDashboard();
    if (!ordersOk || !productsOk) {
        HawaUI.toast("Saved, but some pages could not refresh. Open the page again to update them.", "warning");
        return false;
    }
    return true;
}

async function loadOrderDetails(orderId) {
    try {
        const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, { cache: "no-store" });
        const order = await readOrderResponse(response);

        const card = document.createElement("div");
        card.className = "order-details-card";
        const heading = document.createElement("div");
        heading.className = "order-details-heading";

        const company = document.createElement("h3");
        company.textContent = order.company_name || "Unnamed company";
        const id = document.createElement("span");
        id.className = "order-id";
        id.textContent = `Order #${order.id}`;
        heading.append(company, id);

        const address = document.createElement("p");
        address.textContent = `Address: ${order.address || "Not provided"}`;
        const status = document.createElement("p");
        status.textContent = `Status: ${order.status}`;
        const itemsHeading = document.createElement("h4");
        itemsHeading.textContent = "ORDER ITEMS";
        const list = document.createElement("div");
        list.className = "order-items-list";

        (order.items || []).forEach((item, index) => {
            const row = document.createElement("div");
            row.className = "order-items-details";
            const title = document.createElement("strong");
            title.textContent = `Item ${index + 1}`;
            row.appendChild(title);

            for (const [label, value] of [
                ["Art No", item.art_number], ["Colour", item.colour],
                ["Size", item.size], ["Quantity", item.quantity]
            ]) {
                const p = document.createElement("p");
                p.textContent = `${label}: ${value}`;
                row.appendChild(p);
            }
            list.appendChild(row);
        });

        card.append(heading, address, status, itemsHeading, list, orderActions(order, true));
        orderDetailsContainer.replaceChildren(card);
        orderDetailsPage.dataset.orderId = String(order.id);
        hideAllMainSections();
        orderDetailsPage.classList.remove("hidden");
        updateActiveNav(ordersButton);
        return true;
    } catch (error) {
        console.error("Order details failed:", error);
        HawaUI.alert(error.message, { title: "Unable to load order details" });
        return false;
    }
}

async function editOrder(orderId) {
    try {
        const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, { cache: "no-store" });
        const order = await readOrderResponse(response);
        if (String(order.status).toLowerCase() !== "pending") {
            throw new Error("Only pending orders can be edited.");
        }
        if (!Array.isArray(order.items) || order.items.length === 0) {
            throw new Error("This order has no items to edit.");
        }

        await loadOrderCatalogue();
        resetOrderForm();
        document.getElementById("order-company-name").value = order.company_name || "";
        document.getElementById("order-address").value = order.address || "";
        reservedItems = order.items;
        const groups = new Map();
        for (const item of order.items) {
            const key = itemKey(item.art_number, item.colour);
            if (!groups.has(key)) {
                groups.set(key, { art_number: item.art_number, colour: item.colour, values: {} });
            }
            const values = groups.get(key).values;
            values[item.size] = (values[item.size] || 0) + Number(item.quantity);
        }
        orderItemsContainer.replaceChildren(...[...groups.values()].map(createOrderItemRow));
        updateOrderItemRows();
        editingOrderId = order.id;
        addOrderForm.dataset.orderId = String(order.id);
        addOrderForm.dataset.draftReady = "true";
        orderFormTitle.textContent = `EDIT ORDER #${order.id}`;
        saveOrderButton.textContent = "UPDATE ORDER";
        hideAllMainSections();
        addOrderForm.classList.remove("hidden");
        updateActiveNav(ordersButton);
        return true;
    } catch (error) {
        console.error("Edit order failed:", error);
        HawaUI.alert(error.message, { title: "Unable to edit order" });
        return false;
    }
}

async function deleteOrder(orderId) {
    const confirmed = await HawaUI.confirm(
        `Delete Order #${orderId}? Its reserved stock will be restored. This cannot be undone.`,
        { title: "Delete order", confirmText: "Delete Order", destructive: true }
    );
    if (!confirmed) return;
    try {
        const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, { method: "DELETE" });
        await readOrderResponse(response);
        openOrdersPage();
        const refreshed = await refreshOrderAndStock();
        if (refreshed) HawaUI.toast(`Order #${orderId} deleted. Stock restored.`);
    } catch (error) {
        console.error("Delete order failed:", error);
        HawaUI.alert(error.message, { title: "Unable to delete order" });
    }
}

async function completeOrder(orderId) {
    const confirmed = await HawaUI.confirm(
        `Mark Order #${orderId} as completed? Completed orders cannot be edited or deleted.`,
        { title: "Complete order", confirmText: "Complete Order" }
    );
    if (!confirmed) return;
    try {
        const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/complete`, { method: "PUT" });
        await readOrderResponse(response);
        const showingDetails = !orderDetailsPage.classList.contains("hidden");
        const refreshed = await refreshOrderAndStock();
        if (showingDetails) await loadOrderDetails(orderId);
        if (refreshed) HawaUI.toast(`Order #${orderId} completed.`);
    } catch (error) {
        console.error("Complete order failed:", error);
        HawaUI.alert(error.message, { title: "Unable to complete order" });
    }
}

ordersButton.addEventListener("click", () => {
    openOrdersPage();
    loadOrders();
});
orderSearch.addEventListener("input", displayOrders);
orderStatusFilter.addEventListener("change", displayOrders);

async function openNewOrder() {
    try {
        await loadOrderCatalogue();
    } catch (error) {
        HawaUI.alert(error.message);
        return false;
    }
    resetOrderForm();
    addOrderForm.dataset.draftReady = "true";
    hideAllMainSections();
    addOrderForm.classList.remove("hidden");
    updateActiveNav(ordersButton);
    return true;
}
addOrderButton.addEventListener("click", openNewOrder);

cancelOrder.addEventListener("click", () => {
    resetOrderForm();
    window.AdminHistory.backTo({ page: "orders" });
});

addOrderItemButton.addEventListener("click", () => {
    const row = createOrderItemRow();
    orderItemsContainer.appendChild(row);
    updateOrderItemRows();
    row.querySelector(".order-art-number").focus();
});

orderItemsContainer.addEventListener("click", event => {
    const removeButton = event.target.closest(".remove-order-item");
    if (!removeButton) return;
    removeButton.closest(".order-item")?.remove();
    updateOrderItemRows();
});

document.getElementById("back-to-order-form").addEventListener("click", () => {
    cancelOrder.click();
});

orderForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (saveOrderButton.disabled) return;
    const companyName = document.getElementById("order-company-name").value.trim();
    const address = document.getElementById("order-address").value.trim();
    const rows = [...orderItemsContainer.querySelectorAll(".order-item")];
    const items = [];
    const combined = new Map();

    try {
        if (!companyName || !address || !rows.length) {
            throw new Error("Enter company name, address and at least one order item.");
        }

        for (const row of rows) {
            const product = findOrderProduct(orderField("order-art-number", row).value);
            const colour = orderField("order-colour", row).value;
            const variant = product?.variants?.find(v => v.colour === colour);
            if (!product || !variant) {
                throw new Error("Select a valid art number and colour for every item.");
            }
            const quantities = OrderSizeGrid.read(
                row.querySelector(".order-size-grid"),
                size => availableFor(product, variant, size)
            );
            if (!quantities.length) {
                throw new Error(`Enter a quantity for ${product.art_number} – ${colour}, or remove that item.`);
            }
            for (const { size, quantity } of quantities) {
                const key = JSON.stringify([itemKey(product.art_number, colour), size]);
                const previous = combined.get(key) || 0;
                if (previous + quantity > availableFor(product, variant, size)) {
                    throw new Error(`Insufficient stock for ${product.art_number} – ${colour}, size ${size}.`);
                }
                combined.set(key, previous + quantity);
                const existing = items.find(item =>
                    itemKey(item.art_number, item.colour) === itemKey(product.art_number, colour) && item.size === size
                );
                if (existing) existing.quantity += quantity;
                else items.push({ art_number: product.art_number, colour, size, quantity });
            }
        }
    } catch (error) {
        HawaUI.toast(error.message, "warning");
        return;
    }

    const orderId = editingOrderId;
    const editing = orderId !== null;
    saveOrderButton.disabled = true;
    saveOrderButton.textContent = editing ? "UPDATING..." : "SAVING...";

    try {
        const response = await fetch(editing ? `/api/orders/${encodeURIComponent(orderId)}` : "/api/orders", {
            method: editing ? "PUT" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ company_name: companyName, address, items })
        });
        await readOrderResponse(response);
        resetOrderForm();
        openOrdersPage();
        const refreshed = await refreshOrderAndStock();
        if (refreshed) HawaUI.toast(editing ? `Order #${orderId} updated.` : "Order created successfully.");
    } catch (error) {
        console.error("Save order failed:", error);
        HawaUI.alert(error.message, { title: "Unable to save order" });
    } finally {
        saveOrderButton.disabled = false;
        saveOrderButton.textContent = editingOrderId !== null ? "UPDATE ORDER" : "SAVE ORDER";
    }
});

backToOrders.addEventListener("click", () => {
    window.AdminHistory.backTo({ page: "orders" });
});

// The history router restores views, including asynchronous order details.
window.AdminOrderViews = { loadOrderDetails, editOrder, openNewOrder };
loadOrders();

})();
