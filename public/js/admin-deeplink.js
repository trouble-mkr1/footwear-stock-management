"use strict";

// Loaded after all admin page handlers. A history entry refers to the
// logical screen, not a stale HTML snapshot or a new database transaction.
(() => {
    const byId = id => document.getElementById(id);
    const visible = id => !byId(id).classList.contains("hidden");
    const mainButtons = {
        dashboard: "dashboard-button",
        products: "product-button",
        orders: "orders-button",
        analytics: "analytics-button",
        customers: "customers-button",
        staff: "staff-button"
    };

    function visibleRoute() {
        if (visible("order-details-page")) {
            return { page: "order", id: byId("order-details-page").dataset.orderId };
        }
        if (visible("add-order-form")) {
            return { page: "order-form", id: byId("add-order-form").dataset.orderId || "" };
        }
        if (visible("edit-product-page")) {
            return { page: "edit-product", art: byId("edit-product-page").dataset.artNumber };
        }
        if (visible("inventory-matrix-page")) {
            return { page: "inventory", mode: byId("inventory-matrix-page").dataset.mode };
        }
        if (visible("product-details")) {
            return { page: "product", art: byId("product-details").dataset.artNumber };
        }
        if (visible("orders-page")) return { page: "orders" };
        if (visible("analytics-page")) return { page: "analytics" };
        if (visible("customers-page")) return { page: "customers" };
        if (visible("staff-page")) return { page: "staff" };
        if (visible("page-head")) return { page: "products" };
        return { page: "dashboard" };
    }

    function initialRoute() {
        const params = new URLSearchParams(location.hash.slice(1));
        const page = params.get("view") || new URLSearchParams(location.search).get("page") || "dashboard";
        if (page === "product" || page === "edit-product") {
            return { page, art: params.get("art") || "" };
        }
        if (page === "order" || page === "order-form") {
            return { page, id: params.get("id") || "" };
        }
        if (page === "inventory") return { page, mode: params.get("mode") || "stock" };
        return { page: Object.hasOwn(mainButtons, page) ? page : "dashboard" };
    }

    function routeURL(route) {
        const params = new URLSearchParams({ view: route.page });
        if (route.art) params.set("art", route.art);
        if (route.id) params.set("id", route.id);
        if (route.mode) params.set("mode", route.mode);
        return location.pathname + "#" + params.toString();
    }

    async function render(route) {
        // A navigation through a physical Back button cancels any old dialogs.
        document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());

        if (route.page === "staff") {
            const response = await fetch("/api/auth/session", { cache: "no-store" });
            const session = await response.json();
            if (!session.authenticated || session.adminRole !== "owner") {
                byId("dashboard-button").click();
                return { page: "dashboard" };
            }
        }

        if (Object.hasOwn(mainButtons, route.page)) {
            byId(mainButtons[route.page]).click();
            return;
        }

        if (route.page === "product" || route.page === "edit-product") {
            await refreshProducts();
            const product = allProducts.find(item => item.art_number === route.art);
            if (!product) {
                returnToProductsPage();
                return { page: "products" };
            }
            returnToProductsPage();
            showProductDetails(product);
            if (route.page === "edit-product") byId("edit-product-button").click();
            return;
        }

        if (route.page === "inventory") {
            const area = byId("inventory-matrix-page");
            const mode = route.mode === "product" ? "product" : "stock";
            if (area.dataset.draftReady === "true" && area.dataset.mode === mode) {
                hideAllMainSections();
                area.classList.remove("hidden");
                updateActiveNav(productButton);
            } else {
                if (mode === "stock") await refreshProducts();
                byId(mode === "product" ? "add-new-product-button" : "add-stock-button").click();
            }
            return;
        }

        if (route.page === "order") {
            if (!await AdminOrderViews.loadOrderDetails(route.id)) {
                byId("orders-button").click();
                return { page: "orders" };
            }
            return;
        }

        if (route.page === "order-form") {
            const form = byId("add-order-form");
            if (form.dataset.draftReady === "true" && (form.dataset.orderId || "") === route.id) {
                hideAllMainSections();
                form.classList.remove("hidden");
                updateActiveNav(byId("orders-button"));
                return;
            }

            const loaded = route.id
                ? await AdminOrderViews.editOrder(route.id)
                : await AdminOrderViews.openNewOrder();
            if (!loaded) {
                byId("orders-button").click();
                return { page: "orders" };
            }
            return;
        }

        byId("dashboard-button").click();
        return { page: "dashboard" };
    }

    // Billing is a real separate document; when returning from it, normal
    // cross-document Back navigation must still work.
    let fromBilling = false;
    try {
        const referrer = new URL(document.referrer);
        fromBilling = referrer.origin === location.origin && referrer.pathname === "/billing.html";
    } catch (_) { /* first visit */ }

    const nav = HawaNavigation.create({
        scope: "admin",
        initial: initialRoute(),
        url: routeURL,
        render,
        protectExit: !fromBilling,
        confirmExit: () => HawaUI.confirm(
            "Leave HAWA TRADERS? Unsaved changes may be lost.",
            { title: "Leave website?", confirmText: "Leave", cancelText: "Stay" }
        ),
        onError: error => HawaUI.toast(error.message, "warning")
    });

    window.AdminHistory = {
        recordVisible: () => nav.record(visibleRoute()),
        backTo: route => nav.backTo(route)
    };

    nav.restore();
})();
