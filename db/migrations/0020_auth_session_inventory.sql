BEGIN;
ALTER TABLE auth_sessions
 ADD COLUMN IF NOT EXISTS session_id uuid,
 ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
UPDATE auth_sessions SET session_id=gen_random_uuid() WHERE session_id IS NULL;
ALTER TABLE auth_sessions ALTER COLUMN session_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS auth_sessions_session_id_uidx ON auth_sessions(session_id);
CREATE INDEX IF NOT EXISTS auth_sessions_user_org_active_idx
 ON auth_sessions(user_id,organization_id,expires_at)
 WHERE revoked_at IS NULL;
COMMIT;
