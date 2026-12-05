# FreshPrep security review and hardening register

**Review date:** 5 December 2026  
**Repository:** `bv-prasanna/cut-vegetables`  
**Documentation baseline:** `c83eea8191c658820733cade36713b3d0e41c315`  
**Code verification:** UAT Quality Gate #390; documentation-only follow-up #391  
**Reference implementation:** `bv-prasanna/build-pro`

## Executive assessment

FreshPrep has a meaningful application-security foundation and is suitable for continued private staging work, but it is **not security-certified for public production**. This is a source-code and automated-test review, not a penetration test, infrastructure audit, privacy/legal assessment or live deployment verification.

The main branch already contains exact production CORS-origin validation, a 1 MiB request-body ceiling, server-generated correlation IDs, and safer error logging/responses. The security branch adds trusted-proxy-aware IP throttling, session inventory/revocation, TOTP MFA, mobile MFA challenge handling, password change, recovery-code regeneration, MFA key rotation, a Super Admin audit-search API and CI security gates. Run #457 passed all seven automated jobs. The PR remains unmerged; these controls are not active on main.

## Control register

| Security area | Current evidence | Status / action |
|---|---|---|
| Authentication | HS256 JWT; issuer, audience, algorithm, expiry, issued-at and not-before validated; 15-minute access token | Implemented; refresh-token rotation and recovery remain open |
| Session lifecycle | DB-backed JWT session digest; active user/membership/session rechecked on protected requests; inventory, single-session revoke, revoke-others and Super Admin organisation-wide revoke | Implemented on PR #2; refresh-token rotation/reuse detection remains open |
| Password storage | Salted scrypt hash; timing-safe comparison; 12–1024 character input bound; re-authenticated password change revokes other sessions | Implemented on PR #2; verified-email reset remains open |
| Login brute-force control | Database-backed 8 failures/15 minutes per normalized email/organisation plus atomic 20 attempts/minute per resolved client IP behind exact trusted proxies | Implemented on PR #2; lockout alerting remains open |
| MFA / OTP | TOTP, encrypted AES-GCM seeds, replay prevention, five-attempt login challenge, hashed one-time recovery codes, password+factor disable and regeneration; mobile and web login challenges | Implemented on PR #2; optional role enforcement must be staged after enrolment |
| Invitations / recovery | Password change and MFA recovery-code regeneration exist; email-based password reset and invitation delivery do not | P1 open; requires configured transactional email provider and verified sender |
| Authorization | Server-side permission map; roles loaded from membership rows, not client headers | Implemented baseline; expand resource-level IDOR/role matrix tests |
| Tenant isolation | Organisation scope in authentication and core order/operations queries | Implemented baseline; verify every tenant-owned resource and cross-tenant negative case |
| SQL injection | Parameterized SQL in reviewed authentication and order paths | Good evidence; add SAST and hostile-input integration tests |
| CORS | Production requires exact HTTPS origins; wildcard, paths, credentials, query and fragment entries rejected | Implemented; verify deployed values |
| HTTP security headers | Hono `secureHeaders()`; no-store cache policy | Implemented; verify effective deployed headers |
| Request size | API body limited to 1 MiB | Implemented; tune only with documented endpoint need |
| Error handling | Generic 500 response; structured logs avoid exception message/payload | Implemented; verify log access/retention |
| Correlation IDs | Server-generated `X-Correlation-ID` on API responses | Implemented |
| Audit | Append-only security audit ledger, immutable trigger, hashed IP/UA, login/session/MFA/password events, Super Admin organisation-scoped paginated search | Implemented on PR #2; retention policy, alerting and additional finance/role-change events remain open |
| Bootstrap | One-time CLI Super Admin bootstrap with advisory lock; no HTTP bootstrap endpoint | Implemented; secure CLI environment and remove bootstrap variables after use |
| Secrets | JWT secret required at startup; MFA dual-key read and atomic re-encryption command; rotation runbook | Implemented on PR #2; secret-manager operation and emergency restore drill remain operational requirements |
| File upload / malware | No general file-upload pipeline in reviewed API | Not applicable to current routes; quarantine/validation/scanning required before future upload support |
| Dependency/source scanning | npm audit for root/mobile, Gitleaks history scan and Semgrep TypeScript scan | Implemented on PR #2; all passed in run #457 |
| Infrastructure | HTTPS/TLS, database network policy, backups, restore, WAF/DDoS and production monitoring are provider/deployment responsibilities | Not verified; release blocker |
| Mobile | Role-specific JWT API, TOTP/recovery-code challenge; access token remains memory-only | MFA UX implemented on PR #2; signed release, physical-device tests and refresh-token decision remain open |

## BuildPro comparison and reuse decisions

BuildPro provides useful reference patterns:
- Stateless Spring Security filter chain, authenticated-by-default routes and method-level authorization.
- BCrypt password encoder (cost 12), registration verification OTP, password-reset OTP, refresh-token rotation and logout revocation.
- Per-client authentication throttling (20 requests/minute by default) with trusted-proxy handling; untrusted forwarded headers are ignored.
- Server-generated correlation IDs and a global exception handler returning stable, non-sensitive API errors.
- Dedicated negative tests for anonymous access, rate limiting, JWT parsing and correlation IDs.

FreshPrep already differs in several useful ways:
- 15-minute access token (BuildPro default is 30 minutes).
- Current database membership and roles are checked on each protected request.
- Session identifier digest is stored and database-backed logout revocation is supported.
- Login throttling is database-backed and survives API process restarts, but is currently keyed by email + organisation rather than client IP.
- Salted scrypt password hashing; browser portal keeps access token in memory rather than localStorage.

**Do not copy blindly:** BuildPro's in-memory per-client limiter is process-local. FreshPrep should use shared/database-backed throttling for multi-instance deployments and must not trust arbitrary `X-Forwarded-For`. BuildPro registration/reset OTP is not proof of login MFA.

## Changes already delivered

1. Production CORS allow-list validation: exact HTTPS origins only; wildcard, path, credentials, query and fragment rejected.
2. Request-body ceiling of 1 MiB, returning HTTP 413 before route parsing.
3. Server-generated UUID correlation ID on every API response as `X-Correlation-ID`.
4. Correlation ID included in generic internal-error responses and structured logs.
5. Internal exception messages are not serialized by route error handlers; logs contain safe component/error metadata and correlation ID.
6. Regression tests cover CORS misconfiguration, request-size rejection, correlation IDs, security headers and safe logging.

## Required security implementation sequence

### P0 — before production/customer data
- Verify HTTPS at API and frontend, TLS database connections, trusted proxy settings, restrictive network access and production CORS values.
- Confirm backups, point-in-time recovery, restore rehearsal, monitoring, alert ownership and incident contacts.
- Run independent penetration testing focused on IDOR, tenant escape, auth/session abuse and finance workflows.
- Verify no secrets, production data or customer PII in repository history, logs, CI artifacts or demo fixtures.

### P1 — before broad customer onboarding
- **Implemented on PR #2:** trusted-proxy-aware client IP resolution and PostgreSQL-backed 20/minute IP throttling; npm audit, Gitleaks and Semgrep gates.
- **Implemented on PR #2:** session inventory, individual and bulk revocation; append-only audit ledger and organisation-scoped Super Admin search.
- **Implemented on PR #2:** TOTP MFA on web and mobile, one-time recovery codes and regeneration, password change, and MFA key rotation command/runbook.
- **Still open:** verified-email password reset and invitation lifecycle; these require a configured transactional email provider and verified sender domain.
- **Still open:** refresh-token rotation/reuse detection; decide whether short-lived memory-only access tokens are sufficient for the mobile release.
- **Still open:** audit retention, alerting, role-change and privileged finance event coverage.
- Expand IDOR/tenant-isolation tests to order, kitchen, invoice, support, delivery, contract, supplier, raw-lot and finance resources.

### P2 — operational maturity
- Incident response, vulnerability reporting, data retention/deletion, access review and key rotation procedures.
- Periodic restore tests, dependency updates, log redaction checks and security regression review.
- Mobile secure-storage review, release signing, device-loss response and physical-device session revocation tests.
- If file upload is introduced, use quarantined object storage, content signature validation, malware scanning and short-lived signed download URLs.

## Latest verification evidence (5 December 2026)

- Security branch quality gate [run #457](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47552524125): **7/7 jobs passed** (API/Web, PostgreSQL 16 integration, Expo mobile, Chromium browser UAT, npm dependency audit, Gitleaks, Semgrep).
- Earlier coverage figures from run #390 are historical baseline only and are not presented as current coverage. Retrieve the coverage artifacts from the latest code run before publishing updated percentages.
- GitHub rulesets endpoint returned no repository rulesets. Branch-protection details could not be read with connected GitHub permission; required-review/branch-protection enforcement remains unverified.

Coverage is automated-code coverage, not a security score or BRD completion percentage. Green CI is not a penetration test, infrastructure assurance or production certification.

## Release decision

**Security status: PRIVATE STAGING ONLY — NOT PRODUCTION APPROVED.**

Email-based password recovery and invitations, refresh-token rotation, audit retention/alerting, independent penetration testing and operational infrastructure controls remain outstanding. The completed security branch is still unmerged. The implementation roadmap is tracked in [SECURITY_IMPLEMENTATION_PLAN.md](./SECURITY_IMPLEMENTATION_PLAN.md).


## Security branch work in progress (not yet merged)

- `security/account-lifecycle-hardening` adds exact trusted-proxy client IP resolution, a second PostgreSQL-backed login throttle (20 attempts/minute), unit and PostgreSQL integration tests, and dependency/secret/static-analysis CI jobs.
- This is not considered implemented on `main` until the PR is reviewed, all jobs pass and the resulting merge SHA is verified.
- The client-IP control depends on the runtime exposing the TCP peer address. Validate it with the actual deployment adapter and proxy topology; `app.request` tests cannot prove live socket behaviour.


## Dependency scan findings and remediation (security PR, pending final CI)

The first npm audit run against the generated root workspace dependency tree reported 13 advisories (3 critical, 3 high, 7 moderate), including the Vitest/Tinypool, Vite/esbuild and Zod dependency paths. The branch upgraded the API/web/mobile Vitest and coverage tooling, Vite, Hono Node adapter, Zod and Hono Zod validator. Zod v4's explicit record-key schema was corrected in `geo-events.ts`.

The first mobile audit reported 22 advisories (3 high, 19 moderate), including transitive Expo/React Native build-tool dependencies (`glob`, `minimatch`, `postcss`, `tar`, `image-size`). The branch adds explicit patched transitive overrides for those packages. Run #457 passed both root and mobile npm audit jobs after the direct upgrades and transitive overrides. Keep the audit gate required on future changes.

The audit workflow currently generates npm lock data during CI because the repository does not yet commit root/mobile lockfiles. This detects current resolved vulnerabilities but does not yet provide deterministic dependency installation. Committing reviewed lockfiles is a follow-up release-quality requirement.


## Additional implementation — session inventory and security audit (security branch)

- Migration `0020_auth_session_inventory.sql` adds stable session IDs, creation timestamps, last-seen metadata and active-session lookup indexes.
- Authenticated users can list their own sessions, revoke one of their sessions, or revoke all sessions other than the current one.
- A Super Admin can revoke all active sessions within the Super Admin's current organisation. The route is explicitly role-gated and does not cross organisation boundaries.
- Migration `0021_security_audit_events.sql` adds an append-only audit ledger with immutable-row triggers and indexes by organisation and actor.
- Login success/failure/throttle outcomes, session creation and session revocation actions are written to the audit ledger. IP addresses and user agents are SHA-256 hashed; raw values, credentials and tokens are not written.
- Unit tests cover audit privacy. PostgreSQL integration tests cover session revocation and audit immutability.

All these changes remain on PR #2 and are not active on main until the PR is reviewed and merged. The append-only ledger now has a Super Admin organisation-scoped search endpoint; audit retention/alerting and broader role-change/finance event coverage remain open.


## MFA/TOTP implementation on the security branch (PR #2; not merged)

- RFC 6238 six-digit TOTP, ±1 time-step validation and persisted-counter replay prevention.
- AES-256-GCM encrypted seeds, 12-byte IV and 16-byte authentication tag. MFA management routes are protected by the authenticated `/v1/*` middleware.
- One-time recovery codes are SHA-256 hashed, compared without early exit, consumed on use and can be regenerated after password plus TOTP/recovery-code verification.
- MFA login challenges expire after five minutes and are single-use; five failed attempts consume the challenge.
- Web and mobile clients handle authenticator and recovery-code challenges. Mobile access tokens remain memory-only.
- Optional staged enforcement via `MFA_ENFORCE_ROLES=SUPERADMIN,ADMIN`. Keep unset until all affected users have enrolled and client login UX is verified.
- Dual-key decryption and `npm run mfa:key-rotate --workspace @freshprep/api` provide controlled seed re-encryption. See [MFA_KEY_ROTATION_RUNBOOK.md](./MFA_KEY_ROTATION_RUNBOOK.md).

Limitations: MFA is opt-in unless `MFA_ENFORCE_ROLES` is configured. The code has passed the latest automated gate but remains on unmerged PR #2; independent cryptographic/penetration review and production secret-manager operations remain required.


## Password recovery and organisation invitations — PR #2 follow-up

- Added password-reset token storage with SHA-256 digests only, 30-minute expiry, single-use row locking, generic request responses, three requests per account/hour plus shared trusted-proxy-aware IP throttling, and all-session plus outstanding-MFA-challenge revocation after completion.
- Added Resend adapter with explicit env configuration, HTTPS-only production action URLs, HTML escaping, bounded request timeout and no raw provider error logging.
- Added organisation invitation inventory with role allow-list, inviter restrictions, expiry, revocation, one-time acceptance, tenant binding, inviter still-authorized revalidation and new-account password requirements. Existing users are not forced to change their password when joining another organisation.
- Added `email_verified_at` set only after successful mailbox proof through a one-time reset or invitation link.
- Automated checks added for email URL/config safety and real-PostgreSQL reset/invitation workflows, replay, role escalation and tenant access.
- Outstanding: browser UI for `/reset-password` and `/accept-invitation`, Resend sender-domain verification/secrets, actual delivery testing, invitation expiry cleanup job, and independent review of account recovery policy. These changes remain on unmerged PR #2.


## Privileged account and role audit coverage — PR #2 follow-up

- Added organisation-scoped staff role updates through the administrator API. Role grants are allow-listed; SUPERADMIN cannot be granted through ordinary staff management, and ADMIN cannot grant ADMIN or SUPERADMIN.
- The role-change transaction locks the target account and membership rows, prevents self-role changes, prevents removal of the last active Super Admin, replaces only memberships in the authenticated organisation, and writes USER_ROLE_CHANGED in the same database transaction.
- Staff and customer account creation now write security audit events in the same transaction as account/membership creation.
- Added migration `0027_security_audit_role_changes.sql` and PostgreSQL integration coverage for staff creation, role-change audit, escalation denial and tenant denial.


### Account lifecycle UI verification update

Password reset request/completion, invitation acceptance and staff invitation/revocation screens are implemented. The latest full UAT quality gate #475 passed 7/7 on commit e23ee1edd3b72d79be888fc2c854f0ffaad1442a, including Chromium flows. Live Resend sender verification and real email delivery remain unverified.


### Team Management role editor verification

Team Management now supports editing assigned staff roles through the organisation-scoped role API. The UI disables self-role changes and protected Super Admin accounts; the API enforces the same controls and writes the audit event in the role transaction. Full UAT quality gate #477 passed 7/7 on commit 4d844bfeed383e526d572d403a25455501c7ab52.


### Privileged finance audit coverage

Migration `0028_security_audit_finance.sql` adds immutable security audit event types for provisional invoice creation, payment receipt recording, credit-note drafting/approval, refund requests and refund status transitions. Finance and refund mutation handlers insert the audit event in the same PostgreSQL transaction as the business mutation. Audit details include resource IDs, amount/method/status metadata but exclude raw payment references. PostgreSQL integration tests assert all six event categories. UAT quality gate #479 passed 7/7 on commit d0d1dcc300b4ce7d8c8638c5e2291fd376526bb8.
