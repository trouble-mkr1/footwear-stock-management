(() => {
"use strict";
const $ = id => document.getElementById(id);
const button = $("staff-button");
if (!button) return;
let staff = [];
let loggedInAs = "";
async function call(method, url, payload) {
    const res = await fetch(url, {
        method, cache: "no-store",
        headers: payload === undefined ? {} : {"Content-Type":"application/json"},
        body: payload === undefined ? undefined : JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Unable to complete this request.");
    return data;
}


function feedback(message) { $("staff-feedback").textContent = message; }
function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = String(text);
    if (className) node.className = className;
    return node;
}


async function refreshStaff() {
    const [list, activity] = await Promise.all([
        call("GET", "/api/admin/staff"),
        call("GET", "/api/admin/activity?limit=80")
    ]);
    staff = Array.isArray(list) ? list : [];
    const holder = $("staff-list");
    holder.replaceChildren();
    for (const member of staff) {
        const row = el("div", undefined, "staff-row");
        const info = el("div");
        info.append(el("strong", member.display_name), el("div", `${member.username} · ${member.role === "owner" ? "Owner" : "Staff"} · ${member.is_active ? "Active" : "Disabled"}`, "staff-muted"));
        row.append(info);
        if (member.role === "staff") {
            const actions = el("div", undefined, "staff-actions");
            const toggle = el("button", member.is_active ? "Disable" : "Enable", member.is_active ? "staff-danger" : "");
            toggle.type = "button";
            toggle.addEventListener("click", async () => {
                const approved = await HawaUI.confirm(
                    `${member.is_active ? "Disable" : "Enable"} ${member.username}?`,
                    {title: "Change staff access", confirmText: member.is_active ? "Disable" : "Enable", destructive: member.is_active}
                );
                if (!approved) return;
                toggle.disabled = true;
                try {
                    await call("PATCH", `/api/admin/staff/${member.id}/status`, {active: !member.is_active});
                    await refreshStaff(); feedback("Staff access updated.");
                } catch (error) {feedback(error.message);toggle.disabled=false;}
            });
            const reset = el("button", "Reset password");
            reset.type = "button";
            reset.addEventListener("click", () => {
                if (row.querySelector(".staff-reset-form")) return;
                const form = el("form", undefined, "staff-reset-form");
                const field = el("input");
                field.type="password"; field.required=true; field.minLength=10; field.maxLength=128;
                field.placeholder="New temporary password";
                field.autocomplete="new-password";
                field.setAttribute("aria-label", `New password for ${member.username}`);
                const save = el("button", "Save new password"); save.type="submit";
                const cancel = el("button", "Cancel"); cancel.type="button";
                cancel.addEventListener("click", () => form.remove());
                form.append(field,save,cancel);
                form.addEventListener("submit", async e => {
                    e.preventDefault(); save.disabled=true;
                    try {
                        await call("POST", `/api/admin/staff/${member.id}/password`, {password:field.value});
                        field.value=""; form.remove();
                        feedback(`Password reset for ${member.username}. Share the new password privately.`);
                        await refreshStaff();
                    } catch(error) { feedback(error.message); save.disabled=false; }
                });
                row.append(form); field.focus();
            });
            actions.append(toggle, reset); row.append(actions);
        }
        holder.append(row);
    }
    const logs = $("staff-activity-list");
    logs.replaceChildren();
    if (!activity.length) logs.append(el("p", "No admin activity recorded yet.", "staff-muted"));
    for (const event of activity) {
        const line = el("div", undefined, "staff-log");
        const date = new Date(event.created_at).toLocaleString();
        line.append(el("strong", event.actor_username), document.createTextNode(` — ${event.action}${event.target_identifier ? ` (${event.target_identifier})` : ""}`));
        line.append(el("div", date, "staff-muted"));
        logs.append(line);
    }
}
async function loadPage() {
    feedback("");
    try { await refreshStaff(); } catch (error) { feedback(error.message); }
}
button.addEventListener("click", () => {
    hideAllMainSections();
    $("staff-page").classList.remove("hidden");
    updateActiveNav(button);
    loadPage();
});


$("staff-refresh").addEventListener("click", loadPage);
$("my-password-button").addEventListener("click", () => $("admin-password-dialog").showModal());
$("admin-password-cancel").addEventListener("click", () => $("admin-password-dialog").close());
$("admin-password-dialog").addEventListener("close", () => $("admin-password-form").reset());
$("staff-create-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const username = $("staff-new-username").value.trim();
    const name = $("staff-new-name").value.trim();
    const password = $("staff-new-password").value;
    if (password.length < 10) {feedback("Password must be at least 10 characters.");return;}
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
        await call("POST", "/api/admin/staff", {username, display_name:name, password});
        form.reset(); feedback("Staff account created. Share the credentials privately.");
        await refreshStaff();
    } catch (error) { feedback(error.message); }
    finally { submit.disabled = false; }
});


$("admin-password-form").addEventListener("submit", async event => {
    event.preventDefault();

    const form = event.currentTarget;

    const current_password = $("staff-current-password").value;
    const new_password = $("staff-own-password").value;
    const confirm_password = $("staff-own-password-confirm").value;

    if (new_password !== confirm_password) {
        HawaUI.alert("New passwords do not match. Please retype your new password.", {
            title: "Password Update"
        });
        return;
    }

    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;

    try {
        await call("POST", "/api/admin/me/password", {
            current_password,
            new_password,
            confirm_password
        });

        form.reset();
        $("admin-password-dialog").close();

        HawaUI.toast(
            "Your password has been changed successfully. Other devices will need to log in again."
        );

    } catch (error) {
        HawaUI.alert(error.message, {
            title: "Password Update"
        });
    } finally {
        submit.disabled = false;
    }
});


// Only owner sees the link. Backend separately enforces owner-only access.
call("GET", "/api/auth/session").then(session => {
    if (session.authenticated && session.role === "admin" && session.adminRole === "owner") {
        loggedInAs = session.username;
        button.classList.remove("hidden");
        if (new URLSearchParams(window.location.search).get("page") === "staff") button.click();
    }
}).catch(() => {});
})();
