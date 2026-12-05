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
| P1 | Security CI gates | npm audit for root/mobile, Gitleaks history scan and Semgrep TypeScript scan; full 7-job UAT gate | Implemented and passed in run #457; deterministic lockfiles still open |
| P1 | Shared abuse controls | PostgreSQL email/org lockout plus trusted-proxy-aware 20/minute client-IP throttle; apply to future recovery/invitation routes | Login protection implemented; verify deployed proxy topology |
| P1 | Password change/reset | Re-authenticated password change, session revocation and audit; verified-email reset with single-use hashed token and atomic consume | Password change implemented; reset waits for email provider |
| P1 | Invitations | Organisation/role scope, inviter permission, one-time hashed token, expiry, pending membership lifecycle, audit event, duplicate/concurrency tests | Email provider and approved invitation policy |
| P1 | MFA | TOTP enrollment/login challenge, encrypted seeds, replay prevention, web/mobile challenge UX, hashed recovery codes and regeneration, dual-key encryption rotation | Implemented on PR #2; stage role enforcement after enrolment |
| P1 | Refresh/session lifecycle | Session inventory, individual/revoke-others/org-wide revocation, logout; refresh-token rotation/reuse detection remains required if persistent sessions are adopted | Session controls implemented; refresh tokens open |
| P1 | Security audit trail | Append-only event ledger, hashed IP/UA, Super Admin organisation-scoped filtered/keyset-paginated search, privacy tests | Core ledger/search implemented; retention/alerting and broader business events open |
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

Security implementation is on PR #2, branch `security/account-lifecycle-hardening`; it is not merged into main. The latest full UAT quality gate at commit `59228183278aa6c61f73058414a965607149f1d2` passed all seven jobs (API/Web, PostgreSQL, Expo, Chromium, npm audit, Gitleaks and Semgrep). A subsequent documentation-only commit adds the MFA rotation runbook.

### Implemented on PR #2

- Trusted-proxy-aware client IP resolution and atomic PostgreSQL IP throttling.
- Session inventory, per-session revoke, revoke-others and Super Admin organisation-wide revoke.
- Append-only security audit table, login/session/MFA/password events and organisation-scoped Super Admin search with bounded filters/keyset pagination.
- TOTP MFA, protected MFA management routes, short-lived login challenges, replay prevention, hashed one-time recovery codes and recovery-code regeneration.
- Web and mobile MFA login challenge UX.
- Re-authenticated password change with other-session revocation.
- Dual-key MFA seed decryption and atomic `mfa:key-rotate` command with audit event and operator runbook.
- npm audit, Gitleaks and Semgrep quality gates.

### Still required

- Verified-email password reset and organisation invitations are implemented on PR #2 with SHA-256-only token storage, 30-minute reset / 48-hour invitation expiry, atomic one-time consumption, tenant-scoped role assignment, session revocation on reset and generic recovery responses. Configure and verify Resend credentials/sender/domain before enabling delivery; UI completion remains pending.
- Refresh-token rotation/reuse detection if the product requires persistent mobile sessions.
- Audit retention, alerting, role-change and privileged finance event coverage.
- Deterministic committed dependency lockfiles and dependency-update policy.
- Independent penetration test, production proxy verification, TLS/database network controls, backup/restore, monitoring, rollback and incident response evidence.
- Final role policy approval and staged `MFA_ENFORCE_ROLES` activation after all existing privileged users enrol.




## Account lifecycle implementation — PR #2 follow-up

- Added migration `0026_account_lifecycle.sql` for password-reset token inventory, organisation invitations and `users.email_verified_at`.
- Added Resend-backed transactional email adapter. It fails closed when `RESEND_API_KEY`, `EMAIL_FROM` or `PUBLIC_APP_URL` are missing; production action URLs require HTTPS and email HTML is escaped.
- Added generic `POST /auth/password-reset/request` and atomic `POST /auth/password-reset/complete`. Tokens are random, stored only as SHA-256 digests, expire after 30 minutes, are single-use, limited to three requests per account/hour, and successful reset revokes all sessions and outstanding MFA challenges.
- Added organisation-scoped `POST/GET/DELETE /v1/invitations` and public `POST /auth/invitations/accept`. Invitation tokens are digest-only, 48-hour, single-use; role grants are allow-listed, ADMIN cannot grant ADMIN/SUPERADMIN, and SUPERADMIN cannot grant SUPERADMIN. Existing accounts can accept a mailbox-verified invitation without changing their password; new accounts must set a 12+ character password.
- Added unit checks for email configuration/link safety and PostgreSQL integration tests for reset replay/session revocation, invitation acceptance, role escalation denial and cross-tenant access denial.
- Deployment remains blocked until the Resend sender domain is verified, secrets are provisioned, browser reset/accept screens are completed, and PostgreSQL CI passes on this commit.


## Privileged role lifecycle audit — PR #2 follow-up

- Added organisation-scoped `PATCH /v1/admin/staff/:userId/roles` with allow-listed grants, SUPERADMIN-only ADMIN grant, no SUPERADMIN grant via this route, no self-role change and last-Super-Admin protection.
- Role replacement and USER_ROLE_CHANGED audit insertion occur in the same PostgreSQL transaction. Staff/customer creation audit events are also transactional.
- Migration `0027_security_audit_role_changes.sql` extends the append-only security audit event type constraint. PostgreSQL integration tests cover role creation/change, audit evidence, attempted SUPERADMIN escalation and cross-tenant denial.
- Latest full quality gate #468 passed 7/7 for the BRD/SRS matrix commit; role lifecycle changes are a subsequent code batch and require their own CI run.


### Account lifecycle UX verification update

The secure portal now includes Forgot password, token-based reset completion, invitation acceptance and staff invitation listing/revocation. Full UAT quality gate #475 passed 7/7 on commit e23ee1edd3b72d79be888fc2c854f0ffaad1442a. Staging provider delivery, secrets and sender verification remain open.


### Team Management role editor verification

Staff invitation creation/list/revocation and role editing are now available in Team Management. Role edits are organisation-scoped and audited transactionally; self and protected Super Admin accounts are disabled in UI, with server-side enforcement. UAT quality gate #477 passed 7/7 on commit 4d844bfeed383e526d572d403a25455501c7ab52.


### Privileged finance mutation audit

Added migration `0028_security_audit_finance.sql` and transactional security audit events for provisional invoices, payment receipts, credit-note draft/approval and refund request/status transitions. Audit metadata excludes raw payment references. The PostgreSQL finance lifecycle test asserts all six event types. Full UAT quality gate #479 passed 7/7 on commit d0d1dcc300b4ce7d8c8638c5e2291fd376526bb8.
