(function (root) {
    "use strict";

    function normalizeSizes(sizes) {
        return [...new Set(sizes.map(Number).filter(size =>
            Number.isSafeInteger(size) && size > 0
        ))].sort((a, b) => a - b);
    }

    function adminSizes(variant, reserved = {}) {
        const available = (variant?.stock || [])
            .filter(entry => Number(entry.quantity) + Number(reserved[entry.size] || 0) > 0)
            .map(entry => entry.size);
        return normalizeSizes([...available, ...Object.keys(reserved).filter(size => reserved[size] > 0)]);
    }

    function create(container, sizes, options = {}) {
        container.replaceChildren();
        const available = normalizeSizes(sizes);
        if (!available.length) {
            const empty = document.createElement("p");
            empty.className = "size-grid-empty";
            empty.textContent = options.emptyText || "No sizes currently available.";
            container.appendChild(empty);
            return;
        }

        const scroll = document.createElement("div");
        scroll.className = "size-grid-scroll";
        scroll.tabIndex = 0;
        scroll.setAttribute("role", "region");
        scroll.setAttribute("aria-label", "Sizes and quantities; scroll horizontally if needed");

        const table = document.createElement("table");
        table.className = "size-quantity-grid";
        table.setAttribute("aria-label", options.label || "Order sizes and quantities");
        const header = table.createTHead().insertRow();
        const body = table.createTBody().insertRow();

        for (const size of available) {
            const heading = document.createElement("th");
            heading.scope = "col";
            heading.textContent = String(size);
            header.appendChild(heading);

            const input = document.createElement("input");
            input.type = "number";
            input.inputMode = "numeric";
            input.min = "0";
            input.step = "1";
            input.dataset.size = String(size);
            input.setAttribute("aria-label", `Quantity for size ${size}`);
            input.value = options.values?.[size] ?? "";
            if (options.maxForSize) {
                input.max = String(options.maxForSize(size));
            }
            input.addEventListener("input", () => options.onChange?.(size, input.value));
            body.insertCell().appendChild(input);
        }

        scroll.appendChild(table);
        container.appendChild(scroll);
    }

    function readValues(values, maxForSize = () => 2147483647) {
        const items = [];
        for (const [size, raw] of Object.entries(values)) {
            if (raw === "" || raw == null) continue;
            const sizeNumber = Number(size);
            const quantity = Number(raw);
            const max = Math.min(2147483647, maxForSize(sizeNumber));
            if (!Number.isSafeInteger(sizeNumber) || sizeNumber <= 0) {
                throw new Error("Invalid order size.");
            }
            if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > max) {
                throw new Error(`Enter a valid quantity for size ${size} (0–${max}).`);
            }
            if (quantity > 0) items.push({ size: sizeNumber, quantity });
        }
        return items.sort((a, b) => a.size - b.size);
    }

    function read(container, maxForSize) {
        const values = Object.fromEntries(
            [...container.querySelectorAll("input[data-size]")].map(input => {
                if (input.validity.badInput) throw new Error("Enter whole-number quantities.");
                return [input.dataset.size, input.value];
            })
        );
        return readValues(values, maxForSize);
    }

    function mergeCustomerCart(cart, additions) {
        // Copy first so that a rejected multi-size submission cannot partially
        // change the cart. Keep article generations separate after article reuse.
        const next = cart.map(item => ({ ...item }));
        for (const item of additions) {
            if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000) {
                throw new Error("Please limit each article, colour and size to 1,000 pairs.");
            }
            const existing = next.find(entry =>
                String(entry.art_number).trim().toLowerCase() === String(item.art_number).trim().toLowerCase() &&
                String(entry.colour).trim().toLowerCase() === String(item.colour).trim().toLowerCase() &&
                Number(entry.size) === Number(item.size) &&
                String(entry.generation_id) === String(item.generation_id)
            );
            if (existing) {
                if (existing.quantity + item.quantity > 1000) {
                    throw new Error("Please limit each article, colour and size to 1,000 pairs.");
                }
                existing.quantity += item.quantity;
            } else {
                next.push({ ...item });
            }
        }
        if (next.length > 30) {
            throw new Error("Maximum 30 article/colour/size combinations in one order.");
        }
        return next;
    }

    const api = { normalizeSizes, adminSizes, create, read, readValues, mergeCustomerCart };
    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        root.OrderSizeGrid = api;
    }
})(typeof window !== "undefined" ? window : globalThis);
