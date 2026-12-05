# FreshPrep security review and hardening register

**Review date:** 5 December 2026  
**Repository:** `bv-prasanna/cut-vegetables`  
**Reviewed baseline:** `main` at `6d72de49c53d71771644694b1ee9c6c367360fca`  
**Reference implementation:** `bv-prasanna/build-pro` (BuildPro)

## Executive assessment

FreshPrep has a meaningful application-security foundation and is suitable for continued private staging work, but it is **not security-certified for public production**. This is a source-code and automated-test review, not a penetration test, infrastructure audit, privacy/legal assessment or live deployment verification.

The review uses the stronger patterns developed in BuildPro while preserving FreshPrep's TypeScript/Hono/PostgreSQL architecture. The first hardening batch adds exact production CORS-origin validation, a 1 MiB request-body ceiling, server-generated correlation IDs, and safer error logging/responses.

## Control register

| Security area | FreshPrep current evidence | Status / action |
|---|---|---|
| Authentication | HS256 JWT; issuer, audience, algorithm, expiry, issued-at and not-before validated; 15-minute access token | Implemented; refresh-token rotation and recovery remain open |
| Session lifecycle | Database stores a digest of JWT session identifier; active user, membership and unrevoked/unexpired session rechecked on each protected request; logout revokes | Implemented; add device/session management and revoke-all flow |
| Password storage | Salted scrypt hash; timing-safe comparison; 12–1024 character input bound | Implemented; tune/benchmark work factor and add password change/recovery |
| Login brute-force control | Database-backed 8 failures in a 15-minute window per normalized email/organisation; generic credential error | Implemented; IP/client throttling and monitoring remain open |
| MFA / OTP | Not implemented in FreshPrep | P1 blocker before broad customer rollout |
| Invitations / recovery | No invitation or password-reset workflow | P1 blocker; do not emulate with admin-set plaintext passwords |
| Authorization | Server-side permission map; roles loaded from membership rows, not client headers; protected route tests | Implemented baseline; continue resource-level IDOR and role-matrix coverage |
| Tenant isolation | Organisation scope applied in auth and core order/operations queries; route access tests | Implemented baseline; require cross-tenant tests for every new resource route |
| SQL injection | Parameterized SQL used in reviewed authentication and order paths | Good evidence; add static analysis and hostile-input integration tests |
| CORS | Production origins now require exact HTTPS origins; wildcard, paths, credentials and query/fragment entries rejected | Implemented in code; deployment values still need verification |
| HTTP security headers | Hono `secureHeaders()`; no-store cache policy | Implemented; verify effective headers at deployed edge/API |
| Request size | API JSON/body requests limited to 1 MiB | Implemented; tune only if a documented endpoint needs more |
| Error handling | Generic 500 response; server logs event type and correlation ID, not exception message/payload | Implemented in hardening batch; verify log access/retention |
| Correlation IDs | Server-generated `X-Correlation-ID` response header, exposed to browser clients | Implemented in hardening batch |
| Audit | Actor/organisation-scoped operational event records and geo consent/unavailable metadata in relevant workflows | Partial; define complete security audit events and retention/tamper controls |
| Bootstrap | One-time CLI Super Admin bootstrap with advisory lock; no HTTP bootstrap endpoint | Implemented; protect CLI environment and remove bootstrap variables after use |
| Secrets | JWT secret required at startup and minimum 32 bytes; deployment secrets documented | Partial; rotate procedure and secret scanning evidence required |
| File upload / malware | FreshPrep does not currently expose a general file-upload pipeline in the reviewed API | Not applicable to current routes; if uploads are introduced, require allow-list, size limits, content sniffing, isolated storage and malware scanning |
| Dependency / source scanning | Current UAT workflow runs tests/typecheck/build and checks the web bundle for selected secret names; no complete SCA/SAST/secret-scanning gate evidenced | Open P1 |
| Infrastructure | HTTPS/TLS, database network policy, backups, restore, WAF/DDoS and production monitoring are deployment/provider responsibilities | Not verified; release blocker |
| Mobile | JWT API and role-specific screens; no long-lived refresh token or secure credential recovery flow | Partial; verify device storage, screenshots/app-switcher, rooted-device policy and signed release |

## BuildPro comparison and reuse decisions

The BuildPro codebase provides useful patterns:

- Stateless Spring Security filter chain, authenticated-by-default routes and method-level authorization.
- BCrypt password encoder (cost 12), registration verification OTP, password-reset OTP, refresh-token rotation and logout revocation.
- Per-client authentication throttling (20 requests/minute by default) with trusted-proxy handling; untrusted forwarded headers are ignored.
- Server-generated correlation IDs and a global exception handler that returns stable, non-sensitive API errors.
- Dedicated security tests for anonymous access, rate limiting, JWT parsing and correlation IDs.

FreshPrep already has different or stronger choices in several areas:

- FreshPrep access tokens expire after 15 minutes (BuildPro default is 30 minutes).
- FreshPrep checks current database memberships and roles on every protected request rather than relying only on role claims in a JWT.
- FreshPrep stores a digest of the JWT session identifier and supports immediate database-backed logout revocation.
- FreshPrep login throttling is database-backed and therefore survives API process restarts; its current key is email + organisation, not client IP.
- FreshPrep uses salted scrypt and has no browser localStorage token persistence; the secure web portal keeps its access token in memory.

**Do not copy blindly:** BuildPro's in-memory per-client limiter is process-local; FreshPrep should prefer a shared/database-backed implementation if adding IP throttling across multiple instances. BuildPro's OTP provider and refresh-token implementation are reference patterns, not proof that FreshPrep has these features.

## Changes delivered in this review

1. Production CORS allow-list validation:
   - Production requires one or more exact HTTPS origins.
   - Wildcard origins are rejected.
   - URL paths, credentials, query strings and fragments are rejected.
   - Development retains only explicit localhost defaults plus configured origins.
2. Request-body ceiling of 1 MiB, returning HTTP 413 before route parsing.
3. Server-generated UUID correlation ID on every API response as `X-Correlation-ID`.
4. Correlation ID is included in generic internal-error responses and structured error logs.
5. Internal exception messages are no longer serialized by API route error handlers; logs contain only component, exception type and correlation ID, and clients receive a generic error.
6. Automated tests cover CORS misconfiguration, request-size rejection, correlation IDs and security headers.

## Priority remediation plan

### P0 — before any production/customer data
- Verify HTTPS at the API host and frontend, TLS database connections, trusted proxy settings, restrictive network access and production CORS values.
- Confirm backups, point-in-time recovery, restore rehearsal, monitoring, alert ownership and incident contacts.
- Run a third-party or independent penetration test focused on IDOR, tenant escape, auth/session abuse and payment/finance workflows.
- Verify no secrets, production data or customer PII are present in repository history, logs, CI artifacts or demo fixtures.

### P1 — before broad customer onboarding
- Add account invitations with expiring, single-use, hashed tokens and auditable acceptance.
- Add password reset/change with single-use, hashed, expiring tokens; revoke existing sessions after reset.
- Add MFA for privileged roles (at minimum SUPERADMIN, ADMIN and FINANCE); support recovery codes and audited factor reset.
- Add shared client/IP authentication throttling behind explicitly trusted proxies, plus alerting for repeated lockouts.
- Add security audit events for login success/failure, lockout, logout, role changes, invitations, password/MFA changes, session revocation and privileged finance actions.
- Add dependency vulnerability scanning, secret scanning and static analysis to CI with reviewed severity thresholds.
- Expand IDOR/tenant-isolation tests to all order, kitchen, invoice, support, delivery, contract, supplier, raw-lot and finance resources.
- Define session inventory, maximum concurrent sessions and administrator revoke-all capability.

### P2 — operational maturity
- Establish security incident response, vulnerability reporting, data retention/deletion, access review and key rotation procedures.
- Add periodic restore tests, dependency updates, log redaction checks and security regression review.
- Verify mobile secure storage, release signing, device-loss response and session revocation on a physical device.
- If file upload is introduced, use quarantined object storage, content signature validation, malware scanning and short-lived signed download URLs.

## Latest verification evidence (5 December 2026)

- UAT Quality Gate [run #390](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47535188205): **4/4 jobs passed** (API/Web, PostgreSQL 16 integration, Expo mobile, Chromium browser UAT).
- API: 160 passed, 17 skipped; API test files 31 passed, 1 skipped; 50.47% lines, 66.76% branches, 68.53% functions.
- Web: 55 passed; 61.61% lines, 72.78% branches, 26.46% functions.
- Mobile: 48 passed; 28.24% lines, 90.99% branches, 85.71% functions.
- GitHub rulesets endpoint returned no repository rulesets. Branch-protection details could not be read with the connected GitHub permission, so required-review/branch-protection enforcement remains unverified.

## Release decision

**Security status: PRIVATE STAGING ONLY — NOT PRODUCTION APPROVED.**

The code changes in this review require the FreshPrep UAT Quality Gate to pass. Live infrastructure, MFA/recovery/invitations, client-IP throttling, independent penetration testing and operational controls remain outstanding. Green CI alone is not a security certification.
