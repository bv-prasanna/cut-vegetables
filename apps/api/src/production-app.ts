import {randomUUID} from 'node:crypto';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {cors} from 'hono/cors';
import {secureHeaders} from 'hono/secure-headers';
import {configuredOrigins} from './security-config.js';
import {loginScope,loginLocked,loginFailed,loginSucceeded,clientLoginScope,consumeClientLoginAttempt} from './login-guard.js';
import {resolveClientIp} from './client-ip.js';
import {writeSecurityAudit} from './security-audit.js';
import {createAdminRoutes} from './admin-routes.js';
import {z} from 'zod';
import {Pool, type PoolClient} from 'pg';
import {passwordMatches,passwordHash,newSessionToken,digestToken} from './security.js';
import {generateTotpSecret,encryptTotpSecret,decryptTotpSecret,verifyTotp,generateBackupCodes,consumeBackupCode,totpUri} from './mfa.js';
import {issueJwt,verifyJwt,readBearer,jwtKey} from './jwt-auth.js';
import {isRole,canAny,type Role} from './authorization.js';
import {geoEventSchema} from './geo-events.js';
import {cutoffInstant,localDate} from './scheduling.js';
import {isoLocalDate} from './validation.js';
import {createOperationsRoutes} from './ops-routes.js';
import {createDeliveryExceptionRoutes} from './delivery-exception-routes.js';
import {createStaffBoardRoutes} from './staff-query-routes.js';
import {createRecurrenceRoutes} from './recurrence-routes.js';
import {createCatalogAdminRoutes} from './catalog-admin.js';
import {createMarketingRoutes} from './marketing-routes.js';
import {createCommercialRoutes} from './commercial-routes.js';
import {loadContractPricing} from './commercial-pricing.js';
import {createQuoteRoutes} from './quote-routes.js';
import {createOrderLifecycleRoutes} from './order-lifecycle-routes.js';
import {createSupportRoutes} from './support-routes.js';
import {createFinanceRoutes} from './finance-routes.js';
import {createOfferRoutes} from './offer-routes.js';
import {createLoyaltyRoutes} from './loyalty-routes.js';
import {createNotificationRoutes} from './notification-routes.js';
import {createRefundRoutes} from './refund-routes.js';
import {notifyOrganization} from './notification-service.js';
type Context={Variables:{userId:string;organizationId:string;roles:Role[];requestId:string;sessionId:string}};
const loginSchema=z.object({email:z.string().email().max(254),password:z.string().min(1).max(1024),organizationId:z.string().uuid()});
const orderSchema=z.object({
 kitchenId:z.string().uuid(),slotId:z.string().uuid(),
 deliveryDate:isoLocalDate,
 idempotencyKey:z.string().min(8).max(120),
 items:z.array(z.object({variantId:z.string().uuid(),grams:z.number().int().positive()})).min(1).max(50),
 promotionCode:z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_-]+$/).optional(),
 loyaltyPoints:z.number().int().nonnegative().max(1000000).optional(),
 event:geoEventSchema
});
const reject=(message:string)=>({error:message});
export function createProductionApp(pool:Pool,clock:()=>Date=()=>new Date(),jwtSecret=process.env.JWT_SECRET){
 const secret=jwtSecret??'';
 jwtKey(secret); // Fail closed at startup. Never deploy with an implicit secret.
 const app=new Hono<Context>();
 const allowedOrigins=configuredOrigins(process.env.ALLOWED_ORIGINS||'',process.env.NODE_ENV==='production');
 app.use('*',async(c,next)=>{
  const requestId=randomUUID();
  c.set('requestId',requestId);
  c.header('X-Correlation-ID',requestId);
  await next();
 });
 app.use('*',cors({
  origin:allowedOrigins,
  allowMethods:['GET','POST','PATCH','DELETE','OPTIONS'],
  allowHeaders:['Content-Type','Authorization'],
  exposeHeaders:['X-Correlation-ID'],
  maxAge:600
 }));
 app.use('*',secureHeaders());
 app.use('*',async(c,next)=>{c.header('Cache-Control','no-store');await next();});
 app.use('*',bodyLimit({maxSize:1024*1024,onError:c=>c.json(reject('Request body too large'),413)}));
 app.get('/health',c=>c.json({status:'ok',mode:'POSTGRES_API'}));
 app.post('/auth/login',async c=>{
  const clientAddress=resolveClientIp(c.env,c.req.header('x-forwarded-for'),process.env.TRUSTED_PROXY_IPS||'');
  if(clientAddress){
   const ipScope=clientLoginScope(clientAddress);
   if(await loginLocked(pool,ipScope,clock())){
    await writeSecurityAudit(pool,{organizationId:null,eventType:'LOGIN_THROTTLED',outcome:'BLOCKED',sourceIp:clientAddress,userAgent:c.req.header('user-agent'),requestId:c.get('requestId'),details:{scope:'client_ip'}});
    return c.json(reject('Too many login attempts. Try again later.'),429);
   }
   if(await consumeClientLoginAttempt(pool,ipScope,clock())){
    await writeSecurityAudit(pool,{organizationId:null,eventType:'LOGIN_THROTTLED',outcome:'BLOCKED',sourceIp:clientAddress,userAgent:c.req.header('user-agent'),requestId:c.get('requestId'),details:{scope:'client_ip'}});
    return c.json(reject('Too many login attempts. Try again later.'),429);
   }
  }
  const parsed=loginSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json(reject('Invalid login request'),400);
  const {email,password,organizationId}=parsed.data;
  const scope=loginScope(email,organizationId);
  if(await loginLocked(pool,scope,clock()))return c.json(reject('Too many login attempts. Try again later.'),429);
  const q=await pool.query<{id:string;password_hash:string;active:boolean}>('SELECT id,password_hash,active FROM users WHERE lower(email)=lower($1)',[email]);
  const user=q.rows[0];
  if(!user||!user.active||!passwordMatches(password,user.password_hash)){
   await loginFailed(pool,scope,clock());
   await writeSecurityAudit(pool,{organizationId,actorUserId:null,targetUserId:user?.id??null,eventType:'LOGIN_FAILED',outcome:'FAILURE',sourceIp:clientAddress,userAgent:c.req.header('user-agent'),requestId:c.get('requestId'),details:{reason:'INVALID_CREDENTIALS'}});
   return c.json(reject('Invalid credentials'),401);
  }
  const membership=await pool.query<{role:string}>('SELECT role FROM memberships WHERE user_id=$1 AND organization_id=$2',[user.id,organizationId]);
  if(!membership.rowCount){
   await loginFailed(pool,scope,clock());
   await writeSecurityAudit(pool,{organizationId,actorUserId:user.id,targetUserId:user.id,eventType:'LOGIN_FAILED',outcome:'FAILURE',sourceIp:clientAddress,userAgent:c.req.header('user-agent'),requestId:c.get('requestId'),details:{reason:'MEMBERSHIP_MISMATCH'}});
   return c.json(reject('Invalid credentials'),401);
  }
  const mfaState=await pool.query<{enabled:boolean}>(
   'SELECT enabled FROM user_mfa WHERE user_id=$1 AND organization_id=$2',[user.id,organizationId]
  );
  const requiredMfaRoles=new Set((process.env.MFA_ENFORCE_ROLES||'').split(',').map(value=>value.trim()).filter(Boolean));
  if(requiredMfaRoles.size&&!mfaState.rows[0]?.enabled&&membership.rows.some(row=>requiredMfaRoles.has(row.role))){
   await writeSecurityAudit(pool,{organizationId,actorUserId:user.id,targetUserId:user.id,eventType:'LOGIN_FAILED',outcome:'BLOCKED',sourceIp:clientAddress,userAgent:c.req.header('user-agent'),requestId:c.get('requestId'),details:{reason:'MFA_ENROLLMENT_REQUIRED'}});
   return c.json(reject('MFA enrollment is required for this account. Contact your organisation administrator to complete staged MFA setup.'),403);
  }
  if(mfaState.rows[0]?.enabled){
   const challengeToken=newSessionToken();
   await pool.query('INSERT INTO auth_mfa_challenges(challenge_hash,user_id,organization_id,expires_at) VALUES($1,$2,$3,$4)',
    [digestToken(challengeToken),user.id,organizationId,new Date(clock().getTime()+5*60_000)]);
   return c.json({mfaRequired:true,challengeToken,expiresInSeconds:300},202);
  }
  await loginSucceeded(pool,scope);
  const issued=await issueJwt(secret,user.id,organizationId,clock());
  await pool.query('INSERT INTO auth_sessions(session_id,user_id,organization_id,token_hash,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6)',[
   issued.sessionId,user.id,organizationId,issued.sessionHash,clock(),new Date(clock().getTime()+issued.expiresInSeconds*1000)
  ]);
  await writeSecurityAudit(pool,{organizationId,actorUserId:user.id,targetUserId:user.id,sessionId:issued.sessionId,eventType:'LOGIN_SUCCEEDED',outcome:'SUCCESS',sourceIp:clientAddress,userAgent:c.req.header('user-agent'),requestId:c.get('requestId'),details:{authMethod:'PASSWORD'}});
  await writeSecurityAudit(pool,{organizationId,actorUserId:user.id,targetUserId:user.id,sessionId:issued.sessionId,eventType:'SESSION_CREATED',outcome:'SUCCESS',sourceIp:clientAddress,userAgent:c.req.header('user-agent'),requestId:c.get('requestId')});
  return c.json({tokenType:'Bearer',accessToken:issued.accessToken,token:issued.accessToken,expiresInSeconds:issued.expiresInSeconds});
 });
 app.post('/auth/mfa/verify',async c=>{
  const parsed=z.object({challengeToken:z.string().min(32).max(200),code:z.string().min(6).max(32)}).safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json(reject('Invalid MFA verification request'),400);
  const client=await pool.connect();
  let userId='',organizationId='',sessionId='';
  try{
   await client.query('BEGIN');
   const challenge=await client.query<{user_id:string;organization_id:string;failed_attempts:number}>(
    `SELECT user_id,organization_id,failed_attempts FROM auth_mfa_challenges
     WHERE challenge_hash=$1 AND consumed_at IS NULL AND expires_at>$2 AND failed_attempts<5 FOR UPDATE`,
    [digestToken(parsed.data.challengeToken),clock()]
   );
   if(!challenge.rowCount){await client.query('ROLLBACK');return c.json(reject('MFA challenge is invalid or expired'),401);}
   userId=challenge.rows[0].user_id;organizationId=challenge.rows[0].organization_id;
   const mfa=await client.query<{encrypted_secret:string;last_totp_counter:string;backup_code_hashes:string[];enabled:boolean}>(
    'SELECT encrypted_secret,last_totp_counter,backup_code_hashes,enabled FROM user_mfa WHERE user_id=$1 AND organization_id=$2 FOR UPDATE',
    [userId,organizationId]
   );
   if(!mfa.rowCount||!mfa.rows[0].enabled){await client.query('ROLLBACK');return c.json(reject('MFA challenge is invalid or expired'),401);}
   let acceptedCounter:number|null=null,remainingCodes:string[]|null=null;
   const secret=decryptTotpSecret(mfa.rows[0].encrypted_secret,process.env.MFA_ENCRYPTION_KEY);
   acceptedCounter=verifyTotp(secret,parsed.data.code,clock(),Number(mfa.rows[0].last_totp_counter));
   if(acceptedCounter===null)remainingCodes=consumeBackupCode(parsed.data.code,mfa.rows[0].backup_code_hashes);
   if(acceptedCounter===null&&remainingCodes===null){
    const failed=challenge.rows[0].failed_attempts+1;
    await client.query('UPDATE auth_mfa_challenges SET failed_attempts=$2,consumed_at=CASE WHEN $2>=5 THEN $3 ELSE consumed_at END WHERE challenge_hash=$1',
     [digestToken(parsed.data.challengeToken),failed,clock()]);
    await client.query('COMMIT');
    await writeSecurityAudit(pool,{organizationId,actorUserId:userId,targetUserId:userId,eventType:'LOGIN_FAILED',outcome:'FAILURE',requestId:c.get('requestId'),details:{reason:'MFA_VERIFICATION_FAILED'}});
    return c.json(reject('Invalid MFA code'),401);
   }
   if(acceptedCounter!==null){
    await client.query('UPDATE user_mfa SET last_totp_counter=$3,updated_at=$4 WHERE user_id=$1 AND organization_id=$2',[userId,organizationId,acceptedCounter,clock()]);
   }else{
    await client.query('UPDATE user_mfa SET backup_code_hashes=$3,updated_at=$4 WHERE user_id=$1 AND organization_id=$2',[userId,organizationId,remainingCodes,clock()]);
   }
   await client.query('UPDATE auth_mfa_challenges SET consumed_at=$2 WHERE challenge_hash=$1',[digestToken(parsed.data.challengeToken),clock()]);
   const user=await client.query<{email:string}>('SELECT email FROM users WHERE id=$1 AND active=true',[userId]);
   const membership=await client.query('SELECT 1 FROM memberships WHERE user_id=$1 AND organization_id=$2',[userId,organizationId]);
   if(!user.rowCount||!membership.rowCount){await client.query('ROLLBACK');return c.json(reject('MFA challenge is invalid or expired'),401);}
   await client.query('COMMIT');
   await loginSucceeded(pool,loginScope(user.rows[0].email,organizationId));
   const issued=await issueJwt(secret,userId,organizationId,clock());
   sessionId=issued.sessionId;
   await pool.query('INSERT INTO auth_sessions(session_id,user_id,organization_id,token_hash,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6)',[
    issued.sessionId,userId,organizationId,issued.sessionHash,clock(),new Date(clock().getTime()+issued.expiresInSeconds*1000)
   ]);
   await writeSecurityAudit(pool,{organizationId,actorUserId:userId,targetUserId:userId,sessionId,eventType:'LOGIN_SUCCEEDED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{authMethod:acceptedCounter!==null?'PASSWORD_TOTP':'PASSWORD_BACKUP_CODE'}});
   await writeSecurityAudit(pool,{organizationId,actorUserId:userId,targetUserId:userId,sessionId,eventType:'SESSION_CREATED',outcome:'SUCCESS',requestId:c.get('requestId')});
   return c.json({tokenType:'Bearer',accessToken:issued.accessToken,token:issued.accessToken,expiresInSeconds:issued.expiresInSeconds});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
 });
 app.get('/v1/mfa/status',async c=>{
  const result=await pool.query<{enabled:boolean;backup_code_count:number}>(
   `SELECT enabled,cardinality(backup_code_hashes)::int AS backup_code_count
    FROM user_mfa WHERE user_id=$1 AND organization_id=$2`,
   [c.get('userId'),c.get('organizationId')]
  );
  return c.json({enabled:Boolean(result.rows[0]?.enabled),remainingBackupCodes:result.rows[0]?.backup_code_count??0});
 });
 app.post('/v1/mfa/enrol',async c=>{
  const parsed=z.object({password:z.string().min(1).max(1024)}).safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json(reject('Password is required'),400);
  const user=await pool.query<{email:string;password_hash:string}>('SELECT email,password_hash FROM users WHERE id=$1 AND active=true',[c.get('userId')]);
  if(!user.rowCount||!passwordMatches(parsed.data.password,user.rows[0].password_hash))return c.json(reject('Re-authentication failed'),401);
  const existing=await pool.query<{enabled:boolean}>('SELECT enabled FROM user_mfa WHERE user_id=$1 AND organization_id=$2',[c.get('userId'),c.get('organizationId')]);
  if(existing.rows[0]?.enabled)return c.json(reject('MFA is already enabled'),409);
  const secretValue=generateTotpSecret();
  const encrypted=encryptTotpSecret(secretValue,process.env.MFA_ENCRYPTION_KEY);
  await pool.query(`INSERT INTO user_mfa(user_id,organization_id,encrypted_secret,enabled,backup_code_hashes,last_totp_counter,pending_expires_at,updated_at)
   VALUES($1,$2,$3,false,'{}',-1,$4,$5)
   ON CONFLICT(user_id,organization_id) DO UPDATE SET encrypted_secret=EXCLUDED.encrypted_secret,
    enabled=false,backup_code_hashes='{}',last_totp_counter=-1,pending_expires_at=EXCLUDED.pending_expires_at,updated_at=EXCLUDED.updated_at`,
   [c.get('userId'),c.get('organizationId'),encrypted,new Date(clock().getTime()+10*60_000),clock()]);
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:c.get('userId'),eventType:'MFA_ENROLLED',outcome:'SUCCESS',requestId:c.get('requestId')});
  return c.json({secret:secretValue,otpauthUri:totpUri(secretValue,user.rows[0].email),expiresInSeconds:600});
 });
 app.post('/v1/mfa/confirm',async c=>{
  const parsed=z.object({code:z.string().regex(/^\d{6}$/)}).safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json(reject('A six-digit authenticator code is required'),400);
  const mfa=await pool.query<{encrypted_secret:string;pending_expires_at:Date|null;enabled:boolean}>(
   'SELECT encrypted_secret,pending_expires_at,enabled FROM user_mfa WHERE user_id=$1 AND organization_id=$2',
   [c.get('userId'),c.get('organizationId')]);
  if(!mfa.rowCount||mfa.rows[0].enabled||!mfa.rows[0].pending_expires_at||mfa.rows[0].pending_expires_at<=clock())return c.json(reject('MFA enrollment is not pending or has expired'),409);
  const secretValue=decryptTotpSecret(mfa.rows[0].encrypted_secret,process.env.MFA_ENCRYPTION_KEY);
  const counter=verifyTotp(secretValue,parsed.data.code,clock(),-1);
  if(counter===null)return c.json(reject('Invalid authenticator code'),401);
  const backup=generateBackupCodes();
  await pool.query(`UPDATE user_mfa SET enabled=true,backup_code_hashes=$3,last_totp_counter=$4,pending_expires_at=NULL,updated_at=$5
   WHERE user_id=$1 AND organization_id=$2`,[c.get('userId'),c.get('organizationId'),backup.hashes,counter,clock()]);
  await pool.query(`UPDATE auth_sessions SET revoked_at=$3
   WHERE user_id=$1 AND organization_id=$2 AND session_id<>$4 AND revoked_at IS NULL`,
   [c.get('userId'),c.get('organizationId'),clock(),c.get('sessionId')]);
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:c.get('userId'),eventType:'MFA_ENABLED',outcome:'SUCCESS',requestId:c.get('requestId')});
  return c.json({enabled:true,backupCodes:backup.codes});
 });
 app.post('/v1/mfa/disable',async c=>{
  const parsed=z.object({password:z.string().min(1).max(1024),code:z.string().min(6).max(32)}).safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json(reject('Password and authenticator or recovery code are required'),400);
  const user=await pool.query<{password_hash:string}>('SELECT password_hash FROM users WHERE id=$1 AND active=true',[c.get('userId')]);
  if(!user.rowCount||!passwordMatches(parsed.data.password,user.rows[0].password_hash))return c.json(reject('Re-authentication failed'),401);
  const mfa=await pool.query<{encrypted_secret:string;last_totp_counter:string;backup_code_hashes:string[]}>(
   'SELECT encrypted_secret,last_totp_counter,backup_code_hashes FROM user_mfa WHERE user_id=$1 AND organization_id=$2 AND enabled=true',
   [c.get('userId'),c.get('organizationId')]);
  if(!mfa.rowCount)return c.json(reject('MFA is not enabled'),409);
  const secretValue=decryptTotpSecret(mfa.rows[0].encrypted_secret,process.env.MFA_ENCRYPTION_KEY);
  const valid=verifyTotp(secretValue,parsed.data.code,clock(),Number(mfa.rows[0].last_totp_counter))!==null
   ||consumeBackupCode(parsed.data.code,mfa.rows[0].backup_code_hashes)!==null;
  if(!valid)return c.json(reject('Invalid authenticator or recovery code'),401);
  await pool.query('DELETE FROM user_mfa WHERE user_id=$1 AND organization_id=$2',[c.get('userId'),c.get('organizationId')]);
  await pool.query(`UPDATE auth_sessions SET revoked_at=$3
   WHERE user_id=$1 AND organization_id=$2 AND session_id<>$4 AND revoked_at IS NULL`,
   [c.get('userId'),c.get('organizationId'),clock(),c.get('sessionId')]);
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:c.get('userId'),eventType:'MFA_DISABLED',outcome:'SUCCESS',requestId:c.get('requestId')});
  return c.json({enabled:false});
 });
 app.use('/v1/*',async(c,next)=>{
  const token=readBearer(c.req.header('authorization'));
  if(!token)return c.json(reject('Unauthorized'),401);
  const verified=await verifyJwt(token,secret,clock());
  if(!verified)return c.json(reject('Unauthorized'),401);
  const q=await pool.query<{user_id:string;organization_id:string;role:string;session_id:string}>(`SELECT s.user_id,s.organization_id,m.role,s.session_id FROM auth_sessions s
 JOIN users u ON u.id=s.user_id AND u.active=true
 JOIN memberships m ON m.user_id=s.user_id AND m.organization_id=s.organization_id
 WHERE s.token_hash=$1 AND s.user_id=$2 AND s.organization_id=$3
  AND s.revoked_at IS NULL AND s.expires_at>$4`,[
    verified.sessionHash,verified.userId,verified.organizationId,clock()
  ]);
  if(!q.rowCount)return c.json(reject('Unauthorized'),401);
  const roles=q.rows.map(r=>r.role).filter(isRole);
  if(!roles.length)return c.json(reject('Forbidden'),403);
  c.set('userId',q.rows[0].user_id);c.set('organizationId',q.rows[0].organization_id);c.set('roles',roles);c.set('sessionId',q.rows[0].session_id);
  await next();
 });
 app.post('/v1/logout',async c=>{
  const verified=await verifyJwt(readBearer(c.req.header('authorization'))??'',secret,clock());
  if(!verified)return c.json(reject('Unauthorized'),401);
  await pool.query('UPDATE auth_sessions SET revoked_at=$2 WHERE token_hash=$1',[verified.sessionHash,clock()]);
  return c.json({ok:true});
 });
 app.post('/v1/me/password',async c=>{
  const parsed=z.object({currentPassword:z.string().min(1).max(1024),newPassword:z.string().min(12).max(1024)}).safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json(reject('A current password and a new password of at least 12 characters are required'),400);
  const user=await pool.query<{password_hash:string}>('SELECT password_hash FROM users WHERE id=$1 AND active=true',[c.get('userId')]);
  if(!user.rowCount||!passwordMatches(parsed.data.currentPassword,user.rows[0].password_hash))return c.json(reject('Current password is incorrect'),401);
  if(passwordMatches(parsed.data.newPassword,user.rows[0].password_hash))return c.json(reject('Choose a password different from your current password'),400);
  await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[c.get('userId'),passwordHash(parsed.data.newPassword)]);
  const revoked=await pool.query(
   'UPDATE auth_sessions SET revoked_at=$2 WHERE user_id=$1 AND session_id<>$3 AND revoked_at IS NULL RETURNING session_id',
   [c.get('userId'),clock(),c.get('sessionId')]
  );
  await pool.query('DELETE FROM auth_mfa_challenges WHERE user_id=$1',[c.get('userId')]);
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:c.get('userId'),sessionId:c.get('sessionId'),eventType:'PASSWORD_CHANGED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{otherSessionsRevoked:revoked.rowCount??0}});
  return c.json({ok:true,revokedOtherSessions:revoked.rowCount??0});
 });
 app.get('/v1/sessions',async c=>{
  const result=await pool.query<{session_id:string;created_at:Date;last_seen_at:Date|null;expires_at:Date;revoked_at:Date|null}>(
   `SELECT session_id,created_at,last_seen_at,expires_at,revoked_at
    FROM auth_sessions WHERE user_id=$1 AND organization_id=$2
    ORDER BY created_at DESC LIMIT 50`,
   [c.get('userId'),c.get('organizationId')]
  );
  return c.json(result.rows.map(session=>({
   id:session.session_id,current:session.session_id===c.get('sessionId'),
   createdAt:session.created_at,lastSeenAt:session.last_seen_at,
   expiresAt:session.expires_at,revokedAt:session.revoked_at,
   active:!session.revoked_at&&session.expires_at>clock()
  })));
 });
 app.delete('/v1/sessions/:sessionId',async c=>{
  const sessionId=c.req.param('sessionId');
  if(!z.string().uuid().safeParse(sessionId).success)return c.json(reject('Invalid session ID'),400);
  const result=await pool.query(
   `UPDATE auth_sessions SET revoked_at=$4
    WHERE session_id=$1 AND user_id=$2 AND organization_id=$3 AND revoked_at IS NULL
    RETURNING session_id`,
   [sessionId,c.get('userId'),c.get('organizationId'),clock()]
  );
  if(result.rowCount)await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:c.get('userId'),sessionId,eventType:'SESSION_REVOKED',outcome:'SUCCESS',requestId:c.get('requestId')});
  return result.rowCount?c.json({ok:true,revokedSessionId:sessionId}):c.json(reject('Active session not found'),404);
 });
 app.post('/v1/sessions/revoke-others',async c=>{
  const result=await pool.query(
   `UPDATE auth_sessions SET revoked_at=$4
    WHERE user_id=$1 AND organization_id=$2 AND session_id<>$3
     AND revoked_at IS NULL AND expires_at>$4
    RETURNING session_id`,
   [c.get('userId'),c.get('organizationId'),c.get('sessionId'),clock()]
  );
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:c.get('userId'),eventType:'SESSIONS_REVOKED_OTHERS',outcome:'SUCCESS',requestId:c.get('requestId'),details:{revokedCount:result.rowCount??0}});
  return c.json({ok:true,revokedCount:result.rowCount??0});
 });
 app.post('/v1/admin/sessions/revoke-all',async c=>{
  if(!c.get('roles').includes('SUPERADMIN'))return c.json(reject('Forbidden'),403);
  const result=await pool.query(
   `UPDATE auth_sessions SET revoked_at=$2
    WHERE organization_id=$1 AND revoked_at IS NULL AND expires_at>$2
    RETURNING session_id`,
   [c.get('organizationId'),clock()]
  );
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'ORGANIZATION_SESSIONS_REVOKED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{revokedCount:result.rowCount??0}});
  return c.json({ok:true,revokedCount:result.rowCount??0});
 });
 app.get('/v1/admin/security-events',async c=>{
  if(!c.get('roles').includes('SUPERADMIN'))return c.json(reject('Forbidden'),403);
  const rawLimit=c.req.query('limit')??'50';
  if(!/^\d{1,3}$/.test(rawLimit))return c.json(reject('Invalid limit'),400);
  const limit=Number(rawLimit);
  if(limit<1||limit>100)return c.json(reject('Limit must be between 1 and 100'),400);
  const eventType=c.req.query('eventType');
  const allowed=['LOGIN_SUCCEEDED','LOGIN_FAILED','LOGIN_THROTTLED','SESSION_CREATED','SESSION_REVOKED','SESSIONS_REVOKED_OTHERS','ORGANIZATION_SESSIONS_REVOKED','MFA_ENROLLED','MFA_ENABLED','MFA_DISABLED','PASSWORD_CHANGED','PASSWORD_RESET_REQUESTED','PASSWORD_RESET_COMPLETED','INVITATION_CREATED','INVITATION_ACCEPTED'];
  if(eventType&&!allowed.includes(eventType))return c.json(reject('Invalid event type'),400);
  const values:unknown[]=[c.get('organizationId')];
  let sql='SELECT id,created_at,event_type,outcome,actor_user_id,target_user_id,session_id,source_ip_hash,user_agent_hash,request_id,details FROM security_audit_events WHERE organization_id=$1';
  if(eventType){values.push(eventType);sql+=' AND event_type=$'+String(values.length);}
  values.push(limit);sql+=' ORDER BY created_at DESC,id DESC LIMIT $'+String(values.length);
  const result=await pool.query(sql,values);
  return c.json({events:result.rows});
 });
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+values.length);}
  if(query.outcome){values.push(query.outcome);where.push('outcome=
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+values.length);}
  if(query.from){const from=new Date(query.from);if(!Number.isFinite(from.getTime()))return c.json(reject('Invalid from timestamp'),400);values.push(from);where.push('created_at>=
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+values.length);}
  if(query.to){const to=new Date(query.to);if(!Number.isFinite(to.getTime()))return c.json(reject('Invalid to timestamp'),400);values.push(to);where.push('created_at<=
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+values.length);}
  if(query.cursor){
   try{
    const decoded=JSON.parse(Buffer.from(query.cursor,'base64url').toString('utf8')) as {createdAt?:string;id?:string};
    const cursorSchema=z.object({createdAt:z.string().datetime(),id:z.string().uuid()});
    const cursor=cursorSchema.safeParse(decoded);
    if(!cursor.success)return c.json(reject('Invalid cursor'),400);
    values.push(cursor.data.createdAt,cursor.data.id);
    where.push('(created_at<
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+(values.length-1)+' OR (created_at=
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+(values.length-1)+' AND id<
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+values.length+'))');
   }catch{return c.json(reject('Invalid cursor'),400);}
  }
  values.push(limit+1);
  const result=await pool.query<{id:string;created_at:Date;event_type:string;outcome:string;actor_user_id:string|null;target_user_id:string|null;session_id:string|null;source_ip_hash:string|null;user_agent_hash:string|null;request_id:string|null;details:Record<string,unknown>}>(
   'SELECT id,created_at,event_type,outcome,actor_user_id,target_user_id,session_id,source_ip_hash,user_agent_hash,request_id,details FROM security_audit_events WHERE '+where.join(' AND ')+' ORDER BY created_at DESC,id DESC LIMIT 
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
+values.length,
   values
  );
  const hasMore=result.rows.length>limit,events=result.rows.slice(0,limit);
  const last=events[events.length-1];
  const nextCursor=hasMore&&last?Buffer.from(JSON.stringify({createdAt:new Date(last.created_at).toISOString(),id:last.id})).toString('base64url'):null;
  return c.json({events,hasMore,nextCursor});
 });
 app.get('/v1/me',c=>c.json({
  userId:c.get('userId'),organizationId:c.get('organizationId'),roles:c.get('roles')
 }));
 app.get('/v1/catalog',async c=>{
  const roles=c.get('roles');
  if(!canAny(roles,'catalog:read')&&!canAny(roles,'catalog:write'))return c.json(reject('Forbidden'),403);
  const customer=roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r));
  if(customer){
   const kitchenId=c.req.query('kitchenId'),deliveryDate=c.req.query('deliveryDate')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(clock());
   if(!kitchenId||!z.string().uuid().safeParse(kitchenId).success)return c.json(reject('Select a valid kitchen to load its contracted catalogue'),400);
   try{localDate(deliveryDate);}catch{return c.json(reject('Invalid delivery date'),400);}
   const kitchen=await pool.query<{producer_organization_id:string|null}>('SELECT producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||!kitchen.rows[0].producer_organization_id)return c.json(reject('Kitchen is not assigned to an active supplier'),422);
   const contract=await pool.query<{id:string}>("SELECT id FROM customer_contracts WHERE buyer_organization_id=$1 AND producer_organization_id=$2 AND status='ACTIVE' AND valid_from<=$3::date AND (valid_to IS NULL OR valid_to>=$3::date) AND (kitchen_id IS NULL OR kitchen_id=$4) ORDER BY (kitchen_id IS NOT NULL) DESC,version DESC LIMIT 1",[c.get('organizationId'),kitchen.rows[0].producer_organization_id,deliveryDate,kitchenId]);
   if(!contract.rowCount)return c.json(reject('No active commercial contract for this kitchen and delivery date. Contact your account manager.'),409);
   const q=await pool.query(`SELECT DISTINCT ON (pv.id) pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
    pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,
    r.price_paise_per_kg,r.minimum_grams,r.increment_grams,c.delivery_fee_paise
    FROM contract_price_rules r JOIN customer_contracts c ON c.id=r.contract_id
    JOIN product_variants pv ON pv.id=r.variant_id JOIN vegetables v ON v.id=pv.vegetable_id
    WHERE c.id=$1 AND r.status='APPROVED' AND r.effective_from<=$2::date
     AND (r.effective_to IS NULL OR r.effective_to>=$2::date)
     AND (r.kitchen_id IS NULL OR r.kitchen_id=$3) AND pv.active=true AND v.active=true
    ORDER BY pv.id,(r.kitchen_id IS NOT NULL) DESC,r.version DESC`,[contract.rows[0].id,deliveryDate,kitchenId]);
   return c.json(q.rows);
  }
  const q=await pool.query(`SELECT pv.id,pv.sku,v.name AS vegetable,pv.method_code AS preparation,
   pv.size_kind,pv.size_number,pv.size_unit,pv.size_label,pv.image_url,pv.price_paise_per_kg,
   pv.minimum_grams,pv.increment_grams FROM product_variants pv
   JOIN vegetables v ON v.id=pv.vegetable_id WHERE pv.active=true AND v.active=true ORDER BY v.name,pv.sku`);
  return c.json(q.rows);
 });
 app.get('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const q=await pool.query('SELECT id,kitchen_id,delivery_date,slot_id,state,created_at FROM orders WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/v1/orders/:id',async c=>{
  if(!canAny(c.get('roles'),'orders:read'))return c.json(reject('Forbidden'),403);
  const id=c.req.param('id');
  if(!z.string().uuid().safeParse(id).success)return c.json(reject('Invalid order ID'),400);
  const order=await pool.query(`SELECT o.id,o.kitchen_id,k.name AS kitchen_name,o.slot_id,s.label AS slot_label,
   o.delivery_date::text AS delivery_date,o.state,o.created_at,o.subtotal_paise,o.delivery_fee_paise,
   o.discount_paise,o.total_paise,o.pricing_snapshot
   FROM orders o JOIN kitchens k ON k.id=o.kitchen_id JOIN delivery_slots s ON s.id=o.slot_id
   WHERE o.id=$1 AND o.organization_id=$2`,[id,c.get('organizationId')]);
  if(!order.rowCount)return c.json(reject('Order not found'),404);
  const [items,packs,delivery]=await Promise.all([
   pool.query(`SELECT oi.variant_id,oi.grams,oi.price_paise_per_kg,oi.line_total_paise,
    pv.sku,v.name AS vegetable,pv.method_code AS preparation,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label
    FROM order_items oi JOIN product_variants pv ON pv.id=oi.variant_id
    JOIN vegetables v ON v.id=pv.vegetable_id WHERE oi.order_id=$1 ORDER BY v.name,pv.sku`,[id]),
   pool.query(`SELECT pu.id,pu.label_code,pu.net_grams,pu.packed_at,pu.use_by,pb.id AS batch_id,
    pb.state AS batch_state FROM pack_units pu JOIN production_batches pb ON pb.id=pu.batch_id
    WHERE pu.order_id=$1 ORDER BY pu.packed_at,pu.id`,[id]),
   pool.query(`SELECT ds.id AS stop_id,ds.status AS delivery_status,ds.stop_number,ds.arrived_at,ds.completed_at,
    dr.id AS run_id,dr.status AS run_status,dp.received_by,dp.received_at AS proof_received_at,dp.note AS proof_note
    FROM delivery_stops ds JOIN delivery_runs dr ON dr.id=ds.run_id
    LEFT JOIN delivery_proofs dp ON dp.stop_id=ds.id WHERE ds.order_id=$1`,[id])
  ]);
  return c.json({...order.rows[0],items:items.rows,packUnits:packs.rows,delivery:delivery.rows[0]??null});
 });
 app.post('/v1/orders',async c=>{
  if(!canAny(c.get('roles'),'orders:write'))return c.json(reject('Forbidden'),403);
  const parsed=orderSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid order',issues:parsed.error.flatten()},400);
  const data=parsed.data;try{localDate(data.deliveryDate)}catch{return c.json(reject('Invalid delivery date'),400);}
  if(data.event.eventType!=='ORDER_CREATED')return c.json(reject('Expected ORDER_CREATED audit event'),400);
  const requestFingerprint=JSON.stringify({
   kitchenId:data.kitchenId,slotId:data.slotId,deliveryDate:data.deliveryDate,
   items:[...data.items].sort((a,b)=>a.variantId.localeCompare(b.variantId)),
   promotionCode:data.promotionCode?.toUpperCase()??null,loyaltyPoints:data.loyaltyPoints??0
  });
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   // Lock the slot row to serialize reservations and capacity checks across processes.
   const slotQ=await client.query('SELECT * FROM delivery_slots WHERE id=$1 FOR UPDATE',[data.slotId]);
   const slot=slotQ.rows[0];if(!slot||!slot.active){await client.query('ROLLBACK');return c.json(reject('Slot unavailable'),422);}
   const existing=await client.query('SELECT id,request_fingerprint FROM orders WHERE organization_id=$1 AND idempotency_key=$2 FOR UPDATE',[c.get('organizationId'),data.idempotencyKey]);
   if(existing.rowCount){
    if(!existing.rows[0].request_fingerprint||existing.rows[0].request_fingerprint!==requestFingerprint){
     await client.query('ROLLBACK');
     return c.json(reject('This idempotency key was already used for a different or unverifiable order request. Start a new order.'),409);
    }
    await client.query('COMMIT');return c.json({id:existing.rows[0].id,replayed:true});
   }
   const kitchen=await client.query('SELECT id,zone_code,producer_organization_id FROM kitchens WHERE id=$1 AND organization_id=$2 AND active=true',[data.kitchenId,c.get('organizationId')]);
   if(!kitchen.rowCount||kitchen.rows[0].zone_code!==slot.zone_code||!kitchen.rows[0].producer_organization_id){await client.query('ROLLBACK');return c.json(reject('Kitchen, zone or producer assignment unavailable'),422);}
   if(clock().getTime()>=cutoffInstant(data.deliveryDate,{id:slot.id,label:slot.label,startMinute:slot.start_minute,endMinute:slot.end_minute,cutoffDayOffset:slot.cutoff_day_offset,cutoffMinute:slot.cutoff_minute,capacityOrders:slot.capacity_orders,active:slot.active}).getTime()){await client.query('ROLLBACK');return c.json(reject('Slot cutoff reached'),422);}
   const blackout=await client.query('SELECT 1 FROM slot_blackouts WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(blackout.rowCount){await client.query('ROLLBACK');return c.json(reject('Slot blackout'),422);}
   const count=await client.query('SELECT count(*)::int AS n FROM slot_reservations WHERE slot_id=$1 AND delivery_date=$2::date',[data.slotId,data.deliveryDate]);
   if(count.rows[0].n>=slot.capacity_orders){await client.query('ROLLBACK');return c.json(reject('Slot full'),409);}
   const ids=data.items.map(i=>i.variantId);
   if(new Set(ids).size!==ids.length){await client.query('ROLLBACK');return c.json(reject('Duplicate variant'),422);}
   const pricing=await loadContractPricing(client,c.get('organizationId'),kitchen.rows[0].producer_organization_id,data.kitchenId,data.deliveryDate,ids);
   if(!pricing){await client.query('ROLLBACK');return c.json(reject('No active commercial contract for this kitchen and delivery date'),409);}
   const prices=pricing.rules;
   if(prices.size!==ids.length||data.items.some(i=>{const v=prices.get(i.variantId);return !v||i.grams<v.minimum_grams||(i.grams-v.minimum_grams)%v.increment_grams!==0;})){await client.query('ROLLBACK');return c.json(reject('One or more products are not covered by an approved contract price or quantity rule'),422);}
   const subtotal=data.items.reduce((sum,item)=>sum+Math.round(prices.get(item.variantId)!.price_paise_per_kg*item.grams/1000),0);
   if(subtotal<Number(pricing.contract.minimum_order_value_paise)){await client.query('ROLLBACK');return c.json(reject('Order is below the contracted minimum order value'),422);}
   const deliveryFee=Number(pricing.contract.delivery_fee_paise);
   let discount=0,promotionId:string|null=null,promotionSnapshot:Record<string,unknown>|null=null,promotionStackingAllowed=false;
   if(data.promotionCode){
    const offerQ=await client.query('SELECT id,code,status,discount_type,discount_value,max_discount_paise,minimum_subtotal_paise,starts_at,ends_at,max_redemptions,per_buyer_limit,stacking_allowed FROM customer_offers WHERE producer_organization_id=$1 AND code=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,data.promotionCode.toUpperCase()]);
    if(!offerQ.rowCount){await client.query('ROLLBACK');return c.json(reject('Offer code is not valid for this supplier'),422);}
    const offer=offerQ.rows[0],now=clock();
    if(offer.status!=='ACTIVE'||new Date(offer.starts_at)>now||new Date(offer.ends_at)<=now){await client.query('ROLLBACK');return c.json(reject('This offer is not currently available'),409);}
    if(subtotal<Number(offer.minimum_subtotal_paise)){await client.query('ROLLBACK');return c.json(reject('Order does not meet the minimum value for this offer'),422);}
    const usage=await client.query('SELECT count(*)::int AS total,count(*) FILTER(WHERE buyer_organization_id=$2)::int AS buyer_total FROM offer_redemptions WHERE offer_id=$1 AND reversed_at IS NULL',[offer.id,c.get('organizationId')]);
    if(offer.max_redemptions!==null&&usage.rows[0].total>=offer.max_redemptions){await client.query('ROLLBACK');return c.json(reject('This offer has reached its redemption limit'),409);}
    if(usage.rows[0].buyer_total>=offer.per_buyer_limit){await client.query('ROLLBACK');return c.json(reject('Your organisation has already used this offer the maximum number of times'),409);}
    discount=offer.discount_type==='FIXED_PAISE'?Number(offer.discount_value):Math.floor(subtotal*Number(offer.discount_value)/10000);
    if(offer.max_discount_paise!==null)discount=Math.min(discount,Number(offer.max_discount_paise));
    discount=Math.min(subtotal,discount);
    if(discount<=0){await client.query('ROLLBACK');return c.json(reject('Offer does not produce a valid discount'),422);}
    promotionId=offer.id;promotionStackingAllowed=Boolean(offer.stacking_allowed);
    promotionSnapshot={code:offer.code,discountType:offer.discount_type,discountValue:offer.discount_value,discountPaise:discount};
   }
   let loyaltyPointsRedeemed=0,loyaltyDiscountPaise=0,loyaltyAccountId:string|null=null;
   if((data.loyaltyPoints??0)>0){
    if(promotionId&&!promotionStackingAllowed){await client.query('ROLLBACK');return c.json(reject('This offer cannot be combined with loyalty point redemption'),409);}
    loyaltyPointsRedeemed=data.loyaltyPoints??0;
    const program=await client.query("SELECT paise_per_point,minimum_redeem_points,maximum_discount_bps FROM loyalty_programs WHERE producer_organization_id=$1 AND status='ACTIVE' FOR UPDATE",[kitchen.rows[0].producer_organization_id]);
    if(!program.rowCount){await client.query('ROLLBACK');return c.json(reject('An approved loyalty programme is not active for this supplier'),409);}
    if(loyaltyPointsRedeemed<Number(program.rows[0].minimum_redeem_points)){await client.query('ROLLBACK');return c.json(reject('The points amount is below the minimum redemption requirement'),422);}
    const account=await client.query('SELECT id,balance_points FROM loyalty_accounts WHERE producer_organization_id=$1 AND buyer_organization_id=$2 FOR UPDATE',[kitchen.rows[0].producer_organization_id,c.get('organizationId')]);
    if(!account.rowCount||Number(account.rows[0].balance_points)<loyaltyPointsRedeemed){await client.query('ROLLBACK');return c.json(reject('Insufficient loyalty points balance'),409);}
    loyaltyAccountId=account.rows[0].id;
    loyaltyDiscountPaise=loyaltyPointsRedeemed*Number(program.rows[0].paise_per_point);
    const maxLoyaltyDiscount=Math.floor(subtotal*Number(program.rows[0].maximum_discount_bps)/10000);
    if(loyaltyDiscountPaise>maxLoyaltyDiscount||loyaltyDiscountPaise>subtotal-discount){await client.query('ROLLBACK');return c.json(reject('Requested points exceed the loyalty redemption limit for this order'),422);}
    discount+=loyaltyDiscountPaise;
   }
   const total=subtotal-discount+deliveryFee;
   const pricingSnapshot={contractId:pricing.contract.id,contractVersion:pricing.contract.version,subtotalPaise:subtotal,deliveryFeePaise:deliveryFee,discountPaise:discount,promotion:promotionSnapshot,loyaltyPointsRedeemed,loyaltyDiscountPaise,totalPaise:total,currency:'INR'};
   const inserted=await client.query('INSERT INTO orders(organization_id,kitchen_id,slot_id,delivery_date,idempotency_key,request_fingerprint,producer_organization_id,contract_id,contract_version,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot,promotion_id) VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) RETURNING id',[c.get('organizationId'),data.kitchenId,data.slotId,data.deliveryDate,data.idempotencyKey,requestFingerprint,kitchen.rows[0].producer_organization_id,pricing.contract.id,pricing.contract.version,subtotal,deliveryFee,discount,total,JSON.stringify(pricingSnapshot),promotionId]);
   const orderId:string=inserted.rows[0].id;
   for(const item of data.items){const v=prices.get(item.variantId)!;const amount=Math.round(v.price_paise_per_kg*item.grams/1000);
    const itemSnapshot={priceRuleId:v.id,pricePaisePerKg:v.price_paise_per_kg,minimumGrams:v.minimum_grams,incrementGrams:v.increment_grams,serviceDate:data.deliveryDate};
    await client.query('INSERT INTO order_items(order_id,variant_id,grams,price_paise_per_kg,line_total_paise,contract_price_rule_id,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[orderId,item.variantId,item.grams,v.price_paise_per_kg,amount,v.id,JSON.stringify(itemSnapshot)]);
   }
   if(promotionId)await client.query('INSERT INTO offer_redemptions(offer_id,producer_organization_id,buyer_organization_id,order_id,discount_paise) VALUES($1,$2,$3,$4,$5)',[promotionId,kitchen.rows[0].producer_organization_id,c.get('organizationId'),orderId,discount]);
   if(loyaltyAccountId&&loyaltyPointsRedeemed>0){
    await client.query("INSERT INTO loyalty_ledger(account_id,entry_type,points_delta,order_id,idempotency_key,note,created_by) VALUES($1,'REDEEM',$2,$3,$4,'Points redeemed on order confirmation',$5)",[loyaltyAccountId,-loyaltyPointsRedeemed,orderId,'REDEEM:'+orderId,c.get('userId')]);
    await client.query('UPDATE loyalty_accounts SET balance_points=balance_points-$2,updated_at=now() WHERE id=$1',[loyaltyAccountId,loyaltyPointsRedeemed]);
    await insertGeoEvent(client,{...data.event,eventType:'LOYALTY_POINTS_REDEEMED',subjectType:'LOYALTY_ACCOUNT',subjectId:loyaltyAccountId},c.get('organizationId'),c.get('userId'));
   }
   await client.query('INSERT INTO slot_reservations(slot_id,delivery_date,order_id) VALUES($1,$2::date,$3)',[data.slotId,data.deliveryDate,orderId]);
   await notifyOrganization(client,c.get('organizationId'),['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'],'ORDER','Order confirmed','Your FreshPrep order has been confirmed and is being prepared.','ORDER',orderId,'ORDER_CREATED:'+orderId,{orderId});
   await notifyOrganization(client,kitchen.rows[0].producer_organization_id,['SUPERADMIN','ADMIN','PROCUREMENT','SALES'],'ORDER','New customer order','A new customer order is ready for fulfilment.','ORDER',orderId,'NEW_ORDER:'+orderId,{orderId});
   await insertGeoEvent(client,{...data.event,subjectId:orderId},c.get('organizationId'),c.get('userId'));
   await client.query('COMMIT');return c.json({id:orderId,replayed:false},201);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.route('/v1',createRecurrenceRoutes(pool,clock));
 app.route('/v1',createCommercialRoutes(pool));
 app.route('/v1',createQuoteRoutes(pool,clock));
 app.route('/v1',createOrderLifecycleRoutes(pool,clock));
 app.route('/v1',createSupportRoutes(pool));
 app.route('/v1',createFinanceRoutes(pool));
 app.route('/v1',createOfferRoutes(pool));
 app.route('/v1',createLoyaltyRoutes(pool));
 app.route('/v1',createNotificationRoutes(pool));
 app.route('/v1',createRefundRoutes(pool));
 app.route('/v1',createCatalogAdminRoutes(pool));
 app.route('/v1',createAdminRoutes(pool));
 app.route('/v1',createOperationsRoutes(pool));
 app.route('/v1',createDeliveryExceptionRoutes(pool));
 app.route('/v1',createStaffBoardRoutes(pool));
 app.route('/',createMarketingRoutes(pool,clock));
 app.onError((err,c)=>{
  console.error(JSON.stringify({level:'error',event:'api_unhandled_error',requestId:c.get('requestId'),errorType:err.name||'Error'}));
  return c.json({error:'Internal server error',requestId:c.get('requestId')},500);
 });
 return app;
}
async function insertGeoEvent(client:PoolClient,event:z.infer<typeof geoEventSchema>,organizationId:string,userId:string){
 const location=event.location;
 const hasGeo='latitude' in location;
 await client.query(`INSERT INTO event_log(organization_id,actor_id,event_type,subject_type,subject_id,source,latitude,longitude,accuracy_meters,captured_at,consent_status,unavailable_reason,request_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[
 organizationId,userId,event.eventType,event.subjectType,event.subjectId,location.source,
 hasGeo?location.latitude:null,hasGeo?location.longitude:null,hasGeo?(location.accuracyMeters??null):null,
 hasGeo?location.capturedAt:null,location.consentStatus,hasGeo?null:location.unavailableReason,event.requestId??null,JSON.stringify(event.details)]);
}
