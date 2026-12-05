BEGIN;
CREATE TABLE IF NOT EXISTS user_mfa (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 encrypted_secret text NOT NULL,
 enabled boolean NOT NULL DEFAULT false,
 backup_code_hashes text[] NOT NULL DEFAULT '{}',
 last_totp_counter bigint NOT NULL DEFAULT -1,
 pending_expires_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,organization_id),
 CHECK(array_position(backup_code_hashes,NULL) IS NULL)
);
CREATE TABLE IF NOT EXISTS auth_mfa_challenges (
 challenge_hash char(64) PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 failed_attempts integer NOT NULL DEFAULT 0 CHECK(failed_attempts BETWEEN 0 AND 5),
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_mfa_challenges_expiry_idx ON auth_mfa_challenges(expires_at);
COMMIT;
