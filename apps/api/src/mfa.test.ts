import {describe,it,expect} from 'vitest';
import {generateTotpSecret,totpAt,verifyTotp,encryptTotpSecret,decryptTotpSecret,generateBackupCodes,consumeBackupCode,totpUri} from './mfa.js';
describe('TOTP MFA primitives',()=>{
 const now=new Date('2026-12-05T12:00:00.000Z');
 it('generates and verifies RFC-style time-based codes and rejects replay',()=>{
  const secret=generateTotpSecret(),generated=totpAt(secret,now);
  expect(generated.code).toMatch(/^\d{6}$/);
  expect(verifyTotp(secret,generated.code,now,-1)).toBe(generated.counter);
  expect(verifyTotp(secret,generated.code,now,generated.counter)).toBeNull();
  expect(verifyTotp(secret,'00000',now,-1)).toBeNull();
 });
 it('encrypts secrets with authenticated encryption and rejects wrong keys',()=>{
  const secret=generateTotpSecret(),key='test-only-mfa-encryption-key-32-bytes-min';
  const encrypted=encryptTotpSecret(secret,key);
  expect(encrypted).not.toContain(secret);
  expect(decryptTotpSecret(encrypted,key)).toBe(secret);
  expect(()=>decryptTotpSecret(encrypted,'different-key-value-that-is-long-enough')).toThrow();
  const parts=encrypted.split('.');
  expect(()=>decryptTotpSecret([parts[0],parts[1],Buffer.from('short').toString('base64url'),parts[3]].join('.'),key)).toThrow(/Invalid encrypted MFA secret/);
  expect(()=>decryptTotpSecret([parts[0],Buffer.from('short').toString('base64url'),parts[2],parts[3]].join('.'),key)).toThrow(/Invalid encrypted MFA secret/);
  expect(()=>encryptTotpSecret(secret,'short')).toThrow();
 });
 it('decrypts with the previous key during a controlled rotation and re-encrypts with the current key',()=>{
  const secret=generateTotpSecret();
  const previousKey='previous-mfa-encryption-key-32-bytes-min';
  const currentKey='current-mfa-encryption-key-32-bytes-min';
  const legacyCiphertext=encryptTotpSecret(secret,previousKey);
  expect(decryptTotpSecret(legacyCiphertext,currentKey,previousKey)).toBe(secret);
  expect(()=>decryptTotpSecret(legacyCiphertext,currentKey,undefined)).toThrow();
  const rotated=encryptTotpSecret(decryptTotpSecret(legacyCiphertext,currentKey,previousKey),currentKey);
  expect(decryptTotpSecret(rotated,currentKey,previousKey)).toBe(secret);
 });
 it('creates single-use backup codes and consumes only the matching code',()=>{
  const {codes,hashes}=generateBackupCodes();
  expect(codes).toHaveLength(10);
  const remaining=consumeBackupCode(codes[0],hashes);
  expect(remaining).toHaveLength(9);
  expect(consumeBackupCode(codes[0],remaining!)).toBeNull();
 });
 it('creates an authenticator-compatible provisioning URI',()=>{
  const secret=generateTotpSecret(),uri=totpUri(secret,'admin@example.invalid');
  expect(uri).toContain('otpauth://totp/');
  expect(uri).toContain(encodeURIComponent('admin@example.invalid'));
 });
});
