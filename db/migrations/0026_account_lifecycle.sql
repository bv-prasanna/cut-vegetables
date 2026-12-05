BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
CREATE TABLE IF NOT EXISTS password_reset_tokens (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash char(64) NOT NULL UNIQUE,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_reset_user_created_idx ON password_reset_tokens(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS password_reset_expiry_idx ON password_reset_tokens(expires_at) WHERE consumed_at IS NULL;
CREATE TABLE IF NOT EXISTS organization_invitations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 email text NOT NULL,
 role text NOT NULL CHECK(role IN ('ADMIN','SALES','PROCUREMENT','STORE','CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER','OPERATOR','PRODUCTION_SUPERVISOR','QC','PACKER','DISPATCH','DRIVER','FINANCE','MARKETING','AUDITOR')),
 token_hash char(64) NOT NULL UNIQUE,
 invited_by uuid NOT NULL REFERENCES users(id),
 expires_at timestamptz NOT NULL,
 accepted_at timestamptz,
 revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX IF NOT EXISTS organization_invitations_org_created_idx ON organization_invitations(organization_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS organization_invitations_pending_email_uidx ON organization_invitations(organization_id,lower(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL;
COMMIT;
