CREATE SCHEMA IF NOT EXISTS sacco_admin;

CREATE TABLE IF NOT EXISTS sacco_admin.staff_accounts (
  id uuid PRIMARY KEY,
  member_no text NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('ADMIN', 'SUPER_ADMIN')),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended')),
  password_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  last_login_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS sacco_staff_member_unique ON sacco_admin.staff_accounts (upper(trim(member_no)));
CREATE UNIQUE INDEX IF NOT EXISTS sacco_staff_email_unique ON sacco_admin.staff_accounts (lower(trim(email)));

CREATE TABLE IF NOT EXISTS sacco_admin.staff_invitations (
  id uuid PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES sacco_admin.staff_accounts(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sacco_admin.audit_log (
  id bigserial PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  subject_member_no text,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sacco_admin.staff_security_challenges (
  id uuid PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES sacco_admin.staff_accounts(id),
  purpose text NOT NULL CHECK (purpose IN ('login', 'reset')),
  otp_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sacco_staff_security_recent ON sacco_admin.staff_security_challenges (staff_id, created_at);

-- Incrementing this value invalidates previously issued staff sessions.
ALTER TABLE sacco_admin.staff_accounts ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;
