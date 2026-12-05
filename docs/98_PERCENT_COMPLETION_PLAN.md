# FreshPrep — 98% module completion plan

**Status date:** 5 December 2026  
**Repository:** bv-prasanna/cut-vegetables  
**Current main commit:** 6d72de49c53d71771644694b1ee9c6c367360fca  
**Latest CI run:** 47535188205 (#390) — 4/4 jobs passed on 5 December 2026  
**Release state:** private staging candidate only; customer UAT is not certified and production is not ready.

## What 98% means

The percentages below are engineering estimates of implemented functionality, not line coverage, test coverage, production uptime, or customer acceptance. A module reaches the 98% target only when:
1. Required BRD/SRS behaviour is implemented in the backend and persistent schema.
2. Web and mobile screens use the real authenticated APIs; no local-demo-only completion paths remain.
3. Tenant scope, RBAC, validation, audit events, idempotency and safe error messages are enforced server-side.
4. Positive, negative, permission, concurrency and real-PostgreSQL integration tests pass; browser/mobile checks cover the relevant flows.
5. No open P0/P1 defect remains for that module.
6. Any required external approval or physical UAT is explicitly signed off. Code completion alone cannot substitute for that approval.

## Current estimated module status

| Module | Backend | Web FE | Mobile FE | Integration | Remaining critical work |
|---|---:|---:|---:|---:|---|
| Platform foundation, tenancy and DB | 90% | 85% | 80% | 90% | Tenant/role edge cases, operational observability, restore rehearsal |
| Authentication and RBAC | 90% | 85% | 85% | 90% | Refresh-token rotation; reset/invitation web UI and provider setup; account deactivation; session lifecycle |
| Catalogue and SKU master | 85% | 85% | 85% | 85% | Real cut photographs, approved prices, full variant image/admin workflow |
| Customer ordering and checkout | 90% | 85% | 85% | 90% | Order detail/reorder/cancel, quote/discount snapshots, customer UAT |
| Delivery slots, cutoff, zones | 80% | 75% | 70% | 80% | Holiday/blackout admin, capacity by weight/route, exception approvals |
| Recurring orders | 85% | 80% | 80% | 85% | Scheduler secrets and live run verification, blocked-occurrence escalation, holiday rules |
| Admin dashboard and analytics | 85% | 80% | 70% | 85% | Pilot-ledger reconciliation, exception drill-down, report exports |
| Staff and customer management | 80% | 75% | 60% | 80% | Invitations, account edits/deactivation, multi-kitchen onboarding and recovery |
| Procurement and raw inventory | 85% | 75% | 80% | 90% | Supplier grades/costs, receipt reconciliation, purchase approval and stock-count UAT |
| Production and cutting | 90% | 80% | 85% | 90% | Final all-slot daily roll-up, physical yield capture, work allocation and exception recovery |
| Quality control | 90% | 80% | 85% | 90% | Quarantine/rework policy, calibrated checks, physical hygiene/temperature UAT |
| Packing and labels | 90% | 80% | 85% | 90% | Per-order/partial packing, label printing/scanning, expiry/handling policy |
| Dispatch, delivery and POD | 90% | 85% | 90% | 92% | Partial-delivery resupply, route optimisation, shortage/return flow, physical GPS/POD UAT |
| Audit and reporting | 75% | 70% | 60% | 75% | Complete event coverage, export/retention, finance/yield/complaint reports |
| Marketing CMS (slides and announcements) | 75% | 75% | 0% | 80% | Edit workflow, audience/zone targeting, approval/publish separation |
| Offers, coupons and loyalty | 70% | 65% | 55% | 80% | Expiry and breakage, loyalty redemption policy approval, legacy ledger conversion and promotion analytics |
| Finance, GST, invoices and payments | 40% | 40% | 30% | 75% | GST profile and tax invoice issuance, refunds, gateway/bank reconciliation, aging and finance reports |
| Notifications, support, complaints and returns | 65% | 65% | 60% | 80% | Email/SMS/push delivery, refund execution, substitution approval, return pickup and SLA escalation |
| Deployment, backup and release | 40% | 30% | 20% | 25% | Real staging, secret configuration, signed APK, backup/restore, monitoring and rollback |

**Overall estimate (24 Nov 2026):** core order-to-delivery remains approximately 90% backend, 80% web, 85% mobile and 90% automated integration. Full BRD v3 scope is approximately **74–78%** after support, finance, offers, loyalty and in-app notification work. This is an engineering estimate, not a measured test-coverage score or customer acceptance certificate. The full product is not at 98% yet.

## Work completed in the latest implementation batches

- Added a tenant- and role-protected `/v1/ops/production-summary` API that consolidates daily cutter demand by exact SKU across all delivery slots and returns slot-wise quantities plus production/QC/packing progress. Added a real PostgreSQL integration scenario covering two delivery slots and cross-role denial; CI run 44990780073 passed 4/4.


- Secure web operational actions for supplier creation, purchase orders, raw-lot receipt, batch start/completion, QC, packing, delivery-run creation, stop assignment and driver POD.
- Permission-scoped /v1/ops/action-options selectors. The API returns only the records allowed by the authenticated role and organisation.
- Mobile operations now use selectable suppliers, purchase orders, vegetables, order lines, matching raw lots, batches, drivers, delivery runs and assigned stops instead of asking staff to type UUIDs.
- Secure marketing CMS for scheduled hero banners and announcements, with audit events, HTTPS media validation, archive actions and public active-window filtering.
- Hero banner CTA targets and separate mobile image URLs are supported.
- A best-effort GitHub Actions recurring-order workflow is present. It requires repository secrets FRESHPREP_DATABASE_URL and FRESHPREP_PRODUCER_ORG_ID; actual scheduled execution is not yet verified.
- Customer support cases for quality, shortage, wrong item, late delivery, packaging, billing and return requests: buyer/supplier scoped API, duplicate-active-case prevention, audited lifecycle, customer web/mobile forms and staff web queue. PostgreSQL lifecycle and browser UAT are included.
- Finance foundation: provisional invoice generation from delivered orders, receipt capture with unique references, transactional invoice allocation, draft/approved credit notes, credit-adjusted invoice balances, customer invoice visibility on web/mobile, and finance workspace. GST tax invoice issuance is deliberately disabled pending approved tax/accounting configuration. PostgreSQL tests cover invoice replay, customer scoping, duplicate receipt references, over-allocation and credit notes. CI run 45254741566 passed 4/4.
- Offers and loyalty: admin-approved coupon activation, fixed/percentage discounts, minimum basket, date window, per-customer/global quota checks under row lock, order pricing snapshots, quota restoration on eligible cancellation, and explicit coupon/loyalty stacking control. Web/mobile checkout validates and applies offers.
- Loyalty: finance-configured and approved programme rates, points earned only after verified delivery, customer wallet and ledger on web/mobile, points redemption at checkout, balance and per-order cap enforcement, idempotent manual adjustments, and automatic point reversal when an eligible order is cancelled.
- Migrations 0015–0016 preserve the older single-organisation offer/loyalty tables as `legacy_offer_redemptions`, `legacy_loyalty_accounts`, and `legacy_loyalty_ledger`; historical rows have not yet been mapped into the new supplier/customer scoped model and require a reviewed conversion plan.
- Latest CI run 45259257726 passed 4/4 jobs: API/Web, PostgreSQL lifecycle/negative tests, Expo mobile, and Chromium browser UAT.
- Notifications: new user-scoped inbox and category preferences, read/unread state, unread filtering, mark-all-read and tenant-safe recipient delivery. Transactional notifications are emitted for order confirmation, support case creation/status, verified delivery, loyalty awards, provisional invoices, receipts and approved credit notes. Web and mobile inboxes are available. Email, SMS and push providers are not connected; these remain explicit release gaps.
- Latest CI run 45260866295 passed 4/4 jobs: API/Web, PostgreSQL migrations and lifecycle/negative tests, Expo mobile, and Chromium browser UAT.
- QC recovery: production supervisors can return QC-failed batches to processing with a corrective-action note; previous QC checks remain in history. Production yield now requires exact input = output + waste reconciliation. Driver arrival is recorded before POD, with assigned-driver enforcement. Supplier raw-lot traceability now joins supplier, batch, QC/pack, customer order and delivery proof under producer-organisation scope.
- Delivery exceptions: migration 0019 adds immutable per-attempt delivery history. Drivers can record FAILED or PARTIAL outcomes with a controlled reason, notes and delivered quantity; dispatch can retry only fully FAILED stops while preserving the earlier attempt. Partial deliveries are deliberately not auto-retried because outstanding-quantity/resupply policy must be resolved first. Web and mobile expose failed-delivery, partial-delivery quantity capture and dispatcher-retry actions. The API rejects full-quantity submissions as partial; the outstanding quantity still requires a support/resupply decision and must not be auto-retried.
- Quality gate 45892898778 passed 4/4 jobs on commit 17f8fb7139ed607ccc71263b9696015dd815a384: API/Web typecheck, unit/negative tests and production build; PostgreSQL 16 migrations and real lifecycle; Expo mobile typecheck/tests; Chromium responsive browser UAT.
- Refund workflow: supplier finance can create refund requests only for resolved support cases explicitly marked REFUND; amount is capped at paid invoice allocations less active/refunded requests and approved credit notes. Requests are idempotent and tenant-scoped, with audited REQUESTED → APPROVED → PROCESSING → REFUNDED/FAILED transitions, mandatory settlement reference/failure reason, and customer refund history/notifications on web and mobile. Manual recording only: no Razorpay/bank API is connected, so a REFUNDED status requires staff to enter an externally confirmed reference.
- Latest quality gate 45887541891 passed 4/4 jobs (API/Web, PostgreSQL, Expo Mobile, Chromium) after correcting the admin-insights test to respect the 12-event recent-feed limit. The POD audit itself is independently asserted against PostgreSQL event_log.
- Recurring-order workflow was repaired to run without a nonexistent npm lockfile and to avoid failing scheduled runs while production secrets are absent. Scheduled generation remains inactive until FRESHPREP_DATABASE_URL and FRESHPREP_PRODUCER_ORG_ID are configured; a manual run without those secrets fails clearly.

## Completion sequence

### P0 — finish the physical order-to-delivery journey
1. Reconcile the secure web cutter board with the required daily all-slot item totals and slot-wise breakdown.
2. Complete batch input/output/waste reconciliation and stock movement checks.
3. Complete QC failure quarantine, approved rework/retest and rejection handling.
4. Finish per-order and partial packing, pack-unit traceability and label print/scan integration.
5. Finish route manifests, failed/partial delivery, shortage handling, returns and customer-facing POD.
6. Run two-customer, multi-role and physical floor UAT with actual product, weight and location evidence.

### P1 — customer, account and recurrence reliability
1. Add order detail, reorder, cancellation/exception approval and customer tracking.
2. Add invitation, password recovery, MFA and account deactivation with secure token lifecycle.
3. Configure the recurring workflow secrets and observe scheduled runs before every relevant cutoff. Add alerting/escalation for blocked occurrences.
4. Verify blackout dates, holidays, pause/resume/skip and parallel scheduler retries against real PostgreSQL.

### P1 — commercial and finance modules
1. Implement effective-dated customer contract prices and quote approvals.
2. Implement offers/coupons with quotas, eligibility, stacking rules and concurrency-safe redemption.
3. Implement immutable loyalty ledger with earn, redeem, expiry, reversal and authorised adjustment.
4. Implement invoices, GST configuration, credit notes, receipts, payment allocations and receivables aging only after business/accounting policy approval.

### P1 — engagement, support and operations
1. Complete notification preferences, consent and in-app/email delivery status.
2. Add support cases, complaints, shortage/substitution approval, returns and traceable financial correction.
3. Add supplier quality, cold-chain/temperature records, recall queries and operational reports.
4. Add audit export, retention, structured monitoring and recovery procedures.

## Release gates

- Staging website/API/database configured with HTTPS, exact CORS, managed secrets and real role accounts.
- Migration rehearsal and verified backup/restore.
- Signed Android APK built and tested on physical Android devices; iOS remains a separate release decision.
- Desktop/tablet/mobile visual and accessibility acceptance.
- Real cut-specific photographs, approved price list, service zones, packaging, cut tolerances, hygiene/expiry rules and commercial terms signed off.
- No P0/P1 security or data-integrity defect; 98%+ agreed acceptance scenarios passing.
- Customer UAT sign-off and pilot operational metrics accepted.

## Business decisions still required

The BRD v3 still requires confirmation of launch service zones, cut-size tolerances, prices/effective dates, minimum quantities, substitutions, GST/billing, credit limits/terms, delivery charges, recurrence notice period, holidays/blackouts, promotion stacking, loyalty earn/redemption/expiry and return/dispute timelines. These cannot be safely invented in code.


## Security hardening and latest verified quality gate (5 December 2026)

Security review: [SECURITY_REVIEW.md](./SECURITY_REVIEW.md). The 5 December hardening batch added exact HTTPS-only production CORS origin validation, rejected wildcard/path/credential origins, capped request bodies at 1 MiB, added server-generated correlation IDs, and replaced raw exception logging in all 15 API subrouters with safe structured metadata. Regression tests cover the new controls and ensure exception messages/SQL are not logged.

BuildPro-aligned controls still outstanding in FreshPrep are explicitly tracked: MFA/OTP, invitation and password recovery/change, refresh-token/session inventory, shared client/IP rate limiting, complete security audit events, SCA/SAST/secret scanning, independent penetration testing and verified infrastructure controls.

Latest UAT Quality Gate run [#390](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47535188205) passed all four jobs: API/Web, PostgreSQL integration, Expo mobile and Chromium browser UAT. Test/coverage measurements from this run:

| Area | Test files | Tests passed | Tests skipped | Statements | Branches | Functions | Lines |
|---|---:|---:|---:|---:|---:|---:|---:|
| API | 31 passed, 1 skipped | 160 | 17 | 50.47% | 66.76% | 68.53% | 50.47% |
| Web | 22 passed | 55 | 0 | 61.61% | 72.78% | 26.46% | 61.61% |
| Mobile | 8 passed | 48 | 0 | 28.24% | 90.99% | 85.71% | 28.24% |

Coverage is measured automated-code coverage, not BRD requirement completion. In particular, mobile line coverage and web function coverage remain low; do not infer 98% product completion from a green CI run. The overall BRD estimate above remains the historical 24 November estimate until a fresh requirement-by-requirement traceability review is completed.


---

## Current baseline reconciliation — 5 December 2026

**Main baseline:** `c83eea8191c658820733cade36713b3d0e41c315`  
**Code quality evidence:** [UAT Quality Gate #390](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47535188205), 4/4 jobs passed. Documentation follow-up [#391](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47535372945), 4/4 jobs passed.

### Measured test baseline

| Area | Tests passed | Skipped | Line coverage | Branch coverage | Function coverage |
|---|---:|---:|---:|---:|---:|
| API | 160 | 17 | 50.47% | 66.76% | 68.53% |
| Web | 55 | 0 | 61.61% | 72.78% | 26.46% |
| Mobile | 48 | 0 | 28.24% | 90.99% | 85.71% |

The test counts and coverage above are from the last fully verified code run on main. Do not treat them as the result of the security branch. Coverage is not BRD requirement completion.

### Requirements areas with implementation evidence

The repository contains implementation and automated evidence for the following major workflow areas: multi-tenant accounts and role-based access; catalogue variants and contract pricing; customer checkout and order detail; recurring schedules and occurrence generation; procurement, raw lots, production, yield reconciliation, QC/rework, packing and traceability; dispatch and delivery exceptions; support cases and replacement fulfilment; provisional finance invoices, receipts, allocations, credit notes and manually recorded refunds; approved offers and loyalty ledger; in-app notification inbox/preferences; staff workboards and customer web/mobile workflows.

This is a capability inventory, not a claim that every BRD acceptance criterion in these modules is complete. Exact field-level, exception, accessibility and physical-operation acceptance still requires traceability and UAT.

### Known requirement and release gaps

- Account lifecycle: MFA, password reset/change, invitation, refresh-token rotation, session inventory and admin revoke-all.
- Security assurance: shared IP abuse controls, complete security audit events, dependency/static/secret scanning, independent penetration testing and verified production infrastructure controls.
- Customer communications: email, SMS and push delivery providers are not connected.
- Finance: GST/tax invoice configuration and real payment/refund settlement integrations are not approved/connected.
- Operations: cold-chain/temperature evidence, physical label scanning/printing, supplier quality and full recall UAT require further work.
- Reliability: live recurring scheduler secrets/execution, blocked-occurrence alerting, backup/restore and rollback rehearsal need operational evidence.
- Mobile: secure storage, signed Android release and physical device testing are outstanding.
- Business approvals: real price book, zones, cut-size tolerance, packaging, substitution/return policies, credit terms and tax rules remain to be signed off.

### Security branch follow-up (pending merge)

PR [#2 — Security hardening](https://github.com/bv-prasanna/cut-vegetables/pull/2) adds trusted-proxy-aware client IP resolution, PostgreSQL-backed IP login throttling, tests, dependency audit, Gitleaks and Semgrep gates. The first audit run detected vulnerable dependency trees; root dependency upgrades were applied, and mobile transitive dependency overrides are under verification. The PR is not complete until the latest run passes all jobs and findings are triaged.

### 98% acceptance measurement rule

A defensible 98% score must be calculated from an approved, versioned requirement-to-evidence matrix:
1. Assign each BRD/SRS requirement a stable ID and measurable acceptance criteria.
2. Link every criterion to implementation route/screen/schema and automated test(s).
3. Record automated test result, manual UAT evidence, owner and business sign-off.
4. Count only accepted criteria as complete; mark blocked/pending/partial explicitly.
5. Exclude unapproved commercial policy and unverified infrastructure from completed scope.
6. Recalculate after each release candidate; do not infer a score from test coverage, commit count or green CI.

**Current honest status:** feature breadth is substantial, but a verified numeric percentage against all BRD v3 criteria has not yet been established. FreshPrep remains a private staging candidate, not a production-approved service.


### Latest security work batch — PR #2 (not merged)

The security branch now includes:
- Trusted-proxy-aware client IP resolution and PostgreSQL-backed 20/minute IP throttling.
- Session inventory, individual revocation, revoke-others and Super Admin organisation-wide revocation.
- Append-only security audit ledger with hashed IP/user-agent metadata, login/session/MFA/password events and Super Admin organisation-scoped search.
- TOTP MFA with protected management routes, replay prevention, five-minute challenges, hashed one-time recovery codes and recovery-code regeneration.
- Web and mobile MFA login challenge UX. Mobile access tokens remain memory-only.
- Re-authenticated password change and other-session revocation.
- Dual-key MFA encryption-key rotation command, audit event and operator runbook.
- npm audit, Gitleaks and Semgrep security gates.

Latest full CI [run #457](https://github.com/bv-prasanna/cut-vegetables/actions/runs/47552524125) passed 7/7 jobs. The code remains on PR #2 and is not active on `main`.

### Remaining security and production blockers

- Password reset and invitation APIs are now implemented on PR #2. Remaining: Resend API key and verified sender/domain, HTTPS app URL, web reset/accept screens, real email delivery validation, refresh-token rotation and production security assurance.
- Refresh-token rotation/reuse detection remains open; mobile uses short-lived memory-only access tokens pending an approved persistent-session design.
- Audit retention, alerting and expanded role-change/privileged finance events remain open.
- Independent penetration test, proxy/TLS/database network verification, backup/restore, monitoring, rollback and incident response evidence remain required.
- Stage `MFA_ENFORCE_ROLES` only after all privileged accounts have enrolled and recovery policy is approved.

The 98% score is still **not verified**: it must be calculated from the approved BRD/SRS v3 requirement-to-evidence matrix, not inferred from passing CI or test coverage.


### Account lifecycle API work — PR #2 follow-up

- `0026_account_lifecycle.sql`: reset token inventory, organisation invitation inventory and email verification timestamp.
- Resend adapter requires `RESEND_API_KEY`, `EMAIL_FROM`, `PUBLIC_APP_URL`; missing configuration disables delivery safely.
- Reset API: generic response, 30-minute digest-only one-time token, per-account request cap, atomic password update and revocation of all sessions/MFA challenges.
- Invitation API: tenant-bound 48-hour digest-only token, allow-listed roles, ADMIN/SUPERADMIN grant restrictions, revocation/listing and one-time acceptance; new users set a 12+ character password.
- PostgreSQL CI tests cover token replay, session revocation, role escalation and tenant denial. This code passed full quality gate #467 (7/7) and remains on PR #2. Web reset/accept screens and live provider verification remain open.


### Privileged account-role audit follow-up — PR #2

Added `PATCH /v1/admin/staff/:userId/roles`, transactional USER_ROLE_CHANGED audit, transactional staff/customer creation audit, role-grant allow-list, no self-role change and last-active-Super-Admin protection. Migration `0027_security_audit_role_changes.sql` and PostgreSQL negative tests are included. Full CI for this code batch is pending; no 98% completion claim is made.


### Account lifecycle UX verification

Password reset and invitation web flows plus staff invitation/revocation UI are implemented. UAT quality gate #475 passed 7/7 on commit e23ee1edd3b72d79be888fc2c854f0ffaad1442a. Live email provider validation and manual acceptance remain open; overall 98% is not yet established.


### Team Management role editor

Invitation create/list/revoke and staff role editing are implemented with tenant scope, role grant restrictions and transactional audit. UAT quality gate #477 passed 7/7. Remaining permission/IDOR criteria and privileged finance audit coverage still need closure; overall 98% is not established.


### Privileged finance audit controls

Added transactional security audit events for invoice creation, payment receipt, credit-note drafting/approval and refund request/status changes; migration 0028 and PostgreSQL assertions cover the six event types. UAT quality gate #479 passed 7/7. GST, payment settlement/reconciliation and finance policy approvals remain partial; 98% is not established.
