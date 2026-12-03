"use strict";
// Server-side owner/staff identity and management. Nothing here is exposed to customers.
module.exports = function createStaffAuth({ pool, bcrypt }) {
    const usernamePattern = /^[A-Za-z][A-Za-z0-9._-]{2,39}$/;
    const validName = value => typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 100;
    const cleanName = value => String(value || "").trim();

    async function findAdmin(username) {
        const r = await pool.query(
            `SELECT id, username, display_name, password_hash, role, is_active, auth_version
               FROM admin_users WHERE LOWER(username)=LOWER($1)`, [username]
        );
        return r.rows[0] || null;
    }

    // The original ADMIN_USERNAME + ADMIN_PASSWORD_HASH are used ONLY if the
    // admin_users table has no accounts yet. They are never an extra backdoor.
    async function bootstrapOwner(username, password) {
        if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD_HASH ||
            username !== process.env.ADMIN_USERNAME || !usernamePattern.test(username)) return null;
        const valid = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH);
        if (!valid) return null;
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query("SELECT pg_advisory_xact_lock(8927151)");
            const any = await client.query("SELECT 1 FROM admin_users LIMIT 1");
            if (any.rowCount) { await client.query("COMMIT"); return null; }
            const added = await client.query(
                `INSERT INTO admin_users (username,display_name,password_hash,role)
                 VALUES ($1,$2,$3,'owner') RETURNING id,username,display_name,password_hash,role,is_active,auth_version`,
                [username, "Business Owner", process.env.ADMIN_PASSWORD_HASH]
            );
            await client.query("COMMIT");
            return added.rows[0];
        } catch (e) {
            await client.query("ROLLBACK").catch(() => {});
            throw e;
        } finally { client.release(); }
    }

    async function authenticate(username, password) {
        let admin = await findAdmin(username);
        if (!admin) admin = await bootstrapOwner(username, password);
        if (!admin || !admin.is_active) return null;
        if (!(await bcrypt.compare(password, admin.password_hash))) return null;
        return admin;
    }

    async function confirmSession(req, res, next) {
        if (!req.session || req.session.role !== "admin" || req.session.isAdmin !== true ||
            !Number.isSafeInteger(req.session.adminId)) {
            return res.status(401).json({ error: "Please log in as an administrator." });
        }
        try {
            const result = await pool.query(
                `SELECT id,username,display_name,role,is_active,auth_version FROM admin_users WHERE id=$1`,
                [req.session.adminId]
            );
            const admin = result.rows[0];
            if (!admin || !admin.is_active || Number(admin.auth_version) !== req.session.adminVersion) {
                return res.status(401).json({ error: "Your admin session is no longer valid. Please log in again." });
            }
            req.adminUser = admin;
            next();
        } catch (e) {
            console.error("Admin session verification failed:", e);
            res.status(503).json({ error: "Unable to verify your account at the moment." });
        }
    }
    function requireOwner(req, res, next) {
        if (req.adminUser?.role === "owner") return next();
        return res.status(403).json({ error: "Only the business owner can manage staff accounts." });
    }

    // No request bodies, phone numbers, addresses, passwords or secret values
    // are ever copied into activity records.
    function actionFor(method, path) {
        if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
        let match;
        if (path === "/api/inventory/bulk") return ["inventory.bulk_update", "inventory", null];
        if (path === "/api/stock") return ["stock.add", "stock", null];
        if (path === "/api/products") return ["product.create", "product", null];
        if ((match = path.match(/^\/api\/products\/([^/]+)\/inventory$/)) && method === "PATCH") return ["inventory.correct", "product", decodeURIComponent(match[1])];
        if ((match = path.match(/^\/api\/products\/([^/]+)\/details$/)) && method === "PUT") return ["product.edit", "product", decodeURIComponent(match[1])];
        if ((match = path.match(/^\/api\/products\/([^/]+)\/variants$/)) && method === "POST") return ["product.variant_add", "product", decodeURIComponent(match[1])];
        if ((match = path.match(/^\/api\/products\/([^/]+)$/)) && method === "DELETE") return ["product.delete", "product", decodeURIComponent(match[1])];
        if (path === "/api/orders" && method === "POST") return ["order.create", "order", null];
        if ((match = path.match(/^\/api\/orders\/(\d+)\/complete$/))) return ["order.complete", "order", match[1]];
        if ((match = path.match(/^\/api\/orders\/(\d+)$/))) return [method === "PUT" ? "order.edit" : "order.delete", "order", match[1]];
        if (path === "/api/admin/staff" && method === "POST") return ["staff.create", "staff", null];
        if ((match = path.match(/^\/api\/admin\/staff\/(\d+)\/status$/))) return ["staff.status_update", "staff", match[1]];
        if ((match = path.match(/^\/api\/admin\/staff\/(\d+)\/password$/))) return ["staff.password_reset", "staff", match[1]];
        if (path === "/api/admin/me/password") return ["admin.password_change", "admin", null];
        return null;
    }
    function auditMiddleware(req, res, next) {
        const path = req.path.startsWith("/api/") ? req.path : req.originalUrl.split("?")[0];
        const found = actionFor(req.method, path);
        if (!found || !req.adminUser) return next();
        let safeArticle = null;
        if (["/api/stock", "/api/products", "/api/inventory/bulk"].includes(path)) {
            try {
                const body = path === "/api/inventory/bulk" ? JSON.parse(req.body?.data || "{}") : req.body;
                const candidate = String(body?.art_number || "").trim();
                if (/^[A-Za-z0-9_.-]{1,80}$/.test(candidate)) safeArticle = candidate;
            } catch (_) { /* Ignore invalid metadata; the actual route validates the input. */ }
        }
        // Capture generated IDs in successful JSON responses; no response body is persisted.
        const json = res.json.bind(res);
        let responseId = null;
        res.json = function (payload) {
            const rawId = payload?.order_id ?? payload?.id ?? payload?.art_number;
            if (rawId !== undefined && rawId !== null) responseId = String(rawId).slice(0, 160);
            return json(payload);
        };
        res.once("finish", () => {
            if (res.statusCode < 200 || res.statusCode >= 400) return;
            const [action, type, target] = found;
            pool.query(
                `INSERT INTO admin_activity_logs (actor_admin_id,actor_username,actor_role,action,target_type,target_identifier)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [req.adminUser.id, req.adminUser.username, req.adminUser.role, action, type, target || responseId || safeArticle]
            ).catch(e => console.error("Activity log write failed:", e));
        });
        next();
    }

    function registerRoutes(app) {
        app.get("/api/admin/staff", requireOwner, async (req, res) => {
            try {
                const r = await pool.query(
                    `SELECT id,username,display_name,role,is_active,created_at FROM admin_users ORDER BY (role='owner') DESC,id`);
                res.set("Cache-Control", "no-store");
                res.json(r.rows);
            } catch (e) { console.error(e); res.status(500).json({ error: "Unable to load staff." }); }
        });
        app.post("/api/admin/staff", requireOwner, async (req, res) => {
            const username = cleanName(req.body?.username);
            const displayName = cleanName(req.body?.display_name);
            const password = req.body?.password;
            if (!usernamePattern.test(username) || !validName(displayName) ||
                typeof password !== "string" || password.length < 10 || Buffer.byteLength(password,"utf8") > 72) {
                return res.status(400).json({ error: "Enter a valid username, name and password (at least 10 characters and at most 72 UTF-8 bytes)." });
            }
            try {
                const hash = await bcrypt.hash(password, 12);
                const r = await pool.query(
                    `INSERT INTO admin_users(username,display_name,password_hash,role) VALUES ($1,$2,$3,'staff')
                     RETURNING id,username,display_name,role,is_active`, [username,displayName,hash]);
                res.status(201).json(r.rows[0]);
            } catch (e) {
                if (e.code === "23505") return res.status(409).json({ error: "That admin username is already in use." });
                console.error(e); res.status(500).json({ error: "Unable to create staff account." });
            }
        });
        app.patch("/api/admin/staff/:id/status", requireOwner, async (req, res) => {
            if (typeof req.body?.active !== "boolean") return res.status(400).json({ error: "Choose an account status." });
            const id = Number(req.params.id);
            if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid staff ID." });
            try {
                const r = await pool.query(
                    `UPDATE admin_users SET is_active=$1,auth_version=auth_version+1,updated_at=NOW()
                     WHERE id=$2 AND role='staff' RETURNING id,username,display_name,role,is_active`,
                    [req.body.active,id]
                );
                if (!r.rowCount) return res.status(404).json({ error: "Staff account not found." });
                res.json(r.rows[0]);
            } catch (e) { console.error(e); res.status(500).json({ error: "Unable to change staff status." }); }
        });
        app.post("/api/admin/staff/:id/password", requireOwner, async (req, res) => {
            const id = Number(req.params.id), password = req.body?.password;
            if (!Number.isSafeInteger(id) || id <= 0 || typeof password !== "string" || password.length < 10 || Buffer.byteLength(password,"utf8") > 72) {
                return res.status(400).json({ error: "Enter a new password of at least 10 characters and at most 72 UTF-8 bytes." });
            }
            try {
                const hash = await bcrypt.hash(password,12);
                const r = await pool.query(
                    `UPDATE admin_users SET password_hash=$1,auth_version=auth_version+1,updated_at=NOW()
                     WHERE id=$2 AND role='staff' RETURNING id`, [hash,id]);
                if (!r.rowCount) return res.status(404).json({ error: "Staff account not found." });
                res.json({ message: "Staff password reset. Their previous sessions have been revoked." });
            } catch (e) { console.error(e); res.status(500).json({ error: "Unable to reset password." }); }
        });
        app.post("/api/admin/me/password", async (req, res) => {
            const oldPass=req.body?.current_password, newPass=req.body?.new_password;
            const confirmation=req.body?.confirm_password;
            if (typeof oldPass!=="string" || typeof newPass!=="string" || newPass.length<10 || Buffer.byteLength(newPass,"utf8")>72)
                return res.status(400).json({ error: "Enter your current password and a new one of at least 10 characters and at most 72 UTF-8 bytes." });
            if (typeof confirmation !== "string" || confirmation !== newPass)
                return res.status(400).json({ error: "New passwords do not match. Please retype your new password." });
            try {
                const r = await pool.query("SELECT password_hash FROM admin_users WHERE id=$1",[req.adminUser.id]);
                if (!r.rowCount || !(await bcrypt.compare(oldPass,r.rows[0].password_hash)))
                    return res.status(403).json({ error: "Current password is incorrect." });
                const hash=await bcrypt.hash(newPass,12);
                const updated=await pool.query(
                    "UPDATE admin_users SET password_hash=$1,auth_version=auth_version+1,updated_at=NOW() WHERE id=$2 RETURNING auth_version",
                    [hash,req.adminUser.id]);
                req.session.adminVersion=Number(updated.rows[0].auth_version);
                req.session.save(err => {
                    if (err) return res.status(500).json({ error: "Password changed, but the session could not be saved. Please log in again." });
                    res.json({ message: "Password changed. Other sessions must log in again." });
                });
            } catch (e) { console.error(e); res.status(500).json({ error: "Unable to change password." }); }
        });
        app.get("/api/admin/activity", requireOwner, async (req,res) => {
            const limit=Math.min(200,Math.max(1,Number.parseInt(req.query.limit,10)||80));
            try {
                const r=await pool.query(
                    `SELECT id,actor_username,actor_role,action,target_type,target_identifier,created_at
                     FROM admin_activity_logs ORDER BY id DESC LIMIT $1`,[limit]);
                res.set("Cache-Control","no-store");
                res.json(r.rows);
            } catch (e) { console.error(e); res.status(500).json({ error: "Unable to load activity history." }); }
        });
    }
    return {authenticate, confirmSession, requireOwner, auditMiddleware,registerRoutes};
};
