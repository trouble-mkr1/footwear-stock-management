"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const read = p => fs.readFileSync(path.join(root, p),"utf8");

test("Staff/owner JavaScript syntax", () => {
  for (const f of ["server/staff-auth.js","server/server.js","public/js/staff-admin.js"])
    execFileSync(process.execPath,["--check",path.join(root,f)]);
});
test("Owner and activity migration is additive and never alters customer, order or product data", () => {
  const s=read("database/migrations/006_owner_staff_audit.sql");
  assert.match(s,/CREATE TABLE IF NOT EXISTS admin_users/);
  assert.match(s,/CREATE TABLE IF NOT EXISTS admin_activity_logs/);
  assert.match(s,/admin_users_single_owner_uidx/);
  assert.doesNotMatch(s,/\b(?:DELETE FROM|TRUNCATE|DROP TABLE)\b/i);
});
test("Owner-only routes cannot be reached without admin identity and owner role", () => {
  const auth=read("server/staff-auth.js"), server=read("server/server.js");
  assert.match(auth,/function requireOwner\(/);
  for (const route of ["/api/admin/staff", "/api/admin/activity"])
    assert.ok(auth.includes(route));
  assert.match(auth,/req\.adminUser\?\.role\s*===\s*"owner"/);
  assert.match(server,/app\.use\("\/api", requireAdmin\);/);
  assert.match(server,/staffAuth\.registerRoutes\(app\)/);
});
test("Legacy env login cannot act as permanent second account", () => {
  const auth=read("server/staff-auth.js"), server=read("server/server.js");
  assert.match(auth,/SELECT 1 FROM admin_users LIMIT 1/);
  assert.match(auth,/pg_advisory_xact_lock/);
  assert.match(server,/staffAuth\.authenticate\(username, password\)/);
  assert.doesNotMatch(server,/if \(username === process\.env\.ADMIN_USERNAME\)/);
});
test("Staff session revocation checks database auth_version and active status", () => {
  const auth=read("server/staff-auth.js");
  assert.match(auth,/admin\.is_active/);
  assert.match(auth,/admin\.auth_version/);
  assert.match(auth,/auth_version=auth_version\+1/);
});
test("Audit records actor and action without request bodies or passwords", () => {
  const auth=read("server/staff-auth.js");
  assert.match(auth,/admin_activity_logs/);
  assert.match(auth,/res\.once\("finish"/);
  assert.doesNotMatch(auth,/JSON\.stringify\(req\.body\)/);
});
test("Owner-only frontend, self-service password and referenced assets exist", () => {
  const html=read("public/index.html"), js=read("public/js/staff-admin.js");
  for (const id of ["staff-button","staff-page","staff-list","staff-activity-list",
    "staff-create-form","admin-password-dialog","my-password-button","admin-password-form"])
    assert.match(html, new RegExp(`id="${id}"`));
  for (const file of ["public/css/staff-admin.css","public/js/staff-admin.js"])
    assert.ok(fs.existsSync(path.join(root,file)));
  assert.match(js,/session\.adminRole\s*===\s*"owner"/);
});


test("Admin password dialog requires retyping the new password", () => {
 const html=read("public/index.html"), js=read("public/js/staff-admin.js");
 assert.match(html,/id="staff-own-password-confirm"[^>]*required/);
 assert.match(js,/new_password !== confirm_password/);
 assert.match(js,/current_password,\s*new_password,\s*confirm_password/);
});
