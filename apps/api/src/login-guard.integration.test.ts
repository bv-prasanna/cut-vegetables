import {afterAll,describe,expect,it} from 'vitest';
import {Pool} from 'pg';
import {clientLoginScope,consumeClientLoginAttempt,loginLocked} from './login-guard.js';

const enabled=process.env.FRESHPREP_PG_INTEGRATION==='true';
const suite=enabled?describe:describe.skip;

suite('PostgreSQL client-IP login throttling',()=>{
 let pool:Pool;
 const scope=clientLoginScope('198.51.100.77');
 it('atomically permits 20 attempts, blocks the 21st, and resets after the window',async()=>{
  if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL required');
  pool=new Pool({connectionString:process.env.DATABASE_URL,max:1});
  const now=new Date('2026-12-05T12:00:00.000Z');
  await pool.query('DELETE FROM auth_login_attempts WHERE scope_hash=$1',[scope]);
  for(let attempt=1;attempt<=20;attempt++)
   expect(await consumeClientLoginAttempt(pool,scope,now)).toBe(false);
  expect(await consumeClientLoginAttempt(pool,scope,now)).toBe(true);
  expect(await loginLocked(pool,scope,now)).toBe(true);
  const afterWindow=new Date(now.getTime()+61_000);
  expect(await consumeClientLoginAttempt(pool,scope,afterWindow)).toBe(false);
  expect(await loginLocked(pool,scope,afterWindow)).toBe(false);
  await pool.query('DELETE FROM auth_login_attempts WHERE scope_hash=$1',[scope]);
 });
 afterAll(async()=>{if(pool)await pool.end()});
});
