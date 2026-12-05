# FreshPrep security review and hardening register

**Review date:** 5 December 2026  
**Repository:** `bv-prasanna/cut-vegetables`  
**Documentation baseline:** `c83eea8191c658820733cade36713b3d0e41c315`  
**Code verification:** UAT Quality Gate #390; documentation-only follow-up #391  
**Reference implementation:** `bv-prasanna/build-pro`

## Executive assessment

FreshPrep has a meaningful application-security foundation and is suitable for continued private staging work, but it is **not security-certified for public production**. This is a source-code and automated-test review, not a penetration test, infrastructure audit, privacy/legal assessment or live deployment verification.

The first hardening batch delivered exact production CORS-origin validation, a 1 MiB request-body ceiling, server-generated correlation IDs, and safer error logging/responses. The documentation baseline is now aligned with main at `c83eea8`; run #391 confirms the documentation follow-up passed the same four-job quality gate. Run #390 is the latest code-specific verification.

## Control register

| Security area | Current evidence | Status / action |
|---|---|---|
| Authentication | HS256 JWT; issuer, audience, algorithm, expiry, issued-at and not-before validated; 15-minute access token | Implemented; refresh-token rotation and recovery remain open |
| Session lifecycle | Database stores a digest of JWT session identifier; active user, membership and unrevoked/unexpired session rechecked on each protected request; logout revokes | Implemented baseline; add session inventory, rotation and revoke-all |
| Password storage | Salted scrypt hash; timing-safe comparison; 12–1024 character input bound | Implemented; password change/recovery remain open |
| Login brute-force control | Database-backed 8 failures/15 minutes per normalized email/organisation; security branch adds atomic 20 attempts/minute per resolved client IP | Email/org control implemented on main; IP control pending branch CI/merge; alerting remains open |
| MFA / OTP | Not implemented in FreshPrep | P1 blocker |
| Invitations / recovery | No invitation or password-reset workflow | P1 blocker; no plaintext/admin-set temporary password workaround |
| Authorization | Server-side permission map; roles loaded from membership rows, not client headers | Implemented baseline; expand resource-level IDOR/role matrix tests |
| Tenant isolation | Organisation scope in authentication and core order/operations queries | Implemented baseline; verify every tenant-owned resource and cross-tenant negative case |
| SQL injection | Parameterized SQL in reviewed authentication and order paths | Good evidence; add SAST and hostile-input integration tests |
| CORS | Production requires exact HTTPS origins; wildcard, paths, credentials, query and fragment entries rejected | Implemented; verify deployed values |
| HTTP security headers | Hono `secureHeaders()`; no-store cache policy | Implemented; verify effective deployed headers |
| Request size | API body limited to 1 MiB | Implemented; tune only with documented endpoint need |
| Error handling | Generic 500 response; structured logs avoid exception message/payload | Implemented; verify log access/retention |
| Correlation IDs | Server-generated `X-Correlation-ID` on API responses | Implemented |
| Audit | Actor/organisation-scoped operational event records and geo metadata in relevant workflows | Partial; security-event taxonomy, immutable retention and alerting open |
| Bootstrap | One-time CLI Super Admin bootstrap with advisory lock; no HTTP bootstrap endpoint | Implemented; secure CLI environment and remove bootstrap variables after use |
| Secrets | JWT secret required at startup and minimum 32 bytes | Partial; rotation and secret scanning evidence required |
| File upload / malware | No general file-upload pipeline in reviewed API | Not applicable to current routes; quarantine/validation/scanning required before future upload support |
| Dependency/source scanning | No complete SCA/SAST/secret-scanning gate evidenced | Open P1 |
| Infrastructure | HTTPS/TLS, database network policy, backups, restore, WAF/DDoS and production monitoring are provider/deployment responsibilities | Not verified; release blocker |
| Mobile | JWT API and role-specific screens; no long-lived refresh token or secure credential recovery flow | Partial; verify device storage, release signing and physical-device response |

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
- **Branch implementation (pending CI/merge):** client IP resolution uses the socket peer and only trusts X-Forwarded-For behind exact configured proxy peers; atomic PostgreSQL IP throttle is 20 attempts/minute; unit and PostgreSQL integration tests added.
- **Branch CI gates (pending CI/merge):** npm dependency audit, Gitleaks repository scan and Semgrep TypeScript security analysis added to the UAT workflow. Resolve findings and ensure the full gate is green before merge.
- Invitations: expiring, single-use, hashed tokens; organisation/role scope; explicit inviter permissions; auditable acceptance.
- Password reset/change: single-use hashed expiring tokens; generic responses; revoke sessions after reset; no account enumeration.
- MFA for privileged roles (at minimum SUPERADMIN, ADMIN and FINANCE), encrypted TOTP secret storage, replay protection, hashed one-time recovery codes and audited factor reset.
- Shared client/IP authentication throttling behind explicitly trusted proxies, with alerting for repeated lockouts.
- Session inventory, refresh-token rotation/reuse detection, device metadata minimisation, logout and administrator revoke-all.
- Security audit events for login success/failure, lockout, logout, role changes, invitations, password/MFA changes, session revocation and privileged finance actions.
- Dependency vulnerability scanning, secret scanning and static analysis in CI with reviewed severity thresholds.
- Expand IDOR/tenant-isolation tests to order, kitchen, invoice, support, delivery, contract, supplier, raw-lot and finance resources.

### P2 — operational maturity
- Incident response, vulnerability reporting, data retention/deletion, access review and key rotation procedures.
- Periodic restore tests, dependency updates, log redaction checks and security regression review.
- Mobile secure-storage review, release signing, device-loss response and physical-device session revocation tests.
- If file upload is introduced, use quarantined object storage, content signature validation, malware scanning and short-lived signed download URLs.

## Latest verification evidence (5 December 2026)

- Code quality gate [run #390](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47535188205): **4/4 jobs passed** (API/Web, PostgreSQL 16 integration, Expo mobile, Chromium browser UAT).
- Documentation follow-up [run #391](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47535372945): **4/4 jobs passed**.
- API: 160 passed, 17 skipped; API test files 31 passed, 1 skipped; 50.47% lines, 66.76% branches, 68.53% functions.
- Web: 55 passed; 61.61% lines, 72.78% branches, 26.46% functions.
- Mobile: 48 passed; 28.24% lines, 90.99% branches, 85.71% functions.
- GitHub rulesets endpoint returned no repository rulesets. Branch-protection details could not be read with connected GitHub permission; required-review/branch-protection enforcement remains unverified.

Coverage is automated-code coverage, not a security score or BRD completion percentage. Green CI is not a penetration test, infrastructure assurance or production certification.

## Release decision

**Security status: PRIVATE STAGING ONLY — NOT PRODUCTION APPROVED.**

MFA/recovery/invitations, session lifecycle improvements, shared client/IP throttling, scanning, independent penetration testing and operational infrastructure controls remain outstanding. The implementation roadmap is tracked in [SECURITY_IMPLEMENTATION_PLAN.md](./SECURITY_IMPLEMENTATION_PLAN.md).


## Security branch work in progress (not yet merged)

- `security/account-lifecycle-hardening` adds exact trusted-proxy client IP resolution, a second PostgreSQL-backed login throttle (20 attempts/minute), unit and PostgreSQL integration tests, and dependency/secret/static-analysis CI jobs.
- This is not considered implemented on `main` until the PR is reviewed, all jobs pass and the resulting merge SHA is verified.
- The client-IP control depends on the runtime exposing the TCP peer address. Validate it with the actual deployment adapter and proxy topology; `app.request` tests cannot prove live socket behaviour.


## Dependency scan findings and remediation (security PR, pending final CI)

The first npm audit run against the generated root workspace dependency tree reported 13 advisories (3 critical, 3 high, 7 moderate), including the Vitest/Tinypool, Vite/esbuild and Zod dependency paths. The branch upgraded the API/web/mobile Vitest and coverage tooling, Vite, Hono Node adapter, Zod and Hono Zod validator. Zod v4's explicit record-key schema was corrected in `geo-events.ts`.

The first mobile audit reported 22 advisories (3 high, 19 moderate), including transitive Expo/React Native build-tool dependencies (`glob`, `minimatch`, `postcss`, `tar`, `image-size`). The branch adds explicit patched transitive overrides for those packages. The latest full audit must pass before merge; do not classify the mobile dependency findings as resolved based only on the override declaration.

The audit workflow currently generates npm lock data during CI because the repository does not yet commit root/mobile lockfiles. This detects current resolved vulnerabilities but does not yet provide deterministic dependency installation. Committing reviewed lockfiles is a follow-up release-quality requirement.


## Additional implementation — session inventory and security audit (security branch)

- Migration `0020_auth_session_inventory.sql` adds stable session IDs, creation timestamps, last-seen metadata and active-session lookup indexes.
- Authenticated users can list their own sessions, revoke one of their sessions, or revoke all sessions other than the current one.
- A Super Admin can revoke all active sessions within the Super Admin's current organisation. The route is explicitly role-gated and does not cross organisation boundaries.
- Migration `0021_security_audit_events.sql` adds an append-only audit ledger with immutable-row triggers and indexes by organisation and actor.
- Login success/failure/throttle outcomes, session creation and session revocation actions are written to the audit ledger. IP addresses and user agents are SHA-256 hashed; raw values, credentials and tokens are not written.
- Unit tests cover audit privacy. PostgreSQL integration tests cover session revocation and audit immutability.

All these changes remain on PR #2 and are not active on main until full CI passes and the PR is merged. MFA, recovery, invitations and refresh-token rotation remain outstanding.


## MFA/TOTP implementation added on the security branch (pending CI/merge)

- RFC 6238-compatible six-digit TOTP with ±1 time-step verification and replay prevention via persisted counter.
- TOTP secrets encrypted at rest with AES-256-GCM. `MFA_ENCRYPTION_KEY` is required to enrol; use a secret with at least 32 random bytes and keep it in the deployment secret manager.
- One-time recovery codes are generated once, stored as SHA-256 hashes, compared without early exit and consumed on use.
- Login returns a five-minute, single-use MFA challenge when the account has MFA enabled. Five failed challenge attempts consume the challenge.
- MFA enrollment requires password re-authentication, an authenticator confirmation, and returns recovery codes once.
- MFA disable requires password re-authentication and an unused TOTP/recovery code.
- Optional staged enforcement via `MFA_ENFORCE_ROLES=SUPERADMIN,ADMIN`. Keep this unset until all affected accounts have enrolled, then enable it; otherwise those users will be denied new logins.
- Web portal now handles MFA login challenges and provides a Security workspace for MFA enrollment, recovery codes, session inventory and revocation.

Limitations: MFA is opt-in unless `MFA_ENFORCE_ROLES` is configured. Recovery codes are displayed only at enrollment; a recovery-code regeneration flow is still needed. Encryption-key rotation procedure and independent MFA security review remain release requirements. This code is on PR #2 and is not live on main pending CI and review.
