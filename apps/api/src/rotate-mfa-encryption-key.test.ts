import {describe,it,expect,vi} from 'vitest';
import {Pool} from 'pg';
import {encryptTotpSecret,decryptTotpSecret,generateTotpSecret} from './mfa.js';
import {rotateMfaEncryptionKey} from './rotate-mfa-encryption-key.js';

describe('MFA encryption key rotation command',()=>{
 const currentKey='current-mfa-encryption-key-32-bytes-min';
 const previousKey='previous-mfa-encryption-key-32-bytes-min';
 it('atomically re-encrypts every MFA seed and records a non-sensitive audit event',async()=>{
  const first=generateTotpSecret(),second=generateTotpSecret();
  const rows=[
   {user_id:'11111111-1111-4111-8111-111111111111',organization_id:'22222222-2222-4222-8222-222222222222',encrypted_secret:encryptTotpSecret(first,previousKey)},
   {user_id:'33333333-3333-4333-8333-333333333333',organization_id:'44444444-4444-4444-8444-444444444444',encrypted_secret:encryptTotpSecret(second,previousKey)}
  ];
  const query=vi.fn(async(sql:string,args:unknown[]=[]):Promise<{rows:unknown[];rowCount:number}>=>{
   if(sql.startsWith('SELECT user_id,organization_id,encrypted_secret FROM user_mfa'))return {rows,rowCount:rows.length};
   return {rows:[],rowCount:1};
  });
  const release=vi.fn();
  const client={query,release};
  const pool={connect:vi.fn().mockResolvedValue(client)} as unknown as Pool;
  await expect(rotateMfaEncryptionKey(pool,currentKey,previousKey)).resolves.toBe(2);
  const updates=query.mock.calls.filter(([sql])=>String(sql).startsWith('UPDATE user_mfa'));
  expect(updates).toHaveLength(2);
  expect(decryptTotpSecret(String(updates[0][1]?.[2]),currentKey)).toBe(first);
  expect(decryptTotpSecret(String(updates[1][1]?.[2]),currentKey)).toBe(second);
  expect(query.mock.calls.some(([sql])=>String(sql).startsWith('INSERT INTO security_audit_events'))).toBe(true);
  expect(query.mock.calls.some(([sql])=>sql==='COMMIT')).toBe(true);
  expect(release).toHaveBeenCalledOnce();
  expect(JSON.stringify(query.mock.calls)).not.toContain(first);
  expect(JSON.stringify(query.mock.calls)).not.toContain(second);
 });
 it('rolls back all changes when an old seed cannot be decrypted',async()=>{
  const query=vi.fn(async(sql:string):Promise<{rows:unknown[];rowCount:number}>=>{
   if(sql.startsWith('SELECT user_id,organization_id,encrypted_secret FROM user_mfa'))
    return {rows:[{user_id:'11111111-1111-4111-8111-111111111111',organization_id:'22222222-2222-4222-8222-222222222222',encrypted_secret:encryptTotpSecret(generateTotpSecret(),'unrelated-old-key-that-is-long-enough')}],rowCount:1};
   return {rows:[],rowCount:1};
  });
  const client={query,release:vi.fn()};
  const pool={connect:vi.fn().mockResolvedValue(client)} as unknown as Pool;
  await expect(rotateMfaEncryptionKey(pool,currentKey,previousKey)).rejects.toThrow();
  expect(query.mock.calls.some(([sql])=>sql==='ROLLBACK')).toBe(true);
  expect(query.mock.calls.some(([sql])=>sql==='COMMIT')).toBe(false);
 });
 it('requires two different strong keys',async()=>{
  const pool={connect:vi.fn()} as unknown as Pool;
  await expect(rotateMfaEncryptionKey(pool,'short',previousKey)).rejects.toThrow('MFA_ENCRYPTION_KEY');
  await expect(rotateMfaEncryptionKey(pool,currentKey,currentKey)).rejects.toThrow('must be different');
  expect(pool.connect).not.toHaveBeenCalled();
 });
});
