(() => {
    "use strict";
    const byId = id => document.getElementById(id);
    const productsPage = byId("customer-products-page");
    const ordersPage = byId("customer-orders-page");
    const productsTab = byId("customer-products-tab");
    const ordersTab = byId("customer-orders-tab");
    const state = { products: [], orders: [], cart: [], stockIssues: [], brand: "", profile: null };
    const cartPanel = byId("customer-cart-panel");
    const mobileCartToggle = byId("mobile-cart-toggle");
    const cartBackdrop = byId("customer-cart-backdrop");
    let cartOpen = false;
    let navigation;
    let displayedProduct = null;

    function setCartOpen(open) {
        cartOpen = Boolean(open) && window.matchMedia("(max-width: 970px)").matches;
        cartPanel.classList.toggle("is-open", cartOpen);
        document.body.classList.toggle("customer-cart-open", cartOpen);
        cartBackdrop.hidden = !cartOpen;
        mobileCartToggle.setAttribute("aria-expanded", String(cartOpen));
        if (cartOpen && window.matchMedia("(max-width: 970px)").matches) {
            byId("close-cart-button").focus();
        }
    }

    function sameCartItem(a, b) {
        return a && b && String(a.art_number).trim().toLowerCase() === String(b.art_number).trim().toLowerCase()
            && String(a.colour).trim().toLowerCase() === String(b.colour).trim().toLowerCase()
            && Number(a.size) === Number(b.size);
    }

    function clearStockIssue(changedItem) {
        if (changedItem) {
            // Correcting one line should not hide warnings on other unavailable lines.
            state.stockIssues = state.stockIssues.filter(issue => !sameCartItem(issue.item, changedItem));
        } else {
            state.stockIssues = [];
        }
    }

    function node(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined) el.textContent = String(text);
        return el;
    }
    const money = amount => `₹${Number(amount || 0).toLocaleString("en-IN", {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
    function showPage(page, replace = false) {
        return navigation.go({ page }, replace);
    }

    function displayPage(page) {
        const products = page === "products";
        if (!products) setCartOpen(false);
        productsPage.classList.toggle("hidden", !products);
        ordersPage.classList.toggle("hidden", products);
        productsTab.classList.toggle("active", products);
        ordersTab.classList.toggle("active", !products);
        if (products) {
            productsTab.setAttribute("aria-current", "page");
            ordersTab.removeAttribute("aria-current");
        } else {
            ordersTab.setAttribute("aria-current", "page");
            productsTab.removeAttribute("aria-current");
            loadOrders();
        }
    }
    async function api(route, options = {}) {
        const response = await fetch(route, options);
        if (response.status === 401) {
            window.location.replace("/");
            throw new Error("Please sign in again.");
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const error = new Error(data.error || "Something went wrong. Please try again.");
            if (typeof data.code === "string") error.code = data.code;
            if (data.item && typeof data.item === "object") error.item = data.item;
            if (Array.isArray(data.issues)) error.issues = data.issues;
            throw error;
        }
        return data;
    }
    function imageFor(variant) {
        if (!variant?.image || !/^[a-zA-Z0-9_.-]+$/.test(variant.image)) return null;
        return `/images/${encodeURIComponent(variant.image)}`;
    }
    function findProduct(art) { return state.products.find(p => p.art_number === art); }

    const brandKey = value => String(value || "Unbranded").trim().toLowerCase() || "unbranded";
    function renderBrandFilters() {
        const strip = byId("customer-brand-filters");
        strip.replaceChildren();
        const brands = new Map();
        for (const product of state.products) {
            const label = String(product.brand || "Unbranded").trim() || "Unbranded";
            if (!brands.has(brandKey(label))) brands.set(brandKey(label), label);
        }
        if (state.brand && !brands.has(state.brand)) state.brand = "";
        for (const [key, label] of [["", "All Brands"], ...[...brands].sort((a,b) => a[1].localeCompare(b[1]))]) {
            const button = node("button", "brand-filter-chip", label);
            button.type = "button";
            button.setAttribute("aria-pressed", String(state.brand === key));
            button.addEventListener("click", () => {
                state.brand = key;
                renderBrandFilters();
                renderProducts();
            });
            strip.appendChild(button);
        }
    }
    function renderInventoryUpdates() {
        const section = byId("inventory-updates");
        const list = byId("inventory-update-list");
        const recent = value => {
            const time = Date.parse(value);
            return Number.isFinite(time) && time > Date.now() - 72 * 60 * 60 * 1000;
        };
        const arrivals = state.products.filter(p => recent(p.new_arrival_at));
        const restocks = state.products.filter(p => recent(p.stock_added_at) && !recent(p.new_arrival_at));
        list.replaceChildren();
        for (const [title, products, field] of [["New products added — check them out!", arrivals, "new_arrival_at"],
                ["New stock added for these art numbers", restocks, "stock_added_at"]]) {
            if (!products.length) continue;
            const group = node("details", "inventory-update-group");
            group.open = true;
            group.appendChild(node("summary", "", `${title} (${products.length})`));
            const links = node("div", "inventory-update-links");
            for (const product of [...products].sort((a,b) => Date.parse(b[field]) - Date.parse(a[field]))) {
                const button = node("button", "inventory-update-link", `Art No: ${product.art_number}`);
                button.type = "button";
                button.addEventListener("click", () => {
                    showPage("products");
                    state.brand = "";
                    byId("customer-search").value = product.art_number;
                    renderBrandFilters();
                    renderProducts();
                    byId("customer-search").scrollIntoView({block:"center", behavior:"smooth"});
                });
                links.appendChild(button);
            }
            group.appendChild(links);
            list.appendChild(group);
        }
        section.hidden = !list.childElementCount;
    }
    function renderProducts() {
        const list = byId("customer-products");
        list.replaceChildren();
        const search = byId("customer-search").value.trim().toLowerCase();
        const products = state.products.filter(p => (!state.brand || brandKey(p.brand) === state.brand) &&
            [String(p.art_number), p.brand || '', ...(p.tags || [])]
            .some(value => String(value).toLowerCase().includes(search)));
        if (!products.length) {
            list.appendChild(node("p", "empty-state", "No products found."));
            return;
        }
        for (const product of products) {
            const card = node("button", "product-card customer-photo-card");
            card.type = "button";
            card.setAttribute("aria-label", `View art number ${product.art_number}`);
            const variant = product.variants?.find(v => v.sizes?.length && imageFor(v))
                || product.variants?.find(v => imageFor(v));
            card.appendChild(productPicture(variant, `Footwear art number ${product.art_number}`));

            const body = node("div", "product-card-body");
            body.appendChild(node("h3", "", `Art No: ${product.art_number}`));
            body.appendChild(productPricing(product));
            appendSalesBadges(body, product);
            card.appendChild(body);
            card.addEventListener("click", () => openProduct(product));
            list.appendChild(card);
        }
    }

    function productPicture(variant, alt, className = "product-image") {
        const picture = node("div", "customer-picture-frame");
        const src = imageFor(variant);
        const fallback = node("div", "product-image-fallback", "Photo unavailable");
        if (!src) {
            picture.appendChild(fallback);
            return picture;
        }

        const image = node("img", className);
        image.alt = alt;
        image.loading = className === "product-image" ? "lazy" : "eager";
        image.addEventListener("error", () => image.replaceWith(fallback), { once: true });
        image.src = src;
        picture.appendChild(image);
        return picture;
    }

    function productPricing(product) {
        const pricing = node("div", "customer-pricing");
        pricing.appendChild(node("span", "price", `Unit: ${money(product.price)}`));
        if (product.mrp != null && product.mrp !== "" && Number(product.mrp) > 0) {
            pricing.appendChild(node("span", "customer-mrp", `MRP: ${money(product.mrp)}`));
        }
        return pricing;
    }

    function appendSalesBadges(body, product) {
        const badges = node("div", "customer-sales-badges");
        if (product.top_seller === true) badges.appendChild(node("span", "customer-popular-badge", "Top Seller"));
        if (product.trending === true) badges.appendChild(node("span", "customer-popular-badge customer-trending-badge", "Trending · 30 days"));
        if (product.popular === true) badges.appendChild(node("span", "customer-popular-badge", "Popular with shops"));
        if (badges.childElementCount) body.appendChild(badges);
    }

    function showCatalogue() {
        displayedProduct = null;
        productsPage.classList.remove("showing-product");
        byId("customer-catalogue-list").classList.remove("hidden");
        byId("customer-product-detail").classList.add("hidden");
        byId("customer-product-detail").replaceChildren();
        byId("customer-products-title").textContent = "Products";
    }

    function customerRouteFromURL() {
        const params = new URLSearchParams(location.hash.slice(1));
        const art = params.get("product");
        const route = art ? { page: "product", art }
            : { page: params.get("view") === "orders" ? "orders" : "products" };
        if (params.get("cart") === "1" && route.page !== "orders") route.cart = true;
        return route;
    }

    function customerRouteURL(route) {
        const params = new URLSearchParams();
        if (route.page === "product") params.set("product", route.art);
        else params.set("view", route.page);
        if (route.cart) params.set("cart", "1");
        return location.pathname + location.search + "#" + params.toString();
    }

    function openProduct(product) {
        navigation.go({ page: "product", art: product.art_number });
    }

    function openCart() {
        if (!window.matchMedia("(max-width: 970px)").matches) return;
        const route = navigation.current();
        if (route.page !== "orders") navigation.go({ ...route, cart: true });
    }

    function closeCart() {
        const route = navigation.current();
        if (route.cart) {
            const { cart, ...base } = route;
            navigation.backTo(base);
        } else {
            setCartOpen(false);
        }
    }

    function renderStoreRoute(route) {
        document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
        if (route.page === "orders") {
            showCatalogue();
            displayPage("orders");
            window.scrollTo({ top: 0 });
            return;
        }

        displayPage("products");
        const product = route.page === "product" && findProduct(route.art);
        if (product) {
            // Opening or closing the mobile cart must not erase an in-progress
            // product matrix. Rebuild only when navigating to another product.
            if (displayedProduct !== product) {
                renderProductDetail(product);
                window.scrollTo({ top: 0 });
            }
        } else {
            if (displayedProduct) window.scrollTo({ top: 0 });
            showCatalogue();
        }

        if (route.cart && window.matchMedia("(max-width: 970px)").matches) {
            setCartOpen(true);
        } else {
            setCartOpen(false);
        }

        if (route.page === "product" && !product) {
            return { page: "products", ...(route.cart ? { cart: true } : {}) };
        }
    }

    function renderProductDetail(product) {
        const detail = byId("customer-product-detail");
        displayedProduct = product;
        productsPage.classList.add("showing-product");
        byId("customer-catalogue-list").classList.add("hidden");
        detail.classList.remove("hidden");
        detail.replaceChildren();
        byId("customer-products-title").textContent = "Product Details";

        const back = node("button", "outline-btn customer-detail-back", "← Back to Products");
        back.type = "button";
        back.addEventListener("click", () => {
            navigation.backTo({ page: "products" });
        });

        const heading = node("div", "customer-detail-heading");
        heading.append(node("h2", "", `Art No: ${product.art_number}`), productPricing(product));
        const colours = node("div", "customer-detail-colours");
        colours.setAttribute("role", "group");
        colours.setAttribute("aria-label", "Product colours");
        const pictureBox = node("div", "customer-detail-picture");
        const panel = node("div", "customer-detail-order");
        const selectedLabel = node("h3");
        const grid = node("div", "customer-detail-grid");
        const note = node("p", "muted", "Enter quantities by size. Switch colours to add more sizes, then tap Add to Order once. Blank or zero quantities are ignored.");
        const add = node("button", "primary-btn customer-detail-add", "Add to Order");
        add.type = "button";
        const variants = product.variants || [];
        const drafts = new Map();
        let selected = null;

        function saveCurrentGrid() {
            if (!selected) return;
            const entries = OrderSizeGrid.read(grid, () => 1000);
            drafts.set(selected.colour, Object.fromEntries(entries.map(item => [item.size, item.quantity])));
        }

        function selectColour(variant) {
            if (selected === variant) return;
            try {
                saveCurrentGrid();
            } catch (error) {
                HawaUI.toast(error.message, "warning");
                return;
            }
            selected = variant;
            for (const button of colours.children) {
                button.setAttribute("aria-pressed", String(button.dataset.colour === variant.colour));
            }
            selectedLabel.textContent = `${variant.colour} · Sizes / Quantities`;
            pictureBox.replaceChildren(productPicture(
                variant, `Footwear art ${product.art_number} in ${variant.colour}`, "customer-detail-image"
            ));
            OrderSizeGrid.create(grid, variant.sizes || [], {
                values: drafts.get(variant.colour) || {},
                maxForSize: () => 1000,
                label: `Sizes for ${product.art_number} – ${variant.colour}`
            });
        }

        for (const variant of variants) {
            const button = node("button", "customer-colour-tab", variant.colour);
            button.type = "button";
            button.dataset.colour = variant.colour;
            button.setAttribute("aria-pressed", "false");
            button.addEventListener("click", () => selectColour(variant));
            colours.appendChild(button);
        }

        add.disabled = !variants.some(variant => variant.sizes?.length);
        add.addEventListener("click", () => {
            try {
                saveCurrentGrid();
                const additions = [];
                for (const variant of variants) {
                    for (const entry of OrderSizeGrid.readValues(drafts.get(variant.colour) || {}, () => 1000)) {
                        additions.push({
                            art_number: product.art_number,
                            colour: variant.colour,
                            size: entry.size,
                            quantity: entry.quantity,
                            generation_id: product.generation_id
                        });
                    }
                }

                if (!additions.length) throw new Error("Enter at least one quantity.");
                state.cart = OrderSizeGrid.mergeCustomerCart(state.cart, additions);
                for (const item of additions) clearStockIssue(item);
                drafts.clear();
                OrderSizeGrid.create(grid, selected.sizes || [], {
                    maxForSize: () => 1000,
                    label: `Sizes for ${product.art_number} – ${selected.colour}`
                });
                renderCart();
                HawaUI.toast("Added to your order.");
            } catch (error) {
                HawaUI.alert(error.message);
            }
        });

        panel.append(selectedLabel, grid, note, add);
        const content = node("div", "customer-detail-content");
        content.append(pictureBox, panel);
        detail.append(back, heading, colours, content);
        if (product.brand) detail.appendChild(node("p", "muted", `Brand: ${product.brand}`));
        if (Array.isArray(product.tags) && product.tags.length) {
            const tags = node("div", "customer-tags");
            for (const tag of product.tags) tags.appendChild(node("span", "customer-tag", tag));
            detail.appendChild(tags);
        }
        const first = variants.find(variant => variant.sizes?.length) || variants[0];
        if (first) selectColour(first);
        else selectedLabel.textContent = "No colours currently available.";
        detail.focus({ preventScroll: true });
    }

    function renderCart() {
        const cart = byId("customer-cart");
        cart.replaceChildren();
        byId("cart-count").textContent = `${state.cart.length} item ${state.cart.length === 1 ? "type" : "types"}`;
        byId("mobile-cart-label").textContent = `View Order (${state.cart.length})`;
        const issue = byId("cart-stock-error");
        issue.classList.toggle("hidden", state.stockIssues.length === 0);
        issue.replaceChildren();
        if (state.stockIssues.length) {
            issue.appendChild(node("strong", "", `${state.stockIssues.length} ${state.stockIssues.length === 1 ? "item needs" : "items need"} attention:`));
            const list = node("ul", "cart-stock-issue-list");
            for (const problem of state.stockIssues) list.appendChild(node("li", "", problem.message));
            issue.appendChild(list);
        }
        byId("place-order-button").disabled = state.cart.length === 0;
        if (!state.cart.length) {
            cart.appendChild(node("p", "muted", "Your order is empty."));
        }
        let total = 0;
        for (const item of state.cart) {
            const product = findProduct(item.art_number);
            const price = Number(product?.price || 0);
            total += price * item.quantity;
            const row = node("div", "cart-item");
            if (state.stockIssues.some(issue => sameCartItem(item, issue.item))) {
                row.classList.add("cart-item-stock-issue");
                row.setAttribute("data-stock-issue", "true");
            }
            const info = node("div");
            info.append(node("strong", "", `Art ${item.art_number} · ${item.colour} · Size ${item.size}`),
                node("p", "", `${money(price)} per pair`));
            const input = node("input");
            input.type = "number"; input.min = "1"; input.max = "1000"; input.step = "1";
            input.value = String(item.quantity); input.setAttribute("aria-label", `Quantity for art ${item.art_number}`);
            input.addEventListener("change", () => {
                const value = Number(input.value);
                if (!Number.isInteger(value) || value < 1 || value > 1000) {
                    input.value = String(item.quantity);
                    HawaUI.toast("Quantity must be between 1 and 1,000.", "warning");
                    return;
                }
                item.quantity = value;
                clearStockIssue(item);
                // Do not replace a focused number input from inside its own change event.
                // Rebuild on the next event-loop turn to avoid nested blur/change dispatch.
                setTimeout(renderCart, 0);
            });
            const remove = node("button", "cart-remove", "Remove");
            remove.type = "button";
            remove.addEventListener("click", () => {
                state.cart = state.cart.filter(entry => entry !== item);
                clearStockIssue(item);
                renderCart();
            });
            row.append(info, input, remove); cart.append(row);
        }
        byId("cart-total").textContent = `Estimated total: ${money(total)}`;
        byId("mobile-cart-total").textContent = money(total);
    }

    async function placeOrder() {
        if (!state.cart.length) return;
        const approved = await HawaUI.confirm("Place this order with the selected items and quantities?", {
            title: "Confirm Order", confirmText: "Place Order"
        });
        if (!approved) return;
        const button = byId("place-order-button");
        button.disabled = true;
        try {
            const result = await api("/api/customer/orders", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({ items: state.cart })
            });
            state.cart = [];
            clearStockIssue();
            renderCart();
            setCartOpen(false);
            HawaUI.toast(`Order #${result.order_id} placed successfully.`);
            showPage("orders", Boolean(navigation.current().cart));
            // Refresh the catalogue after checkout so newly sold-out sizes disappear.
            try {
                state.products = await api("/api/customer/products");
                renderInventoryUpdates();
                renderBrandFilters();
                renderProducts();
            } catch (error) {
                console.error("Unable to refresh catalogue after checkout:", error);
            }
        } catch (error) {
            const issues = Array.isArray(error.issues) && error.issues.length
                ? error.issues
                : (error.item ? [{ code: error.code, item: error.item, message: error.message }] : []);
            if (issues.length && issues.every(issue =>
                (issue.code === "INSUFFICIENT_STOCK" || issue.code === "ITEM_UNAVAILABLE") && issue.item)) {
                state.stockIssues = issues.map(issue => ({ item: issue.item, message: issue.message || error.message }));
                renderCart();
                openCart();
                byId("cart-stock-error").focus();
            } else {
                await HawaUI.alert(error.message, {title: "Unable to place order"});
            }
        } finally {
            button.disabled = state.cart.length === 0;
        }
    }

    function renderOrders() {
        const list = byId("customer-orders");
        list.replaceChildren();
        if (!state.orders.length) {
            list.appendChild(node("p", "empty-state", "You have not placed any orders yet."));
            return;
        }
        for (const order of state.orders) {
            const card = node("article", "customer-order-card");
            const header = node("div", "customer-order-header");
            const delivered = order.status === "Received";
            header.append(node("h3", "", `Order #${order.id}`),
                node("span", `delivery-tag ${delivered ? "delivered" : "pending"}`, order.status));
            card.appendChild(header);
            const items = node("ul", "order-detail-list");
            let total = 0;
            for (const item of order.items || []) {
                total += Number(item.unit_price || 0) * Number(item.quantity || 0);
                items.appendChild(node("li", "", `Art ${item.art_number} · ${item.colour} · Size ${item.size} · Qty ${item.quantity} · ${money(item.unit_price)} per pair`));
            }
            card.append(items);
            const summary = node("div", "order-summary");
            summary.appendChild(node("strong", "", `Order total: ${money(total)}`));
            if (delivered) {
                const reorder = node("button", "outline-btn", "Order Again");
                reorder.type = "button";
                reorder.addEventListener("click", () => {
                    const copied = (order.items || []).map(item => ({
                        art_number: item.art_number, colour: item.colour,
                        size: Number(item.size), quantity: Number(item.quantity), generation_id: item.generation_id
                    }));
                    if (!copied.length) return;
                    if (copied.some(item => !item.generation_id || String(findProduct(item.art_number)?.generation_id) !== String(item.generation_id))) {
                        HawaUI.alert("Some articles were removed or replaced. Please select the current products manually."); return;
                    }
                    if (copied.length > 30) { HawaUI.alert("Too many items to reorder together."); return; }
                    state.cart = copied;
                    clearStockIssue();
                    renderCart();
                    showPage("products");
                    if (window.matchMedia("(max-width: 970px)").matches) {
                        openCart();
                    } else {
                        byId("customer-cart-panel").scrollIntoView({behavior: "smooth", block: "start"});
                    }
                    HawaUI.toast("Previous items copied. Review current prices and quantities before placing your order.", "warning");
                });
                summary.appendChild(reorder);
            }
            card.appendChild(summary);
            list.appendChild(card);
        }
    }

    async function loadOrders() {
        try {
            state.orders = await api("/api/customer/orders");
            renderOrders();
        } catch (error) {
            byId("customer-orders").replaceChildren(node("p", "empty-state", error.message));
        }
    }

    async function contact() {
        const dialog = byId("customer-contact-dialog");
        const shopsBox = byId("contact-shops");
        const phonesBox = byId("contact-phones");
        shopsBox.replaceChildren();
        phonesBox.replaceChildren();
        try {
            const result = await api("/api/customer/contact");
            for (const shop of (result.shops || [])) {
                const card = node("section", "contact-shop-card");
                card.appendChild(node("h3", "", shop.name));
                card.appendChild(node("p", "", shop.address));
                shopsBox.appendChild(card);
            }
            if (!shopsBox.children.length) shopsBox.appendChild(node("p", "muted", "Shop addresses will be available soon."));
            for (const phone of (result.phones || [])) {
                const link = node("a", "contact-phone", phone);
                link.href = `tel:${phone.replace(/[^+0-9]/g, "")}`;
                link.setAttribute("aria-label", `Call ${phone}`);
                phonesBox.appendChild(link);
            }
            if (!phonesBox.children.length) phonesBox.appendChild(node("p", "muted", "Phone numbers will be available soon."));
            if (!dialog.open) dialog.showModal();
        } catch (error) { await HawaUI.alert(error.message); }
    }

    function shopInitials(shopName) {
        const words = String(shopName || "").trim().split(/\s+/u).filter(Boolean);
        if (!words.length) return "?";
        const initials = words.length >= 2
            ? [Array.from(words[0])[0], Array.from(words[1])[0]].join("")
            : Array.from(words[0]).slice(0, 2).join("");
        return initials.toLocaleUpperCase();
    }

    function displayProfile(profile) {
        state.profile = profile;
        byId("welcome-title").textContent = `Welcome, ${profile.name}`;
        byId("welcome-shop").textContent = profile.shop_name;
        byId("customer-initials").textContent = shopInitials(profile.shop_name);
        byId("customer-profile-button").title = `View ${profile.shop_name} account details`;
    }

    function fillProfileForm(profile) {
        byId("profile-name").value = profile.name || "";
        byId("profile-phone").value = profile.phone || "";
        byId("profile-shop").value = profile.shop_name || "";
        byId("profile-address").value = profile.address || "";
        byId("profile-gst").value = profile.gst_number || "";
        byId("profile-error").textContent = "";
    }

    async function saveProfile(event) {
        event.preventDefault();
        const save = byId("profile-save");
        const errorText = byId("profile-error");
        errorText.textContent = "";
        const gst_number = byId("profile-gst").value.trim().toUpperCase();
        if (gst_number && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(gst_number)) {
            errorText.textContent = "Please enter a valid GSTIN or leave it blank.";
            return;
        }
        save.disabled = true;
        try {
            const updated = await api("/api/customer/profile", {
                method: "PUT", headers: {"Content-Type":"application/json"},
                body: JSON.stringify({
                    name: byId("profile-name").value.trim(),
                    shop_name: byId("profile-shop").value.trim(),
                    address: byId("profile-address").value.trim(), gst_number
                })
            });
            displayProfile(updated);
            byId("customer-profile-dialog").close();
            HawaUI.toast("Account details updated.", "success");
        } catch (error) {
            errorText.textContent = error.message;
        } finally {
            save.disabled = false;
        }
    }

    async function boot() {
        // Expire banners in an open tab without interrupting the shopping cart.
        window.setInterval(() => {
            const section = byId("inventory-updates");
            if (!section.hidden && state.products.some(p => [p.new_arrival_at,p.stock_added_at].some(v => v && Date.parse(v) <= Date.now() - 72*60*60*1000))) {
                state.products.forEach(p => {
                    for (const key of ["new_arrival_at","stock_added_at"]) {
                        if (p[key] && Date.parse(p[key]) <= Date.now() - 72*60*60*1000) p[key] = null;
                    }
                });
                renderInventoryUpdates();
            }
        }, 60000);
        byId("customer-profile-button").addEventListener("click", () => {
            if (!state.profile) return;
            fillProfileForm(state.profile);
            byId("customer-profile-dialog").showModal();
        });
        byId("customer-profile-close").addEventListener("click", () => byId("customer-profile-dialog").close());
        byId("customer-profile-form").addEventListener("submit", saveProfile);
        document.querySelector(".customer-header .brand").addEventListener("click", event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            showPage("products");
        });
        productsTab.addEventListener("click", () => showPage("products"));
        ordersTab.addEventListener("click", () => showPage("orders"));
        byId("customer-search").addEventListener("input", renderProducts);
        byId("place-order-button").addEventListener("click", placeOrder);
        mobileCartToggle.addEventListener("click", openCart);
        cartBackdrop.addEventListener("click", closeCart);
        byId("close-cart-button").addEventListener("click", () => {
            closeCart();
            mobileCartToggle.focus();
        });
        document.addEventListener("keydown", event => {
            if (event.key === "Escape" && cartOpen) {
                closeCart();
                mobileCartToggle.focus();
            }
        });
        window.matchMedia("(max-width: 970px)").addEventListener("change", closeCart);
        byId("refresh-orders").addEventListener("click", loadOrders);
        byId("contact-button").addEventListener("click", contact);
        byId("contact-close").addEventListener("click", () => byId("customer-contact-dialog").close());
        byId("customer-logout").addEventListener("click", async () => {
            try {
                await api("/api/auth/logout", {method:"POST"});
                window.location.replace("/");
            } catch (error) { HawaUI.alert(error.message); }
        });
        try {
            const [profile, products] = await Promise.all([
                api("/api/customer/profile"), api("/api/customer/products")
            ]);
            displayProfile(profile);
            state.products = products;
            renderInventoryUpdates();
            renderBrandFilters();
            renderProducts();
            renderCart();
            await navigation.restore();
        } catch (error) {
            byId("customer-products").replaceChildren(node("p", "empty-state", error.message));
        }
    }
    navigation = HawaNavigation.create({
        scope: "customer",
        initial: customerRouteFromURL(),
        url: customerRouteURL,
        render: renderStoreRoute,
        confirmExit: () => HawaUI.confirm(
            state.cart.length
                ? "Leave HAWA TRADERS? Your unsubmitted order will be lost."
                : "Leave HAWA TRADERS?",
            { title: "Leave website?", confirmText: "Leave", cancelText: "Stay" }
        ),
        onError: error => HawaUI.toast(error.message, "warning")
    });
    boot();
})();
