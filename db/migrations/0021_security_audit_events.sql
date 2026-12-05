BEGIN;
CREATE TABLE IF NOT EXISTS security_audit_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid REFERENCES organizations(id),
 actor_user_id uuid REFERENCES users(id),
 target_user_id uuid REFERENCES users(id),
 session_id uuid,
 event_type text NOT NULL CHECK(event_type IN (
  'LOGIN_SUCCEEDED','LOGIN_FAILED','LOGIN_THROTTLED',
  'SESSION_CREATED','SESSION_REVOKED','SESSIONS_REVOKED_OTHERS',
  'ORGANIZATION_SESSIONS_REVOKED','MFA_ENROLLED','MFA_ENABLED','MFA_DISABLED',
  'PASSWORD_RESET_REQUESTED','PASSWORD_RESET_COMPLETED',
  'INVITATION_CREATED','INVITATION_ACCEPTED'
 )),
 outcome text NOT NULL CHECK(outcome IN ('SUCCESS','FAILURE','BLOCKED')),
 source_ip_hash char(64),
 user_agent_hash char(64),
 request_id uuid,
 details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(details)='object'),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_audit_org_created_idx
 ON security_audit_events(organization_id,created_at DESC);
CREATE INDEX IF NOT EXISTS security_audit_actor_created_idx
 ON security_audit_events(actor_user_id,created_at DESC);
CREATE OR REPLACE FUNCTION prevent_security_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'security audit events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS security_audit_events_immutable ON security_audit_events;
CREATE TRIGGER security_audit_events_immutable
 BEFORE UPDATE OR DELETE ON security_audit_events
 FOR EACH ROW EXECUTE FUNCTION prevent_security_audit_mutation();
COMMIT;
