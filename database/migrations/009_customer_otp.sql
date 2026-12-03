BEGIN;
SET LOCAL search_path = public, pg_temp;
-- Existing accounts keep their passwords and orders. A reset invalidates old sessions.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS auth_version integer NOT NULL DEFAULT 1;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;
CREATE TABLE IF NOT EXISTS customer_otp_challenges (
    id uuid PRIMARY KEY,
    browser_key text NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('signup','reset')),
    phone text NOT NULL,
    customer_id integer REFERENCES customers(id) ON DELETE SET NULL,
    customer_version integer,
    provider_request_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    verified_at timestamptz,
    consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS customer_otp_phone_created_idx ON customer_otp_challenges(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_otp_created_idx ON customer_otp_challenges(created_at);
COMMIT;
