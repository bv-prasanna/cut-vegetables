# FreshPrep security implementation plan

**Baseline:** `c83eea8191c658820733cade36713b3d0e41c315`  
**Owner:** Engineering  
**Policy:** security-first; fail closed; no production claims without CI and deployment evidence.

## Implementation principles

1. Preserve the existing TypeScript/Hono/PostgreSQL architecture.
2. Use cryptographically random, single-use tokens; persist only keyed or salted digests; never log token material.
3. Scope every identity operation to the authenticated organisation and verify inviter/admin permissions server-side.
4. Use database transactions and unique constraints for one-time consumption, session rotation and recovery-code use.
5. Do not trust forwarded client IP headers unless the deployment explicitly configures a trusted proxy chain.
6. MFA secrets must be encrypted at rest with a separately managed key; do not store a TOTP seed as plaintext or commit encryption keys.
7. Do not implement email-delivered account flows until a real delivery provider and sender/domain are configured. A token endpoint without a secure delivery channel is not production-ready.
8. Add migration rollback/forward guidance, API negative tests, PostgreSQL concurrency tests and operator documentation for every lifecycle change.

## Ordered work packages

| Priority | Work package | Required acceptance evidence | Dependency |
|---|---|---|---|
| P0 | Update and reconcile security/requirements docs | Current main SHA, CI run, known gaps and release decision | Complete in this documentation batch |
| P1 | Security CI gates | Dependency audit with lockfile; secret scanning; TypeScript/static checks; SARIF or actionable reports; no silent critical/high vulnerabilities | Inspect lockfile and workflow |
| P1 | Shared abuse controls | Login IP throttle and trusted-proxy resolution added on branch; extend same shared control to recovery/invite/MFA endpoints | Deployment proxy topology |
| P1 | Password change/reset | Single-use hashed tokens, expiry, generic request response, atomic consume, session revocation, audit event, integration tests | Email provider for delivery |
| P1 | Invitations | Organisation/role scope, inviter permission, one-time hashed token, expiry, pending membership lifecycle, audit event, duplicate/concurrency tests | Email provider and approved invitation policy |
| P1 | MFA | TOTP enrollment/confirmation, encrypted secret storage, replay prevention, step-up for privileged roles, hashed recovery codes, audited reset | Secret encryption key management and recovery policy |
| P1 | Refresh/session lifecycle | Rotating opaque refresh token, hash at rest, family/reuse detection, session inventory, logout/revoke-all, password-reset invalidation | Schema and mobile secure storage |
| P1 | Security audit trail | Append-only security events, actor/org/session/request IDs, retention, export permission and redaction tests | Audit policy |
| P1 | Authorization assurance | Cross-tenant tests across every resource; privilege escalation tests; role matrix coverage | Full route inventory |
| P0 | Production assurance | TLS/network checks, secret rotation, backup/restore drill, monitoring, incident runbook and independent penetration test | Deployment access and operator sign-off |

## Explicit non-goals / safeguards

- Do not call registration/reset OTP “MFA” unless a second factor is enforced during login.
- Do not use BuildPro's process-local rate limiter as a multi-instance FreshPrep control.
- Do not trust `X-Forwarded-For` from arbitrary clients.
- Do not store password reset, invitation, refresh or recovery tokens in plaintext.
- Do not return whether an email or organisation exists from recovery/invitation request endpoints.
- Do not silently downgrade privileged users when MFA is unavailable; enforce the approved policy and provide audited recovery.
- Do not enable public registration or an HTTP Super Admin bootstrap route.

## Release gates

- Every package has a migration, API contract, positive and negative tests, tenant-isolation tests, audit coverage and docs.
- PostgreSQL integration tests verify expiry, single-use, concurrent redemption and revocation.
- API, web, mobile and browser UAT workflows pass on the resulting commit.
- Critical/high dependency or static-analysis findings are triaged and fixed or formally accepted with compensating controls.
- Security review and release-readiness documents reflect actual code, CI and infrastructure evidence.
- No public production release until independent security testing and operational P0 controls are signed off.

## Current implementation status

This document defines the next work packages; it does not claim these features are implemented. The first code batch now adds client-IP resolution, atomic PostgreSQL IP login throttling, trusted-proxy spoofing tests, a PostgreSQL limit/expiry integration test, and CI dependency/secret/static-analysis gates. These changes remain pending PR CI and review. Account lifecycle features follow only with a secure token delivery and key-management configuration.


## Progress update — session lifecycle and audit

Implemented on the security PR (pending CI/merge):
- Stable session identifier and creation metadata migration.
- Per-user/per-organisation session listing and single-session revocation.
- Revoke-other-sessions endpoint and Super Admin organisation-wide session revocation.
- Append-only security audit table with mutation-blocking trigger.
- Privacy-safe audit writer hashes source IP and user-agent values and excludes raw credentials/tokens.
- Login success/failure/throttling and session lifecycle events recorded.
- Unit and PostgreSQL integration tests added.

Still required: MFA/TOTP and backup codes, password recovery/change, invitation lifecycle, refresh-token rotation/reuse detection, richer audit coverage/retention/alerting, independent penetration test, and production infrastructure evidence.


## MFA implementation progress (security branch; pending CI/merge)

Implemented:
- TOTP enrollment, encrypted secret storage and authenticator provisioning URI.
- TOTP verification on login through short-lived single-use challenges.
- Five-attempt challenge lockout and replay prevention.
- One-time hashed recovery codes.
- Password re-authentication for enrollment and disable.
- Optional role enforcement through `MFA_ENFORCE_ROLES`, intended for staged rollout after privileged users have enrolled.
- Web login challenge handling and account Security workspace.

Still required:
- Recovery-code regeneration and MFA recovery/administrator-assisted reset policy.
- Secure encryption-key rotation and emergency recovery runbook.
- Decide and approve mandatory roles, then enable the enforcement setting after enrolment.
- Mobile login challenge UX and secure token storage review.
- Independent review of the MFA implementation.
