# FreshPrep — JWT authentication, Super Admin bootstrap & zero-cost-first deployment

## 1. What is now implemented

- PostgreSQL-backed, signed **HS256 JWT** access tokens (15-minute lifetime), validated with `jose` and an explicitly configured `JWT_SECRET` of at least 32 random bytes.
- Each token contains `sub`, `org`, `jti`, `iss`, `aud`, `iat`, `nbf`, `exp`; organization membership and active roles are rechecked from PostgreSQL for **every** protected request. The bearer token itself cannot confer a role.
- The database stores only the SHA-256 digest of `jti`, not raw bearer tokens; logout revokes that session immediately. Expires after 15 minutes; user signs in again; refresh tokens are **not** implemented.
- Database-backed login throttling: after eight unsuccessful attempts in a 15-minute window, the corresponding email/organization pair is blocked for 15 minutes. A successful login resets failed attempts.
- One-time CLI Super Admin bootstrap: password hashed with salted scrypt; advisory transaction lock serializes concurrent bootstrap attempts; refuses an existing SUPERADMIN globally. **No HTTP bootstrap endpoint.**
- Permission-checked REST endpoints to create staff accounts, assign permitted roles, onboard customer kitchens and review organisation-scoped metrics.
- Secure web sign-in portal with JWT kept **in memory only** (not localStorage), and role-specific operational workspaces with selection-driven write actions for procurement, production, QC, packing, dispatch and driver POD.
- Published frontend defaults to blocking the old unauthenticated `/dev/*` screens. The demo API remains loopback-only and must NOT be hosted on Render/Cloudflare.
- Authenticated operational state transitions now have web and mobile selection-based action forms; physical scanning, floor workflows and customer UAT remain pending.

## 2. Recommended pilot architecture (no required monthly subscription)

```
User browser / Android
    |
    | HTTPS
    v
Cloudflare Pages (React/Vite static UI)
    |
    | HTTPS + JWT Authorization header
    v
Render free Node.js web service (Hono API / PostgreSQL)
    |
    | TLS PostgreSQL connection
    v
Neon Free Postgres (migrations 0001..0008)

Local Windows developer machine:
    migration CLI and one-time Super Admin bootstrap
```

Use **Cloudflare Pages** for the Vite site, **Render free Web Service** for the Node/TS API, **Neon Free** for the persistent database. Do not use Render's 30-day ephemeral Free PostgreSQL as your permanent data store; current free offerings/limits can change. Render free Node services spin down after ~15 minutes idle and can cold-start slowly. This is suitable for **staging/pilot**, not an SLA-backed business launch. Cloudflare Workers + Hyperdrive is a future option but this Node server has not been ported to Workers runtime.

## 3. First local backend setup (PowerShell)

Use Node 22+. Pull the branch:

```powershell
cd C:\Projects\cut-vegetables
git checkout feat/typescript-platform-foundation
git pull origin feat/typescript-platform-foundation
npm install
npm run typecheck
npm test
npm run web:test
npm run web:build
```

Create Neon Postgres through the provider dashboard and copy its **pooled/unpooled TLS DATABASE_URL** (for CLI migrations choose the appropriate direct connection if required). Keep database URLs and passwords in local environment settings/secrets — never commit them or paste them into chat/logs.

Generate a **48-byte secret** using PowerShell:

```powershell
$bytes = New-Object byte[] 48
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$rng.Dispose()
$env:JWT_SECRET = [Convert]::ToBase64String($bytes)
```

Set `DATABASE_URL`, `ALLOWED_ORIGINS`, and the one-time bootstrap variables in your local shell:

```powershell
$env:DATABASE_URL = 'postgresql://...'
$env:ALLOWED_ORIGINS = 'http://127.0.0.1:5173,http://localhost:5173'
$env:BOOTSTRAP_ORG = 'FreshPrep Veggies'
$env:BOOTSTRAP_EMAIL = 'your-superadmin-email@your-domain.com'
$env:BOOTSTRAP_PASSWORD = 'a-unique-strong-secret-password'
npm run db:migrate --workspace @freshprep/api
npm run db:bootstrap --workspace @freshprep/api
```

Save the printed `organizationId`; login uses email + password + this organisation UUID. **Immediately clear** the CLI-only variables when finished:

```powershell
Remove-Item Env:BOOTSTRAP_PASSWORD,Env:BOOTSTRAP_EMAIL,Env:BOOTSTRAP_ORG
```

If a Super Admin already exists, the bootstrap command rejects subsequent executions. It must not be enabled as a public HTTP endpoint. For local development start the real API:

```powershell
npm run dev:pg --workspace @freshprep/api
```

Port 3001 by default. Test manually:

```powershell
$body = @{email='your-superadmin-email@your-domain.com';password='your-password';organizationId='your-printed-uuid'} | ConvertTo-Json
$auth = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3001/auth/login -ContentType application/json -Body $body
$auth.tokenType
Invoke-RestMethod -Uri http://127.0.0.1:3001/v1/me -Headers @{ Authorization = 'Bearer ' + $auth.accessToken }
```

For web local testing with secure API, build the secure portal using the correct `VITE_API_BASE_URL` environment variable, or configure the Vite proxy to target port 3001 instead of the port 3000 demo API.

## 4. Deploy the Node API to Render free

Use `render.yaml` in the repository or configure a Web Service manually:
- Repository `bv-prasanna/cut-vegetables`, branch `feat/typescript-platform-foundation`.
- Root: repository root.
- Build: `npm install --include=dev --no-audit --no-fund && npm run typecheck`.
- Start: `npm run api:prod`.
- Health: `/health`.
- Environment: `NODE_ENV=production`, `HOST=0.0.0.0`, `DATABASE_URL=<Neon TLS URL>`, `JWT_SECRET=<generated secret>`, `ALLOWED_ORIGINS=https://<your-pages-project>.pages.dev`.

**Never** store BOOTSTRAP_PASSWORD on the deployed service. Run migrations and CLI bootstrap from your trusted local machine. Use Render **Secret / Environment** controls for private values. This repository change does **not** create resources in your Render or Neon account.

After deployment, check HTTPS `/health`, POST `/auth/login`, GET `/v1/me` with Bearer and GET `/v1/admin/overview` as SUPERADMIN. Check a revoked token fails. Explicitly verify that `/dev/admin/dashboard` and the local seed endpoints are NOT reachable.

## 5. Deploy React site to Cloudflare Pages

- Connect the same repository to Cloudflare Pages.
- Branch: preview on `feat/typescript-platform-foundation`, production branch later when verified.
- **Root directory:** repository root.
- Build: `npm install --include=dev --no-audit --no-fund && npm run web:build`.
- Output directory: `apps/web/dist`.
- Build environment: `VITE_API_BASE_URL=https://your-actual-render-service.onrender.com`; `VITE_ENABLE_DEMO=false`; Node 22.
- In Render's `ALLOWED_ORIGINS`, include exactly the real HTTPS origin of the Pages deployment, plus your custom domain if any. Do not use wildcard CORS.
- The public homepage remains visible; “Sign in / Get Started” opens a JWT sign-in form. Unprotected demo staff screens are hidden in published builds.

`VITE_API_BASE_URL` is a **public** address, not a secret. JWT_SECRET, BOOTSTRAP_PASSWORD and DATABASE_URL must **never** be prefixed with `VITE_` or committed.

## 6. Security hardening and account lifecycle status

See [SECURITY_REVIEW.md](./SECURITY_REVIEW.md) for the control register and BuildPro comparison. Production API now validates exact HTTPS CORS origins, limits request bodies to 1 MiB, emits server-generated correlation IDs and returns generic internal errors. The UAT Quality Gate must pass after these changes.

Still outstanding before broad customer rollout: MFA, invitations, password recovery/change, refresh/session inventory, complete security audit events, and independent penetration testing. A branch implementation adds database-backed client-IP login throttling (20 attempts/minute) and CI dependency, secret and TypeScript static-analysis gates; these controls are not active on main until the PR is merged and its CI passes. FreshPrep intentionally does not accept wildcard CORS origins in production. The API uses bearer tokens rather than cookie sessions; do not move access tokens into cookies without a separate CSRF design.

## 7. Security/UAT blockers before public launch

- Tests and production runtime **have not yet been executed in a connected deployment**. Measure passing backend, web, mobile and database integration tests and coverage before launch.
- Secure web and mobile operational writes are now integrated with authenticated APIs and selector choices; QR scanning, physical label printing, exception recovery and full floor UAT remain open.
- New account bootstrap is one-time and currently does not implement password reset, MFA, refresh-token rotation or account invitation email. Add before customer rollout.
- Main currently has database-backed email/organisation lockout. The security branch adds a second database-backed client-IP threshold of 20 attempts/minute. Set `TRUSTED_PROXY_IPS` to exact comma-separated proxy peer IPs only when a proxy is used; the proxy must append observed client addresses. Arbitrary forwarded headers are ignored. Verify the actual hosting topology before enabling this setting.
- Passwords entered in web admin are sent over HTTPS to the API (never over HTTP in production); handle issuance via secure channels.
- Expo mobile now uses secure JWT login and role-specific task/action screens. A signed APK and physical Android verification are still required before field operation.
- Recurrence materialization is implemented and a best-effort GitHub Actions schedule is present, but repository secrets and scheduled execution have not been verified. Finance/invoice/payment workflows remain incomplete.
- The sample products have illustrative images/prices only.

The platform should be treated as a **private pilot/staging environment**, not production-ready until these blockers are closed.


## 8. Trusted proxy and client-IP throttling configuration

The security hardening branch resolves the socket peer address first. It only considers `X-Forwarded-For` when that peer matches an exact IP in `TRUSTED_PROXY_IPS`. The forwarded chain is walked right-to-left, skipping configured trusted proxies; malformed chains fall back to the socket peer. This is designed for a controlled proxy chain, not arbitrary client-supplied headers.

- Directly exposed API: leave `TRUSTED_PROXY_IPS` unset; the socket peer is used.
- Behind a reverse proxy: configure only the exact proxy peer IP(s), and configure the proxy to append the address it observed. Do not use broad CIDRs or trust all proxies.
- If the hosting platform uses dynamic proxy addresses, do not guess an allow-list. Confirm its documented forwarding contract and use a network-level trusted-proxy configuration before relying on IP-based throttling.
- Client-IP login attempts are counted in the existing PostgreSQL auth-attempt table, with a target of 20 attempts per minute per resolved IP. Existing email/organisation lockout remains active independently.
- Verify this behaviour in the actual deployed Node adapter; local in-memory `app.request` tests do not supply a real TCP socket peer.


## Session inventory and revocation endpoints (security PR #2; not merged)

- `GET /v1/sessions`: lists up to 50 sessions belonging to the authenticated user and organisation; token hashes and bearer tokens are never returned.
- `DELETE /v1/sessions/:sessionId`: revokes only a session owned by the authenticated user in the active organisation.
- `POST /v1/sessions/revoke-others`: revokes all other active sessions for the authenticated user in the active organisation.
- `POST /v1/admin/sessions/revoke-all`: Super Admin only; revokes active sessions in the current organisation.
- `GET /v1/admin/security-events`: Super Admin only; organisation-scoped audit search with bounded filters and keyset pagination.
- `POST /v1/me/password`: current-password re-authentication, password update and revocation of other user sessions.
- Protected requests revalidate active user, membership and session state against PostgreSQL. Revoked sessions fail closed.

Security audit records include login outcomes, session lifecycle, MFA and password events. IP and user-agent metadata are SHA-256 hashed. The audit table rejects UPDATE and DELETE through a database trigger. Deploy migrations before application code.


## TOTP MFA configuration (security PR #2; not merged)

Required when enrolling users:
- Set `MFA_ENCRYPTION_KEY` to at least 32 cryptographically random bytes (recommended: 64 hex characters). Never commit it to Git or expose it to the browser.
- The API stores AES-256-GCM encrypted TOTP seeds and SHA-256 hashes of one-time recovery codes. New recovery codes are returned once only.
- MFA management endpoints (`/v1/mfa/status`, `/enrol`, `/confirm`, `/disable`, `/recovery-codes/regenerate`) require an authenticated session and password/second-factor step-up where applicable.
- Login with MFA enabled returns HTTP 202 and a five-minute challenge token; complete it at `POST /auth/mfa/verify` with a TOTP or unused recovery code. Web and mobile clients handle this challenge.
- `POST /v1/mfa/recovery-codes/regenerate` requires the current password and a valid TOTP or unused recovery code, invalidates all previous recovery codes, and returns the new set once.
- Set `MFA_ENFORCE_ROLES=SUPERADMIN,ADMIN` only after all privileged accounts have enrolled and login UX has been verified. Enrolled users are always challenged even when role enforcement is unset.
- For key rotation, set the new `MFA_ENCRYPTION_KEY` and old `MFA_ENCRYPTION_KEY_PREVIOUS`, then run `CONFIRM_MFA_KEY_ROTATION=YES npm run mfa:key-rotate --workspace @freshprep/api`. The command atomically re-encrypts all MFA seeds and records an audit event. Remove the previous key only after verification. Follow [MFA_KEY_ROTATION_RUNBOOK.md](./MFA_KEY_ROTATION_RUNBOOK.md).
- Mobile access tokens remain in process memory; the app requires fresh sign-in after restart. No bearer token is persisted in AsyncStorage.
