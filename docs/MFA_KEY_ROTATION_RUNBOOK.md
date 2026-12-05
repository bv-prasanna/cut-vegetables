# MFA encryption-key rotation runbook

**Scope:** FreshPrep PostgreSQL API TOTP seed encryption  
**Command:** `npm run mfa:key-rotate --workspace @freshprep/api`  
**Status:** implemented on security PR #2; run only in a controlled maintenance window.

## Security properties

- New TOTP seeds are encrypted with `MFA_ENCRYPTION_KEY` using AES-256-GCM.
- During rotation, the API can decrypt with the current key first and then `MFA_ENCRYPTION_KEY_PREVIOUS`. New enrollments always use the current key.
- The rotation command locks all `user_mfa` rows and re-encrypts them in one database transaction.
- The transaction records `MFA_ENCRYPTION_KEY_ROTATED` in the append-only security audit ledger.
- If any record cannot be decrypted, the transaction rolls back. Do not remove the previous key until the command completes and the result is verified.

## Before rotation

1. Schedule a maintenance window and pause deployments that could change MFA records.
2. Take and verify a restorable database backup.
3. Retrieve the current key from the deployment secret manager. Do not copy it into Git, tickets, CI logs or chat.
4. Generate a new independent key with at least 32 random bytes. Example: `openssl rand -hex 32`.
5. Store the new value as `MFA_ENCRYPTION_KEY` and the existing value as `MFA_ENCRYPTION_KEY_PREVIOUS`. Both values must be at least 32 bytes and must differ.
6. Deploy/restart the API with both values. Existing seeds remain readable through the previous-key fallback; new enrollments use the new current key.
7. Ensure migrations through `0025_security_audit_mfa_key_rotation.sql` have been applied.

## Execute

Run the command in the API deployment environment, with the correct database and both keys injected by the secret manager:

```bash
CONFIRM_MFA_KEY_ROTATION=YES npm run mfa:key-rotate --workspace @freshprep/api
```

The command reports only the number of records re-encrypted. It does not print seed material, keys, ciphertext or recovery codes.

## Verify and close

1. Confirm the command exits successfully and reports the expected record count.
2. Confirm the audit ledger contains an `MFA_ENCRYPTION_KEY_ROTATED` success event with the record count.
3. Test MFA login for a controlled test account and verify a fresh enrollment uses the new key.
4. Remove `MFA_ENCRYPTION_KEY_PREVIOUS` from the secret manager and restart the API.
5. Retain the old key in the approved offline emergency escrow until the database backup/restore window expires; then destroy it under the organisation's key-destruction policy.

## Failure and rollback

- A decryption error rolls back all row updates. Keep both keys configured, inspect the key IDs/secret-manager versions out of band, and retry only after confirming the previous key.
- Do not delete or overwrite the old key while any database row may still depend on it.
- If post-rotation verification fails, stop MFA-related deployments. Restore the verified database backup and the matching key version together, or re-run the rotation with the verified key pair.
- Never attempt to repair ciphertext manually or disable MFA globally to bypass a key problem.

## Operational controls

- Restrict key access to the minimum deployment/operator identities.
- Keep key versions and rotation approvals in the secret manager's audit trail.
- Do not include keys or TOTP seeds in support logs, audit details, screenshots or CI artifacts.
- This runbook does not replace independent cryptographic review or a tested disaster-recovery exercise.
