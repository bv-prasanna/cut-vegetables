# FreshPrep — release readiness (5 December 2026)

## Current gate

**PRIVATE STAGING CANDIDATE ONLY**

- Customer UAT: **NOT CERTIFIED**
- Production release: **NOT READY**
- Security review: [SECURITY_REVIEW.md](./SECURITY_REVIEW.md)
- Current main commit: `c83eea8191c658820733cade36713b3d0e41c315`
- Latest verified main UAT Quality Gate: [run #391](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47535372945), 4/4 jobs passed. Run #390 is the code-specific gate for the previous main security hardening changes; #391 is the documentation-only follow-up. PR #2 adds new controls and must pass its own CI before merge.

## Security controls implemented

- JWT-authenticated PostgreSQL API; 15-minute signed tokens; active user, tenant membership, roles and session state rechecked on protected requests.
- Database-backed session revocation and one-time CLI Super Admin bootstrap.
- Salted scrypt password hashes and database-backed login lockout (8 failed attempts per email/organisation in 15 minutes).
- Server-side permission checks, organisation scoping and parameterized SQL in reviewed core paths.
- Exact HTTPS production CORS allow-list validation; wildcard and non-origin URL entries rejected.
- 1 MiB request-body limit, standard security headers, no-store response policy and server-generated correlation IDs.
- Generic internal error responses and structured logs that avoid exception-message disclosure.
- Automated negative tests for anonymous access, client-supplied role spoofing, JWT tampering/revocation and route permission denial.

Latest verified coverage from run #390: API 50.47% lines / 66.76% branches; Web 61.61% lines / 72.78% branches; Mobile 28.24% lines / 90.99% branches. These are test coverage metrics, not security scores or requirement completion.

## Remaining security blockers

1. **Account lifecycle:** invitations, password recovery/change, MFA, refresh-token rotation/session inventory and administrative revoke-all are not implemented.
2. **Abuse prevention:** login throttling is email/organisation-based; shared client/IP throttling and security alerting remain open.
3. **Security assurance:** PR #2 introduces npm dependency audit, Semgrep TypeScript analysis and Gitleaks history scanning; results are still being verified on the security branch. No independent penetration test has been completed.
4. **Audit completeness:** login, role changes, recovery/MFA, session and sensitive finance security events need a formal audit/retention policy.
5. **Infrastructure:** production HTTPS, TLS database connection, network restrictions, secrets rotation, backups/restore, monitoring and incident response are not verified.
6. **Mobile release:** secure-storage review, signed Android release, physical-device testing and lost-device/session revocation remain open.

## Product and operational release blockers

1. **Staging and infrastructure:** no confirmed live staging deployment, monitoring, backup/restore rehearsal or rollback evidence.
2. **Mobile release:** no verified signed Android APK or physical-device UAT. GPS permission, offline/poor network, app restart and session expiry still require field checks.
3. **Commercial data:** real cut-specific photographs, approved prices, zones, cut tolerances, packaging, hygiene/expiry claims and service policies await business sign-off.
4. **Recurring reliability:** configure and verify scheduler secrets and live scheduled execution; blocked-occurrence alert escalation remains incomplete.
5. **Commercial modules:** finance/GST/invoices/credit/payments/reconciliation and approved refund policies remain incomplete.
6. **Customer engagement:** external email/SMS/push delivery, substitutions, returns and SLA escalation remain incomplete.
7. **Operational UAT:** physical receiving, cutting yield, QC quarantine/rework, packing/label scanning, route execution, partial/failed delivery and cold-chain checks need controlled pilot evidence.

## Acceptance rule

All-green CI is evidence of automated code checks, not visual sign-off, regulatory clearance, live deployment, physical device testing, independent security testing or customer acceptance. Do not accept real customer payments or promise production fulfilment until the blockers are closed and documented.

See [SECURITY_REVIEW.md](./SECURITY_REVIEW.md), [SECURITY_IMPLEMENTATION_PLAN.md](./SECURITY_IMPLEMENTATION_PLAN.md), [98_PERCENT_COMPLETION_PLAN.md](./98_PERCENT_COMPLETION_PLAN.md), [FINAL_UAT_CHECKLIST.md](./FINAL_UAT_CHECKLIST.md), [JWT_DEPLOYMENT.md](./JWT_DEPLOYMENT.md) and [RECURRING_ORDERS.md](./RECURRING_ORDERS.md).


## Pending security PR

PR [#2](https://github.com/bv-prasanna/cut-vegetables/pull/2) adds trusted-proxy client IP throttling, dependency audit, secret scanning and static security analysis. It is not merged and does not change the main release gate. The dependency audit exposed vulnerable mobile toolchain packages; the branch has added direct dependency upgrades and mobile transitive overrides, which remain subject to a full clean CI run. Do not promote the PR or configure `TRUSTED_PROXY_IPS` in production until tests and the hosting proxy topology have been verified.


## Session security and audit additions — pending PR validation

PR #2 now also includes per-user session inventory, individual revocation, revoke-other-sessions, Super Admin organisation-wide revocation and an append-only security audit ledger. The new migrations are `0020_auth_session_inventory.sql` and `0021_security_audit_events.sql`. PostgreSQL integration tests assert session invalidation and audit immutability. Do not deploy before the latest complete CI run passes and PR #2 is reviewed/merged.


## MFA and account-security UI — pending PR validation

The security branch adds TOTP MFA enrollment/login challenge/recovery codes and a web Security workspace. MFA is opt-in by default. Privileged-role enforcement is staged with `MFA_ENFORCE_ROLES` and must not be enabled until all existing privileged users have enrolled and client login UX is validated. Mobile MFA UX, recovery-code regeneration, key rotation runbook, password recovery, invitations and refresh-token rotation remain open.
