"""Apply HAWA 8.1 to CURRENT local working tree without replacing customized server.js.
Run from project root: py apply_admin_update.py
"""
from pathlib import Path
import json, shutil, datetime
ROOT=Path.cwd()
required=[ROOT/'server/server.js',ROOT/'public/index.html',ROOT/'public/js/script.js',ROOT/'package.json',ROOT/'tests/integration.test.js']
if any(not p.exists() for p in required):
    raise SystemExit('ERROR: Run this script in your HAWA TRADERS project root, not another folder.')
updates={p:p.read_text(encoding='utf-8') for p in required}
def replace(p,old,new,once=True):
    source=updates[p]
    count=source.count(old)
    if count != (1 if once else count) or count==0:
        raise SystemExit(f'ERROR: Anchor mismatch ({count}) in {p}. NO files have been changed. Send the matching code before applying.')
    updates[p]=source.replace(old,new,1 if once else -1)
server=ROOT/'server/server.js'
idx=ROOT/'public/index.html'
script=ROOT/'public/js/script.js'
pkg=ROOT/'package.json'
itest=ROOT/'tests/integration.test.js'
if 'createStaffAuth' in updates[server]:
    raise SystemExit('This owner/staff patch appears to be installed already. No files changed.')
replace(server,'const { getSalesAnalytics } = require("./analytics");','const { getSalesAnalytics } = require("./analytics");\nconst createStaffAuth = require("./staff-auth");')
replace(server,'const bcrypt = require("bcryptjs");','const bcrypt = require("bcryptjs");\nconst staffAuth = createStaffAuth({ pool, bcrypt });')
replace(server,'''if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD_HASH) {
    throw new Error("Admin credentials are missing from .env");
}''','''// Bootstrap credentials are optional after the owner has been created in admin_users.
// If provided, BOTH values must be present; they never remain a secondary login.
if (Boolean(process.env.ADMIN_USERNAME) !== Boolean(process.env.ADMIN_PASSWORD_HASH)) {
    throw new Error("Set both ADMIN_USERNAME and ADMIN_PASSWORD_HASH, or neither.");
}''')
replace(server,'''function requireAdmin(req, res, next) {
    if (req.session?.isAdmin === true && req.session?.role !== "customer") return next();
    return res.status(401).json({ error: "Authentication required. Please log in." });
}''','''// Always re-check account status and auth_version from the database.
// Disabling/resetting staff revokes their old sessions on every device.
const requireAdmin = staffAuth.confirmSession;''')
replace(server,'''            req.session.adminUsername = identity.username;''','''            req.session.adminUsername = identity.username;
            req.session.adminId = Number(identity.id);
            req.session.adminVersion = Number(identity.authVersion);''')
replace(server,'''        username: admin ? req.session.adminUsername || null : null,
        name: customer ? req.session.customerName || null : null''','''        username: admin ? req.session.adminUsername || null : null,
        adminRole: admin ? req.session.adminRole || null : null,
        name: customer ? req.session.customerName || null : null''')
replace(server,'''            req.session.adminVersion = Number(identity.authVersion);''','''            req.session.adminVersion = Number(identity.authVersion);
            req.session.adminRole = identity.adminRole;''')
replace(server,'''        if (username === process.env.ADMIN_USERNAME) {
            const matches = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH);
            if (!matches) return res.status(401).json({ error: "Invalid login credentials." });
            return startLoginSession(req, res, { role: "admin", username });
        }''','''        const admin = await staffAuth.authenticate(username, password);
        if (admin) {
            return startLoginSession(req, res, {
                role: "admin", username: admin.username,
                id: Number(admin.id), authVersion: Number(admin.auth_version),
                adminRole: admin.role
            });
        }''')
replace(server,'app.post("/api/auth/signup", signupLimiter, async (req, res) => {\n    const name = cleanText(req.body?.name, 100);','app.post("/api/auth/signup", signupLimiter, async (req, res) => {\n    if (process.env.CUSTOMER_SIGNUP_ENABLED === "false")\n        return res.status(403).json({ error: "Customer registration will be available soon." });\n    const name = cleanText(req.body?.name, 100);')
replace(server,'app.get("/signup", (req, res) => {\n    res.set("Cache-Control", "no-store");','app.get("/signup", (req, res) => {\n    res.set("Cache-Control", "no-store");\n    if (process.env.CUSTOMER_SIGNUP_ENABLED === "false") return res.redirect("/");')
# Everything under global admin API guard has already been verified by requireAdmin.
replace(server,'app.use("/api", requireAdmin);','''app.use("/api", requireAdmin);
app.use("/api", staffAuth.auditMiddleware);
staffAuth.registerRoutes(app);''')
# Protect dashboard HTML after disable / reset: session-only check is no longer sufficient.
replace(server,'''app.get("/", (req, res) => {
    res.set("Cache-Control", "no-store");
    
    if (req.session?.isAdmin && req.session?.role !== "customer") {
        return res.sendFile(path.join(publicDir, "index.html"));
    }''','''app.get("/", (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.session?.isAdmin && req.session?.role !== "customer") {
        return requireAdmin(req, res, () => res.sendFile(path.join(publicDir, "index.html")));
    }''')
# HTML changes
replace(idx,'    <link rel="stylesheet" href="/css/client-updates.css">','    <link rel="stylesheet" href="/css/client-updates.css">\n    <link rel="stylesheet" href="/css/staff-admin.css">')
replace(idx,'    <button type="button" class="nav-button" id="customers-button">CUSTOMERS</button>','''    <button type="button" class="nav-button" id="customers-button">CUSTOMERS</button>
    <button type="button" class="nav-button hidden" id="staff-button">STAFF & ACTIVITY</button>''')
replace(idx,'''</header>''','''</header>
<dialog id="admin-password-dialog" aria-label="Change admin password">
 <form id="admin-password-form">
  <h3>Change Password</h3>
  <label for="staff-current-password">Current password</label><input id="staff-current-password" type="password" required autocomplete="current-password">
  <label for="staff-own-password">New password (10+ characters)</label><input id="staff-own-password" type="password" minlength="10" maxlength="128" required autocomplete="new-password">
  <div class="staff-actions"><button type="submit">Change password</button><button type="button" id="admin-password-cancel">Cancel</button></div>
 </form>
</dialog>''')
replace(idx,'''    <button
            type = "button"
            id = "logout-button"''','''    <button type="button" id="my-password-button" class="logout-button" style="margin-left:auto">CHANGE PASSWORD</button>
    <button
            type = "button"
            id = "logout-button"''')

# Add staff screen before the existing closing main-content tag; precisely locate end-of-orders details.
replace(idx,'            <!--ORDER-DETAILS PAGE-->','''            <!--OWNER-ONLY STAFF AND ACTIVITY PAGE-->
            <section id="staff-page" class="hidden" aria-label="Staff and activity">
                <h2>Staff & Activity</h2>
                <p class="staff-help">Only the business owner can create, disable or reset staff accounts.</p>
                <p id="staff-feedback" role="status"></p>
                <div class="staff-layout">
                    <div>
                        <div class="staff-panel">
                            <h3>Create Staff Login</h3>
                            <form id="staff-create-form">
                                <label for="staff-new-name">Staff name</label>
                                <input id="staff-new-name" name="display_name" maxlength="100" required autocomplete="off">
                                <label for="staff-new-username">Username</label>
                                <input id="staff-new-username" name="username" maxlength="40" pattern="[A-Za-z][A-Za-z0-9._-]{2,39}" required autocomplete="off">
                                <label for="staff-new-password">Initial password</label>
                                <input id="staff-new-password" type="password" name="password" minlength="10" maxlength="128" required autocomplete="new-password">
                                <p class="staff-help">Use a unique password of at least 10 characters. Share it privately.</p>
                                <button type="submit">Create Staff</button>
                            </form>
                        </div>
                        <div class="staff-panel"><h3>Admin Accounts</h3><button type="button" id="staff-refresh">Refresh</button><div id="staff-list"></div></div>
                    </div>
                    <div class="staff-panel"><h3>Recent Activity</h3><p class="staff-help">Successful admin changes. Older events made before this feature are not recorded.</p><div id="staff-activity-list"></div></div>
                </div>
            </section>

            <!--ORDER-DETAILS PAGE-->''')
replace(idx,'    <script src="/js/admin-deeplink.js"></script>','''    <script src="/js/admin-deeplink.js"></script>
    <script src="/js/staff-admin.js"></script>''')
replace(script,'    document.getElementById("customers-page").classList.add("hidden");','    document.getElementById("customers-page").classList.add("hidden");\n    document.getElementById("staff-page").classList.add("hidden");')
pkg_obj=json.loads(updates[pkg]); test_command=pkg_obj['scripts']['test'];pkg_obj['scripts']['test']=test_command+' tests/staff-admin.smoke.test.js tests/staff-auth.unit.test.js'
updates[pkg]=json.dumps(pkg_obj,indent=2,ensure_ascii=False)+'\n'
replace(itest,'        async function bulk(mode, data, numberOfImages = 0) {', '''        await t.test("Staff cannot manage accounts or read owner activity", async () => {
            assert.equal((await api("GET", "/api/admin/staff")).status, 403);
            assert.equal((await api("GET", "/api/admin/activity")).status, 403);
            assert.equal((await api("POST", "/api/admin/staff", {
                username:"attempted_admin",display_name:"Forbidden",password:"LongPassword123"
            })).status,403);
        });
        async function bulk(mode, data, numberOfImages = 0) {''')
# Existing integration tests must seed a one-off owner admin login, because a
# separate test DB can already have owner/staff rows from earlier runs.
replace(itest,'    let otherCustomerId;','    let otherCustomerId;\n    let fixtureAdminId;')
replace(itest,'''        const hash = await bcrypt.hash(adminPassword, 10);
        child = spawn(''','''        const hash = await bcrypt.hash(adminPassword, 10);
        const adminFixture = await pool.query(
            `INSERT INTO admin_users (username,display_name,password_hash,role)
             VALUES ($1,$2,$3,'staff') RETURNING id`, [adminUser,"Integration Test",hash]);
        fixtureAdminId = adminFixture.rows[0].id;
        child = spawn(''')
replace(itest,'                NODE_ENV: "test", PORT: String(port), IMAGE_UPLOAD_DIR: tempImageDir','                NODE_ENV: "test", PORT: String(port), IMAGE_UPLOAD_DIR: tempImageDir, CUSTOMER_SIGNUP_ENABLED: "true"')
# Previous test suite cleanup can delete fixture even with audit FK ON DELETE SET NULL.
# Find actual cleanup location dynamically and only change scoped anchor.
replace(itest,'    } finally {\n        if (child && child.exitCode === null) child.kill();',
'''    } finally {
        if (child && child.exitCode === null) child.kill();
        if (fixtureAdminId) {
            try { await pool.query("DELETE FROM admin_users WHERE id=$1",[fixtureAdminId]); }
            catch(e) { console.error("Admin fixture cleanup failed:",e.message); }
        }
''')

# Both JS and audit code are required, but this script only edits five existing files.
# Atomic-ish: validate every anchor first and put backups OUTSIDE the Git repo.
backup=Path.home()/'.hawa-admin-backups'/datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
backup.mkdir(parents=True,exist_ok=True)
for p,content in updates.items():
    rel=p.relative_to(ROOT)
    dst=backup/rel;dst.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(p,dst)
    p.write_text(content,encoding='utf-8')
print('Owner/staff updates applied. Original files backed up to:',backup)
print('Next: node --check server/server.js && npm test')
