(function (root) {
    "use strict";

    // Use saved order-line prices (not current catalogue prices). An article
    // may be reused, or even have different saved prices in one edited order.
    function groupInvoiceItems(items) {
        if (!Array.isArray(items) || !items.length) {
            throw new Error("This order has no items. Invoice cannot be prepared.");
        }

        const grouped = new Map();
        let totalPaise = 0;

        for (const item of items) {
            const quantity = Number(item.quantity);
            const size = Number(item.size);
            const price = Number(item.unit_price);
            const hasMrp = item.mrp != null && item.mrp !== "";
            const mrp = hasMrp ? Number(item.mrp) : null;

            if (item.unit_price == null || item.unit_price === "" ||
                !Number.isFinite(price) || price <= 0 ||
                !Number.isSafeInteger(size) || size <= 0 ||
                !Number.isSafeInteger(quantity) || quantity <= 0 ||
                (hasMrp && (!Number.isFinite(mrp) || mrp < 0))) {
                throw new Error(`Missing or invalid prices, sizes or quantities for art ${item.art_number}.`);
            }

            const unitPaise = Math.round(price * 100);
            const mrpPaise = hasMrp ? Math.round(mrp * 100) : null;
            const amountPaise = unitPaise * quantity;
            totalPaise += amountPaise;

            if (!Number.isSafeInteger(amountPaise) || !Number.isSafeInteger(totalPaise) ||
                unitPaise <= 0 || (hasMrp && !Number.isSafeInteger(mrpPaise))) {
                throw new Error("Invoice amount exceeds the supported range.");
            }

            const key = JSON.stringify([
                item.art_number,
                String(item.colour).trim().toLowerCase(),
                item.product_generation_id == null ? null : String(item.product_generation_id),
                unitPaise,
                mrpPaise
            ]);

            if (!grouped.has(key)) {
                grouped.set(key, {
                    art_number: item.art_number,
                    colour: item.colour,
                    unitPaise,
                    mrpPaise,
                    quantities: new Map(),
                    amountPaise: 0
                });
            }

            const group = grouped.get(key);
            group.quantities.set(size, (group.quantities.get(size) || 0) + quantity);
            group.amountPaise += amountPaise;
        }

        const rows = [...grouped.values()].map(group => {
            const { quantities, ...row } = group;
            return {
                ...row,
                sizes: [...quantities].sort((a, b) => a[0] - b[0])
                    .map(([size, quantity]) => ({ size, quantity }))
            };
        });

        return { rows, totalPaise };
    }

    const api = { groupInvoiceItems };
    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        root.InvoiceGroups = api;
    }
})(typeof window !== "undefined" ? window : globalThis);
