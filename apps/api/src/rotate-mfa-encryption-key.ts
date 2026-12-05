import {Pool} from 'pg';
import {decryptTotpSecret,encryptTotpSecret} from './mfa.js';

/**
 * Re-encrypt every stored MFA seed in one transaction.
 * Set the new MFA_ENCRYPTION_KEY and old MFA_ENCRYPTION_KEY_PREVIOUS,
 * apply migrations, then run with CONFIRM_MFA_KEY_ROTATION=YES.
 */
export async function rotateMfaEncryptionKey(
 pool:Pool,currentKey:string|undefined,previousKey:string|undefined
):Promise<number>{
 if(!currentKey||Buffer.byteLength(currentKey,'utf8')<32)throw new Error('MFA_ENCRYPTION_KEY must contain at least 32 bytes');
 if(!previousKey||Buffer.byteLength(previousKey,'utf8')<32)throw new Error('MFA_ENCRYPTION_KEY_PREVIOUS must contain at least 32 bytes');
 if(currentKey===previousKey)throw new Error('Current and previous MFA keys must be different');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const rows=await client.query<{user_id:string;organization_id:string;encrypted_secret:string}>(
   'SELECT user_id,organization_id,encrypted_secret FROM user_mfa ORDER BY organization_id,user_id FOR UPDATE'
  );
  for(const row of rows.rows){
   const plaintext=decryptTotpSecret(row.encrypted_secret,currentKey,previousKey);
   const rotated=encryptTotpSecret(plaintext,currentKey);
   await client.query('UPDATE user_mfa SET encrypted_secret=$3,updated_at=now() WHERE user_id=$1 AND organization_id=$2',
    [row.user_id,row.organization_id,rotated]);
  }
  await client.query(
   "INSERT INTO security_audit_events(event_type,outcome,details) VALUES('MFA_ENCRYPTION_KEY_ROTATED','SUCCESS',$1::jsonb)",
   [JSON.stringify({rotatedCount:rows.rowCount??rows.rows.length})]
  );
  await client.query('COMMIT');
  return rows.rowCount??rows.rows.length;
 }catch(error){
  await client.query('ROLLBACK').catch(()=>{});
  throw error;
 }finally{client.release();}
}

if(process.argv[1]?.endsWith('rotate-mfa-encryption-key.ts')){
 if(process.env.CONFIRM_MFA_KEY_ROTATION!=='YES')throw new Error('Set CONFIRM_MFA_KEY_ROTATION=YES after verifying the new and previous keys');
 if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required');
 const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1});
 try{
  const rotated=await rotateMfaEncryptionKey(pool,process.env.MFA_ENCRYPTION_KEY,process.env.MFA_ENCRYPTION_KEY_PREVIOUS);
  console.log('MFA encryption key rotation completed. Re-encrypted records:',rotated);
 }finally{await pool.end();}
}
