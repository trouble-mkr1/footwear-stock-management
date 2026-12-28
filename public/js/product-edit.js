(() => {
"use strict";
const byId = id => document.getElementById(id);
const page = byId("edit-product-page");
const form = byId("edit-product-form");
const openButton = byId("edit-product-button");
const input = byId("edit-product-tag-input");
const tagBox = byId("edit-product-tags");
const saveButton = byId("edit-product-save");
let editedArt = null;
let editedGeneration = null;
let tags = [];

function showTags() {
    tagBox.replaceChildren();
    tags.forEach(tag => {
        const chip = document.createElement("span");
        chip.className = "matrix-tag";
        chip.append(document.createTextNode(tag));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.setAttribute("aria-label", `Remove tag ${tag}`);
        remove.textContent = "×";
        remove.addEventListener("click", () => {
            tags = tags.filter(t => t !== tag);
            showTags();
        });
        chip.appendChild(remove);
        tagBox.appendChild(chip);
    });
}
function addTags() {
    const candidates = input.value.split(",").map(t => t.trim()).filter(Boolean);
    for (const tag of candidates) {
        if (tag.length > 40) {
            HawaUI.toast("Tags must be 40 characters or shorter.", "warning"); return false;
        }
        if (!tags.some(existing => existing.toLowerCase() === tag.toLowerCase())) {
            if (tags.length >= 20) { HawaUI.toast("Maximum 20 tags per product.","warning"); return false; }
            tags.push(tag);
        }
    }
    input.value = "";
    showTags();
    return true;
}
function returnToProduct(product) {
    hideAllMainSections();
    pageHead.classList.remove("hidden");
    productsContainer.classList.remove("hidden");
    byId("admin-brand-filters").classList.remove("hidden");
    if (product) showProductDetails(product);
    else productDetails.classList.add("hidden");
    updateActiveNav(productButton);
}
const inventoryRows = byId("edit-inventory-rows");
let inventoryBusy = false;
function makeButton(text, action) {
    const b = document.createElement("button"); b.type="button"; b.className="secondary-action";
    b.textContent=text; b.addEventListener("click",action); return b;
}
async function correctStock(product, payload, message) {
    if (inventoryBusy || saveButton.disabled) return;
    inventoryBusy = true;
    saveButton.disabled = true;
    try {
        if (!await HawaUI.confirm(message, {title:"Confirm stock change", confirmText:"Confirm", destructive:payload.action !== "set_quantity"})) return;
        const response = await fetch(`/api/products/${encodeURIComponent(product.art_number)}/inventory`, {
            method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload)
        });
        const result = await response.json().catch(()=>({}));
        if (!response.ok) throw new Error(result.error || "Unable to update stock.");
        if (!await refreshProducts()) throw new Error("Stock saved, but refresh failed. Reopen Products.");
        if (editedArt === product.art_number && !page.classList.contains("hidden")) {
            const fresh = allProducts.find(p=>p.art_number===editedArt && p.generation_id===editedGeneration);
            renderInventory(fresh);
        }
        loadDashboard(); HawaUI.toast(result.message);
    } catch(error) { await HawaUI.alert(error.message); }
    finally { inventoryBusy=false; saveButton.disabled=false; }
}
function renderInventory(product) {
    inventoryRows.replaceChildren();
    for (const variant of product?.variants || []) {
        const group = document.createElement("div"); group.className="edit-stock-colour";
        const title=document.createElement("h4"); title.textContent=variant.colour; group.append(title);
        group.append(makeButton("Delete Colour",()=>correctStock(product,{action:"delete_colour",variant_id:variant.id,
            expected_stock:variant.stock.map(s=>({size:Number(s.size),quantity:Number(s.quantity)}))},
            `Delete ${variant.colour} and all its sizes and available stock?`)));
        for (const stock of variant.stock) {
            const row=document.createElement("div"); row.className="edit-stock-row";
            const label=document.createElement("label"); label.textContent=`Size ${stock.size} — available quantity`;
            const qty=document.createElement("input"); qty.type="number"; qty.min="0"; qty.max="1000000"; qty.step="1"; qty.value=stock.quantity; label.append(qty);
            const base={variant_id:variant.id,size:Number(stock.size),expected_quantity:Number(stock.quantity)};
            row.append(label,makeButton("Save Qty",()=>{
                const value=Number(qty.value);
                if (!qty.value.trim() || !Number.isSafeInteger(value) || value<0 || value>1000000) return HawaUI.toast("Enter a whole quantity from 0 to 1,000,000.","warning");
                if (value===base.expected_quantity) return HawaUI.toast("Quantity is unchanged.","warning");
                correctStock(product,{...base,action:"set_quantity",quantity:value},`Set ${variant.colour}, size ${stock.size}, available stock to ${value}?`);
            }),makeButton("Delete Size",()=>correctStock(product,{...base,action:"delete_size"},`Delete ${variant.colour}, size ${stock.size} and its remaining stock?`)));
            group.append(row);
        }
        inventoryRows.append(group);
    }
}
openButton.addEventListener("click", () => {
    const art = openButton.dataset.artNumber;
    const product = allProducts.find(p => p.art_number === art);
    if (!product) { HawaUI.alert("Please refresh Products and try again."); return; }
    editedArt = art;
    page.dataset.artNumber = art;
    editedGeneration = product.generation_id;
    byId("edit-product-art").value = art;
    byId("edit-product-brand").value = product.brand || "";
    byId("edit-product-price").value = product.price ?? "";
    byId("edit-product-mrp").value = product.mrp ?? "";
    input.value = "";
    tags = [...(product.tags || [])];
    showTags();
    renderInventory(product);
    hideAllMainSections();
    page.classList.remove("hidden");
    updateActiveNav(productButton);
});
function cancel() {
    window.AdminHistory.backTo({ page: "product", art: editedArt });
}
byId("edit-product-back").addEventListener("click", cancel);
byId("edit-product-cancel").addEventListener("click", cancel);
byId("edit-product-add-tag").addEventListener("click", addTags);
input.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); addTags(); }
});
byId("delete-product-button").addEventListener("click", async () => {
    const button = byId("delete-product-button");
    const art = button.dataset.artNumber;
    if (!art || button.disabled) return;
    const product = allProducts.find(p => p.art_number === art);
    if (!product) return HawaUI.alert("This product is no longer available. Refresh Products.");
    const confirmed = await HawaUI.confirm(
        `Delete Art ${art} and ALL its colours, sizes, stock and product images? This cannot be undone. Existing completed invoices will remain.`,
        { title: "Delete Product", confirmText: "Delete Product", destructive: true }
    );
    if (!confirmed) return;
    button.disabled = true;
    try {
        const response = await fetch(`/api/products/${encodeURIComponent(art)}`, {method: "DELETE", headers:{"Content-Type":"application/json"}, body:JSON.stringify({expected_generation:product.generation_id})});
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Unable to delete product.");
        if (!await refreshProducts()) throw new Error("Deleted, but Products did not refresh. Reload the page.");
        returnToProduct(null);
        loadDashboard();
        HawaUI.toast(`Art ${art} deleted. Completed invoices are preserved.`);
    } catch (error) { await HawaUI.alert(error.message, {title:"Delete Product"}); }
    finally { button.disabled = false; }
});
form.addEventListener("submit", async event => {
    event.preventDefault();
    if (saveButton.disabled) return;
    if (!addTags()) return;
    const brand = byId("edit-product-brand").value.trim();
    const price = Number(byId("edit-product-price").value);
    const mrp = Number(byId("edit-product-mrp").value);
    if (!brand || brand.length > 100 || !Number.isFinite(price) || price <= 0 ||
        !Number.isFinite(mrp) || mrp <= 0 || Math.abs(Math.round(price * 100) - price * 100) > 1e-6 ||
        Math.abs(Math.round(mrp * 100) - mrp * 100) > 1e-6) {
        HawaUI.toast("Enter a brand and valid unit price/MRP (up to 2 decimal places).","warning");
        return;
    }
    saveButton.disabled = true;
    saveButton.textContent = "Saving...";
    try {
        const response = await fetch(`/api/products/${encodeURIComponent(editedArt)}/details`, {
            method: "PUT", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ brand, price, mrp, tags, expected_generation:editedGeneration })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Unable to save changes.");
        if (!await refreshProducts()) throw new Error("Changes saved, but Products could not refresh. Open Products again.");
        returnToProduct(allProducts.find(p => p.art_number === editedArt));
        loadDashboard();
        HawaUI.toast("Product details updated.");
    } catch (error) {
        HawaUI.alert(error.message, { title: "Product update" });
    } finally {
        saveButton.disabled = false;
        saveButton.textContent = "Save Changes";
    }
});
})();
