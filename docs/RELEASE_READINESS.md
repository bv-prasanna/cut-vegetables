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


## Security PR #2 — latest validation

PR [#2](https://github.com/bv-prasanna/cut-vegetables/pull/2) remains unmerged and does not change the main release gate. Latest full quality gate [run #457](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47552524125) passed **7/7 jobs**: API/Web, PostgreSQL 16 integration, Expo mobile, Chromium browser UAT, npm dependency audit, Gitleaks and Semgrep.

The branch includes trusted-proxy-aware PostgreSQL IP throttling; session inventory and revocation; append-only audit ledger and Super Admin search; TOTP MFA on web/mobile; password change; one-time recovery-code regeneration; dual-key MFA encryption rotation; and CI security gates. Migrations through `0026_account_lifecycle.sql` must be applied before application deployment.

## Remaining security release blockers

1. **Email account lifecycle:** API flows are implemented on PR #2 (hashed one-time reset/invitation tokens, expiry, replay protection, tenant-scoped roles and session revocation). Configure Resend API key, verified `EMAIL_FROM` sender/domain and HTTPS `PUBLIC_APP_URL`; finish the web reset/accept screens and verify delivery in staging before enabling.
2. **Session lifecycle:** refresh-token rotation/reuse detection remains open. Mobile access tokens are intentionally memory-only until a persistent-session design is approved.
3. **Audit operations:** retention policy, alerting and broader role-change/privileged finance event coverage remain open.
4. **MFA rollout:** MFA is opt-in by default. Do not enable `MFA_ENFORCE_ROLES=SUPERADMIN,ADMIN` until every affected account has enrolled and the recovery process is approved.
5. **Infrastructure:** verify actual trusted proxy chain, TLS, database network restrictions, backups/restore, monitoring, rollback and incident response.
6. **Independent assurance:** complete an independent penetration test and security review before public production use.

The branch remains unmerged; all controls above are PR code and are not active on `main`.


## Account lifecycle implementation follow-up

PR #2 now includes migration `0026_account_lifecycle.sql`, Resend adapter and password-reset/invitation APIs. Password reset uses generic responses, three requests/account/hour, 30-minute tokens, atomic consumption and all-session revocation. Invitations are organisation-bound, 48-hour, digest-only and single-use; only approved roles can be granted. The email adapter is intentionally disabled until `RESEND_API_KEY`, `EMAIL_FROM` and `PUBLIC_APP_URL` are set. Browser UI, verified sender configuration and real delivery remain unverified. Do not treat API implementation as release approval.


## Privileged role lifecycle follow-up

PR #2 now adds organisation-scoped staff role replacement and transactional security audit events for staff/customer creation and role changes. SUPERADMIN cannot be assigned through ordinary staff role management; ADMIN cannot grant ADMIN; the last active Super Admin cannot be removed; self-role changes are rejected. Migration `0027_security_audit_role_changes.sql` must be applied. The change is pending its own full CI run and remains unmerged.


### Account lifecycle UX verification update

The reset/accept pages and Team Management invitation/revocation UI are implemented and Chromium UAT passed as part of quality gate #475 (7/7 jobs). Production remains blocked on Resend sender verification, secret provisioning, real delivery validation and manual customer acceptance.


### Team Management role editor verification

Staff invitations, pending-invitation revocation and role editing are implemented. Full UAT quality gate #477 passed 7/7. Real Resend delivery, policy sign-off and infrastructure/penetration-test evidence remain required before production approval.


### Privileged finance audit follow-up

Invoice preparation, receipt recording, credit-note draft/approval and refund request/status changes now emit append-only security audit events within the same database transaction. Migration `0028_security_audit_finance.sql` is required. UAT quality gate #479 passed 7/7. GST policy approval, real gateway/bank integration, reconciliation and independent finance-control review remain open.
