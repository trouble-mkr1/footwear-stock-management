"use strict";
(async () => {
    try {
        const res = await fetch("/api/auth/session", {cache:"no-store"});
        if (!res.ok) return;
        const session = await res.json();
        if (session.authenticated && session.role === "admin" && session.adminRole === "owner")
            document.getElementById("billing-staff-button")?.classList.remove("hidden");
    } catch (_) { /* keep owner-only link hidden */ }
})();
