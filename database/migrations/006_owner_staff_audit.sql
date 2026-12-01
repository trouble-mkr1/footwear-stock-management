-- Milestone 8.1: individual administrator accounts, owner-only staff management,
-- and durable audit history. Additive; no customer/product/order rows are changed.
BEGIN;
CREATE TABLE IF NOT EXISTS admin_users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username VARCHAR(40) NOT NULL,
    display_name VARCHAR(100) NOT NULL,
    password_hash TEXT NOT NULL,
    role VARCHAR(12) NOT NULL CHECK (role IN ('owner','staff')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    auth_version INTEGER NOT NULL DEFAULT 1 CHECK (auth_version > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT admin_users_username_format CHECK (username ~ '^[A-Za-z][A-Za-z0-9._-]{2,39}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_users_username_ci_uidx ON admin_users (LOWER(username));
-- A maximum of one owner: simplifies initial provisioning and owner-only controls.
CREATE UNIQUE INDEX IF NOT EXISTS admin_users_single_owner_uidx ON admin_users ((role)) WHERE role='owner';
CREATE TABLE IF NOT EXISTS admin_activity_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_admin_id BIGINT REFERENCES admin_users(id) ON DELETE SET NULL,
    actor_username VARCHAR(40) NOT NULL,
    actor_role VARCHAR(12) NOT NULL CHECK (actor_role IN ('owner','staff')),
    action VARCHAR(80) NOT NULL,
    target_type VARCHAR(40),
    target_identifier VARCHAR(160),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_activity_logs_recent_idx ON admin_activity_logs (created_at DESC, id DESC);
COMMIT;
