# Account lifecycle and transactional email runbook

**Status:** API implementation on PR #2; not enabled in production.  
**Provider:** Resend REST API. No provider credentials are committed.

## Required configuration

Set these deployment secrets/configuration values in the API runtime:

| Variable | Purpose |
|---|---|
| \`RESEND_API_KEY\` | Resend API key with email-send permission |
| \`EMAIL_FROM\` | Sender identity on a domain verified in Resend |
| \`PUBLIC_APP_URL\` | Public web application base URL; HTTPS is mandatory in production |

Do not put any of these values in Git, client bundles, logs, or CI output. Use a dedicated production sender and a separate staging sender. The adapter fails closed if any variable is missing. The API returns a generic password-reset response even when delivery is unavailable; verify configuration and delivery through staging before rollout.

## Database migration

From the repository root, run:

\`\`\`sh
npm run db:migrate --workspace @freshprep/api
\`\`\`

Migration \`0026_account_lifecycle.sql\` adds \`users.email_verified_at\`, \`password_reset_tokens\` and \`organization_invitations\`. Migration runner verifies checksums and does not permit edits to applied migrations.

## Password reset API

1. \`POST /auth/password-reset/request\` with \`{ "email": "user@example.com" }\`.
2. The response is always generic (202) for valid input; do not expose whether the account exists.
3. If configured, Resend sends a 30-minute one-time link to \`/reset-password?token=...\`.
4. Submit \`POST /auth/password-reset/complete\` with token and a 12–1024 character password.
5. The API atomically consumes the token, updates the password, marks mailbox proof, revokes every active session and deletes outstanding MFA challenges.
6. Sign in again. Replayed or expired links are rejected.

The request limit is three reset-token creations per account per hour, in addition to the shared PostgreSQL-backed 20-request/minute client-IP throttle. Client IP is derived from the socket peer and only trusted configured proxies may supply forwarding-chain information. Tokens are 256-bit random values; only SHA-256 digests are stored.

## Organisation invitation API

- \`POST /v1/invitations\` (SUPERADMIN/ADMIN): \`{ "email": "...", "role": "CUSTOMER_BUYER" }\`.
- \`GET /v1/invitations\`: lists at most 100 invitations in the authenticated organisation.
- \`DELETE /v1/invitations/:id\`: revokes a pending invitation in the authenticated organisation.
- \`POST /auth/invitations/accept\`: accepts a 48-hour single-use token. A new user must provide a 12+ character password. An existing user can accept using the mailbox link without changing their existing password.

Role grants are allow-listed. ADMIN cannot grant ADMIN or SUPERADMIN; SUPERADMIN can grant ADMIN but cannot create another SUPERADMIN through invitations. Never accept organisation ID, inviter ID or role from the accept request—the token binds organisation, email and role.

## Staging validation checklist

- [ ] Verify sender domain and SPF/DKIM/DMARC in Resend.
- [ ] Provision secrets in the API secret manager; verify they are absent from build artifacts and logs.
- [ ] Apply migration 0026 and confirm migration checksum.
- [ ] Request reset for an existing account and a nonexistent email; confirm same status/body and no user enumeration.
- [ ] Confirm token expires, succeeds once, and replay fails.
- [ ] Confirm password reset revokes all sessions and MFA challenges.
- [ ] Invite a user to organisation A; ensure the invitation cannot be used to join organisation B.
- [ ] Verify ADMIN cannot grant privileged roles and ordinary members cannot create/list/revoke invitations.
- [ ] Confirm invitation expires, can be revoked, and cannot be accepted twice.
- [ ] Verify actual email delivery, link host, HTTPS, sender identity and mobile/desktop web UX.

## Remaining release work

The `/reset-password` and `/accept-invitation` web pages and staff invitation/revocation UI are implemented on PR #2. Full CI and Chromium UAT passed in run #475. Configure a verified Resend sender, provision secrets, run real staging delivery tests, add scheduled cleanup for expired token rows, and complete independent security review. These changes remain on unmerged PR #2.
