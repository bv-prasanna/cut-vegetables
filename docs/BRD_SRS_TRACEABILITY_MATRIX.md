# FreshPrep BRD v3 / SRS v3 requirement-to-evidence matrix

**Baseline:** docs/BRD_v3.md and docs/SRS_v3.md (v3, 24 October 2026)  
**Branch reviewed:** security/account-lifecycle-hardening  
**Latest security CI:** UAT Quality Gate #467, 7/7 jobs passed at commit 48efa4c6375ebc9a0ba92550e1cd87fd1405fd06.

## Scoring rules

- Each row is a requirement group, not an atomic acceptance criterion. Decompose groups before calculating a percentage.
- **Implemented** means code and automated evidence exist for the stated scope; it does not imply all edge cases or operational sign-off.
- **Partial** means a working foundation exists but behaviours, integrations, UX or UAT remain.
- **Pending approval** means a business/accounting/operational decision is not signed off.
- **Not verified** means repository evidence cannot prove live deployment, physical operations or customer acceptance.
- Never infer 98% from CI pass rate, code volume, module breadth or test coverage.

## BRD v3 traceability

| ID | Requirement group | Implementation evidence | Test / acceptance evidence | Status | Remaining work |
|---|---|---|---|---|---|
| BRD-01 | Multi-tenant organisations, customer companies, kitchens and memberships | db/migrations/0001_core.sql; apps/api/src/production-app.ts; apps/api/src/admin-routes.ts | PostgreSQL integration; role and tenant denial scenarios | Partial | Full customer account/address/billing lifecycle; exhaustive cross-tenant IDOR matrix |
| BRD-02 | Server-enforced roles and separation of duties | apps/api/src/authorization.ts; admin, operations and finance route guards; PATCH /v1/admin/staff/:userId/roles | production-auth.test.ts; PostgreSQL role-change audit/escalation/tenant tests | Partial | Map every permission to every API action; independent approval/separation-of-duties review; all resource-ID denial tests |
| BRD-03 | Vegetable/preparation/size catalogue and sellable variants | apps/api/src/catalog-admin.ts; db/migrations/0001_core.sql | Catalogue API and Chromium browser flows | Partial | Actual approved cut photos, measurement axes/tolerances, effective-dated price history, substitution and eligibility UAT |
| BRD-04 | Customer browse, product detail, cart, slot selection and order confirmation | apps/web/src/CustomerOrderPortal.tsx; apps/api/src/production-app.ts | Chromium checkout/order flows; PostgreSQL lifecycle/idempotency tests | Partial | Full account/kitchen/address UX, alternative-slot UX, order detail/reorder/cancel and customer UAT |
| BRD-05 | Price/discount snapshot and order integrity | apps/api/src/commercial-pricing.ts; production-app.ts | PostgreSQL price, coupon and idempotency tests | Partial | Effective-date precedence, tax/fee snapshot, policy sign-off and concurrency/property tests |
| BRD-06 | Daily/weekly standing orders, pause/resume/skip and exceptions | apps/api/src/recurrence-routes.ts; generate-recurring.ts | PostgreSQL recurrence tests; scheduled workflow exists | Partial | Configure and observe live scheduler secrets, holiday/blackout policy, blocked-occurrence alerts and production retry proof |
| BRD-07 | Delivery slots, cutoff, zone, capacity and blackout rules | apps/api/src/scheduling.ts; production-app.ts | Cutoff/boundary and capacity integration tests | Partial | Weight/route capacity, service-area admin, holiday calendar, overlap prevention and live timezone acceptance |
| BRD-08 | Hero slider, announcements and audience scheduling | apps/api/src/marketing-routes.ts; apps/web/src/SecureMarketingAdmin.tsx | API and Chromium marketing flows | Partial | Full segment targeting, approval/publish separation, accessibility and mobile content sign-off |
| BRD-09 | Coupon/offer eligibility, quotas, stacking and reversals | apps/api/src/offer-routes.ts; commercial-routes.ts | PostgreSQL quota/locking tests; web/mobile checkout | Partial | Item/volume/first-order/targeted variants, credit/contract restrictions and approved stacking matrix |
| BRD-10 | Loyalty earning, redemption, expiry, reversal and adjustments | apps/api/src/loyalty-routes.ts; migration 0015_offers_loyalty.sql | PostgreSQL earn/redeem/reversal tests; web/mobile wallet | Partial | Legacy ledger conversion, expiry/breakage policy, excluded SKUs/contracts and finance approval |
| BRD-11 | Notifications and consent/preferences | apps/api/src/notification-routes.ts; notification-service.ts | API tests and web/mobile inbox | Partial | Email delivery, SMS/push providers, consent capture, delivery status/retry and unsubscribe |
| BRD-12 | Procurement, supplier, purchase orders, receiving and raw lots | apps/api/src/ops-routes.ts; procurement/lot migrations | PostgreSQL receiving/traceability tests; web/mobile operator flows | Partial | Supplier grade/cost master, receipt reconciliation, supplier quality scoring, stock counts and floor UAT |
| BRD-13 | Production planning, work orders, cutting, input/output/waste and yield | ops-routes.ts; production summary and yield reconciliation | PostgreSQL multi-slot demand/yield tests; production board UAT | Partial | Physical weighing, staffing/allocation, downtime and actual yield pilot |
| BRD-14 | QC, hygiene/temperature, quarantine, rework and disposition | ops-routes.ts | PostgreSQL QC/rework tests | Partial | Calibrated checks, temperature capture, quarantine/rejection SOP and physical hygiene acceptance |
| BRD-15 | Packing, pack weights, labels, expiry and lot traceability | Operations routes and pack-unit schema | PostgreSQL packing/traceability tests | Partial | Label print/scan, expiry/handling policy, partial packing and pack-level UAT |
| BRD-16 | Dispatch, routes, driver assignment, POD, shortage and returns | apps/api/src/delivery-exception-routes.ts; operations routes | PostgreSQL delivery-attempt tests; web/mobile driver flows | Partial | Route optimisation, physical scanning/GPS, partial resupply, return pickup and customer sign-off |
| BRD-17 | Invoices, receipts, allocations, credit notes, refunds and receivables | apps/api/src/finance-routes.ts; refund-routes.ts | PostgreSQL finance lifecycle tests; finance web UI | Partial | GST/tax invoice approval, gateway/bank integration, automated refund settlement, aging/reconciliation |
| BRD-18 | Reporting by customer, item, slot, yield, wastage, margin, aging and quality | apps/api/src/admin-routes.ts; apps/web/src/AdminInsights.tsx | API/browser dashboard tests | Partial | Full report inventory, exports, reconciliation, filters and signed acceptance |
| BRD-19 | Raw-lot-to-batch-to-customer recall traceability | Lot/batch/pack/order/delivery linkage in operations routes | PostgreSQL traceability integration tests | Partial | Recall query/report, affected-customer list, mock recall drill and retention |
| BRD-20 | Operational exception dashboards and audit history | Ops/support/finance/security audit routes | PostgreSQL lifecycle and audit tests | Partial | SLA escalation, alerting, role/price/cutoff/finance audit coverage, export and retention |
| BRD-21 | Go-live outcomes and pilot metrics | Dashboard and operational event data | No production pilot evidence attached | Not verified | Signed pilot targets for OTIF, order accuracy, yield, complaint rate, margin and receivables aging |
| BRD-22 | Commercial policy approvals | BRD section 12 | No signed approval register attached | Pending approval | Zones, price book, cut tolerance, minimums, substitutions, GST, credit, delivery, holidays, offers, loyalty and returns |

## SRS v3 traceability

| ID | Requirement group | Implementation evidence | Test / validation evidence | Status | Remaining work |
|---|---|---|---|---|---|
| SRS-01 | TypeScript/Hono/React/Vite/Expo/PostgreSQL and Asia/Kolkata time | apps/api, apps/web, apps/mobile; migration runner and scheduling utilities | API/web/mobile typechecks; PostgreSQL migration CI | Partial | Reconcile proposed package structure/OpenAPI; test every business-date conversion and Asia/Kolkata boundary |
| SRS-02 | Logical schema, tenant identity, indexes and constraints | db/migrations/0001_core.sql through 0026_account_lifecycle.sql | PostgreSQL migration/bootstrap/lifecycle job | Partial | Diff every logical entity against SRS; identify missing address/zone/image/returns entities and retention design |
| SRS-03 | Variant model, size validation, images and pricing | Catalog routes and product variant schema | Catalogue API and browser tests | Partial | Axis semantics, tolerance validation, image ordering and approved photos/prices |
| SRS-04 | Slot cutoff algorithm, timezone, capacity and reservation | apps/api/src/scheduling.ts; order transaction | Boundary, cutoff, capacity and duplicate reservation tests | Partial | Holiday/overlap/resource capacity and staging timezone tests |
| SRS-05 | Retry-safe recurrence engine and blocked occurrences | Recurrence routes and generator | PostgreSQL recurrence integration | Partial | Live scheduler, alert escalation and complete exception/amendment rules |
| SRS-06 | Authenticated APIs, ownership, permission checks, validation and idempotency | Production auth middleware and domain route factories | API negative tests and PostgreSQL tenant/security tests | Partial | OpenAPI, endpoint inventory, full IDOR matrix, all monetary mutation idempotency and audit completeness |
| SRS-07 | Customer screen requirements | CustomerOrderPortal, NotificationCenter, SecuritySettings, SecureApp | Chromium browser UAT; Expo unit/typecheck | Partial | Password reset/invitation pages, profile/address/support completeness, accessibility and physical-device UAT |
| SRS-08 | Admin/operator screen requirements | SecurePortal, operations, marketing, finance, offers and insights screens | Chromium browser UAT and Expo checks | Partial | Role/audit UI, complete CRUD, exports and responsive acceptance |
| SRS-09 | Core order, recurrence, campaign and QC workflows | Order, recurrence, marketing, operations and QC route modules | PostgreSQL lifecycle and Chromium flows | Partial | All SRS branches, retries, compensation and exception handling in staging |
| SRS-10 | Permission model and separation of duties | apps/api/src/authorization.ts and route guards | Auth negative tests and role-denial scenarios | Partial | Permission-by-action matrix and role-escalation prevention across every user-management endpoint |
| SRS-11 | Price/promotion/loyalty invariants and stock movements | Commercial, offers, loyalty and operations modules | PostgreSQL integrity, replay, quota and reconciliation tests | Partial | Complete immutable stock ledger, refund/return mapping and audit of privileged financial changes |
| SRS-12 | Unit, integration, property, concurrency, security and E2E tests | API/web/mobile suites and CI workflow | Latest security gate #467 passed 7/7 | Partial | Criterion-level coverage/concurrency matrix, skipped-test disposition, manual UAT artifacts and owner sign-off |
| SRS-13 | Quality gates, migration rehearsal, secrets, rate limits, logs, backup and rollback | CI typecheck/tests/build, npm audit, Gitleaks, Semgrep; safe logging/throttling | Run #467 7/7; no live infrastructure evidence attached | Partial | Deterministic lockfiles, secret-manager validation, backup/restore, rollback, monitoring, network checks and incident exercise |

## Security/account lifecycle evidence on PR #2

- Password-reset request/completion APIs: generic responses, random 256-bit token, SHA-256 digest at rest, 30-minute expiry, per-account and trusted-proxy-aware IP throttling, atomic one-time consume, password update and all-session/MFA-challenge revocation.
- Invitation create/list/revoke/accept APIs: tenant-bound 48-hour token, digest-only storage, role allow-list, inviter authorization revalidation and one-time acceptance.
- Resend adapter requires RESEND_API_KEY, verified EMAIL_FROM and PUBLIC_APP_URL; production links require HTTPS. Browser pages and real sender verification remain open.
- MFA/TOTP, session inventory/revocation, audit search, password change, IP throttling, MFA encryption-key rotation and dependency/secret/static scans are implemented on the unmerged security branch.

## Current completion conclusion

A verified 98% score is **not established** by this matrix. These rows are requirement groups; each must be decomposed into atomic criteria and mapped to exact route/screen/schema, test name/result, manual UAT artifact, owner and approval. Multiple rows remain partial or pending policy approval, and production infrastructure/pilot evidence is unavailable. Keep the product at **private staging candidate / not production approved**.

## Next work sequence

1. Decompose BRD-01…22 and SRS-01…13 into atomic acceptance criteria and add stable criterion IDs.
2. Close account-lifecycle browser UI and verify Resend in staging.
3. Finish API permission/IDOR and privileged audit-event coverage.
4. Resolve the mobile persistent-session decision before adding refresh-token rotation or secure token persistence.
5. Complete business policy approvals, finance/GST/payment integration and operational floor UAT.
6. Verify infrastructure, backup/restore, monitoring, rollback and independent penetration test.


### Latest privileged-role follow-up (pending CI)

Migration 0027 and API code add role-change audit events, tenant-scoped role replacement, restricted role grants, no self-role change and last-Super-Admin protection. Staff/customer account creation and role changes write the security audit row in the same transaction. PostgreSQL integration coverage was added; the next CI run is the acceptance gate.


### Latest account lifecycle verification

The reset/accept pages and staff invitation/revocation UI are implemented. UAT quality gate #475 passed 7/7 on commit e23ee1edd3b72d79be888fc2c854f0ffaad1442a. This verifies automated build and browser flows, not live Resend delivery, business UAT or overall 98% completion.


### Latest Team Management role-editor evidence

The Team Management screen now supports invitation creation, listing, revocation and staff role editing. Role edits are organisation-scoped, audited transactionally and guarded against self-role changes and protected Super Admin accounts. UAT quality gate #477 passed 7/7 on commit 4d844bfeed383e526d572d403a25455501c7ab52. The permission group remains partial until the complete action/resource IDOR matrix and business separation-of-duties sign-off are completed.


### Privileged finance audit evidence

Migration `0028_security_audit_finance.sql` and finance/refund route updates add transactional audit events for invoice preparation, payment receipts, credit-note drafting/approval, refund requests and refund status changes. The PostgreSQL integration test verifies all six event categories; UAT quality gate #479 passed 7/7 on commit d0d1dcc300b4ce7d8c8638c5e2291fd376526bb8. BRD-17 remains partial pending GST policy, bank/gateway reconciliation, finance approvals and complete manual accounting UAT.
