import {Hono} from 'hono';
import {z} from 'zod';
import {randomBytes} from 'node:crypto';
import type {Pool} from 'pg';
import type {Role} from './authorization.js';
import {isRole} from './authorization.js';
import {digestToken,passwordHash} from './security.js';
import {writeSecurityAudit} from './security-audit.js';
import {resolveClientIp} from './client-ip.js';
import {clientLoginScope,loginLocked,consumeClientLoginAttempt} from './login-guard.js';
import {actionEmailHtml,actionUrl,emailDeliveryConfigured,sendTransactionalEmail} from './transactional-email.js';
type Env={Variables:{userId:string;organizationId:string;roles:Role[];requestId:string;sessionId:string}};
const genericReset={message:'If an active account matches that email address, password reset instructions will be sent.'};
const genericInvite={error:'Invitation is invalid, expired, or already used'};
const allowedInviteRoles=new Set(['ADMIN','SALES','PROCUREMENT','STORE','CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER','OPERATOR','PRODUCTION_SUPERVISOR','QC','PACKER','DISPATCH','DRIVER','FINANCE','MARKETING','AUDITOR']);
export function createAccountLifecycleRoutes(pool:Pool,clock:()=>Date=()=>new Date()){
 const app=new Hono<Env>();
 app.post('/auth/password-reset/request',async c=>{
  const p=z.object({email:z.string().email().max(254)}).safeParse(await c.req.json().catch(()=>null));
  if(!p.success)return c.json({error:'A valid email address is required'},400);
  const clientAddress=resolveClientIp(c.env,c.req.header('x-forwarded-for'),process.env.TRUSTED_PROXY_IPS||'');
  if(clientAddress){
   const scope=clientLoginScope(clientAddress);
   if(await loginLocked(pool,scope,clock())||await consumeClientLoginAttempt(pool,scope,clock()))return c.json({error:'Too many requests. Try again later.'},429);
  }
  if(!emailDeliveryConfigured())return c.json(genericReset,202);
  const user=await pool.query<{id:string;email:string}>('SELECT id,email FROM users WHERE lower(email)=lower($1) AND active=true',[p.data.email.trim().toLowerCase()]);
  if(!user.rowCount)return c.json(genericReset,202);
  const count=await pool.query<{count:string}>('SELECT count(*)::text AS count FROM password_reset_tokens WHERE user_id=$1 AND created_at>$2',[user.rows[0].id,new Date(clock().getTime()-3600000)]);
  if(Number(count.rows[0]?.count??0)>=3)return c.json(genericReset,202);
  const token=randomBytes(32).toString('base64url'),hash=digestToken(token);
  await pool.query('UPDATE password_reset_tokens SET consumed_at=$2 WHERE user_id=$1 AND consumed_at IS NULL',[user.rows[0].id,clock()]);
  await pool.query('INSERT INTO password_reset_tokens(user_id,token_hash,expires_at) VALUES($1,$2,$3)',[user.rows[0].id,hash,new Date(clock().getTime()+1800000)]);
  try{
   const url=actionUrl('/reset-password',token);
   const sent=await sendTransactionalEmail({to:user.rows[0].email,subject:'Reset your FreshPrep password',text:'Use this one-time link to reset your password. It expires in 30 minutes: '+url,html:actionEmailHtml('Reset your FreshPrep password','This one-time link expires in 30 minutes.',url)});
   if(!sent)await pool.query('UPDATE password_reset_tokens SET consumed_at=$2 WHERE token_hash=$1',[hash,clock()]);
  }catch{
   await pool.query('UPDATE password_reset_tokens SET consumed_at=$2 WHERE token_hash=$1',[hash,clock()]);
   console.error(JSON.stringify({level:'error',event:'password_reset_email_delivery_failed',requestId:c.get('requestId')}));
  }
  await writeSecurityAudit(pool,{actorUserId:null,targetUserId:user.rows[0].id,eventType:'PASSWORD_RESET_REQUESTED',outcome:'SUCCESS',requestId:c.get('requestId')});
  return c.json(genericReset,202);
 });
 app.post('/auth/password-reset/complete',async c=>{
  const p=z.object({token:z.string().min(32).max(200),newPassword:z.string().min(12).max(1024)}).safeParse(await c.req.json().catch(()=>null));
  if(!p.success)return c.json({error:'A valid reset token and a password of at least 12 characters are required'},400);
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query<{user_id:string}>('SELECT user_id FROM password_reset_tokens WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>$2 FOR UPDATE',[digestToken(p.data.token),clock()]);
   if(!found.rowCount){await client.query('ROLLBACK');return c.json({error:'Reset link is invalid, expired, or already used'},400);}
   const userId=found.rows[0].user_id;
   const updated=await client.query('UPDATE users SET password_hash=$2,email_verified_at=COALESCE(email_verified_at,$3) WHERE id=$1 AND active=true',[userId,passwordHash(p.data.newPassword),clock()]);
   if(!updated.rowCount){await client.query('ROLLBACK');return c.json({error:'Reset link is invalid, expired, or already used'},400);}
   await client.query('UPDATE password_reset_tokens SET consumed_at=$2 WHERE user_id=$1 AND consumed_at IS NULL',[userId,clock()]);
   await client.query('UPDATE auth_sessions SET revoked_at=$2 WHERE user_id=$1 AND revoked_at IS NULL',[userId,clock()]);
   await client.query('DELETE FROM auth_mfa_challenges WHERE user_id=$1',[userId]);
   await client.query('COMMIT');
   await writeSecurityAudit(pool,{actorUserId:userId,targetUserId:userId,eventType:'PASSWORD_RESET_COMPLETED',outcome:'SUCCESS',requestId:c.get('requestId')});
   return c.json({ok:true,message:'Password reset successfully. Sign in again.'});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
 });
 app.post('/v1/invitations',async c=>{
  const roles=c.get('roles');
  if(!roles.includes('SUPERADMIN')&&!roles.includes('ADMIN'))return c.json({error:'Forbidden'},403);
  const p=z.object({email:z.string().email().max(254),role:z.string().min(2).max(40)}).safeParse(await c.req.json().catch(()=>null));
  if(!p.success)return c.json({error:'Valid email and role are required'},400);
  const role=p.data.role.toUpperCase();
  if(!isRole(role)||!allowedInviteRoles.has(role)||(!roles.includes('SUPERADMIN')&&role==='ADMIN'))return c.json({error:'This role cannot be assigned by your account'},403);
  if(!emailDeliveryConfigured())return c.json({error:'Transactional email is not configured; invitation was not created'},503);
  const email=p.data.email.trim().toLowerCase();
  const existing=await pool.query<{id:string}>('SELECT id FROM users WHERE lower(email)=lower($1)',[email]);
  if(existing.rowCount){
   const member=await pool.query('SELECT 1 FROM memberships WHERE user_id=$1 AND organization_id=$2',[existing.rows[0].id,c.get('organizationId')]);
   if(member.rowCount)return c.json({error:'This user is already a member of the organisation'},409);
  }
  const token=randomBytes(32).toString('base64url'),tokenHash=digestToken(token),client=await pool.connect();
  let invitationId='';
  try{
   await client.query('BEGIN');
   await client.query('UPDATE organization_invitations SET revoked_at=$2 WHERE organization_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at<=$2',[c.get('organizationId'),clock()]);
   const result=await client.query<{id:string}>('INSERT INTO organization_invitations(organization_id,email,role,token_hash,invited_by,expires_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[c.get('organizationId'),email,role,tokenHash,c.get('userId'),new Date(clock().getTime()+172800000)]);
   invitationId=result.rows[0].id;await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
  let sent=false;
  try{const url=actionUrl('/accept-invitation',token);sent=await sendTransactionalEmail({to:email,subject:'You are invited to FreshPrep',text:'Accept your FreshPrep organisation invitation within 48 hours: '+url,html:actionEmailHtml('You are invited to FreshPrep','Accept this organisation invitation within 48 hours.',url)});}catch{sent=false;}
  if(!sent){await pool.query('UPDATE organization_invitations SET revoked_at=$2 WHERE id=$1',[invitationId,clock()]);await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'INVITATION_CREATED',outcome:'FAILURE',requestId:c.get('requestId'),details:{delivery:'FAILED'}});return c.json({error:'Invitation email could not be delivered. No active invitation remains.'},503);}
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'INVITATION_CREATED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{role}});
  return c.json({id:invitationId,email,role,expiresInHours:48},201);
 });
 app.get('/v1/invitations',async c=>{
  if(!c.get('roles').some(r=>r==='SUPERADMIN'||r==='ADMIN'))return c.json({error:'Forbidden'},403);
  const result=await pool.query('SELECT id,email,role,invited_by,expires_at,accepted_at,revoked_at,created_at FROM organization_invitations WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[c.get('organizationId')]);
  return c.json({invitations:result.rows});
 });
 app.delete('/v1/invitations/:id',async c=>{
  if(!c.get('roles').some(r=>r==='SUPERADMIN'||r==='ADMIN'))return c.json({error:'Forbidden'},403);
  const result=await pool.query('UPDATE organization_invitations SET revoked_at=$3 WHERE id=$1 AND organization_id=$2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id',[c.req.param('id'),c.get('organizationId'),clock()]);
  if(!result.rowCount)return c.json({error:'Invitation not found or already used'},404);
  await writeSecurityAudit(pool,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'INVITATION_CREATED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{action:'REVOKED'}});
  return c.json({ok:true});
 });
 app.post('/auth/invitations/accept',async c=>{
  const p=z.object({token:z.string().min(32).max(200),password:z.string().min(12).max(1024).optional()}).safeParse(await c.req.json().catch(()=>null));
  if(!p.success)return c.json(genericInvite,400);
  const client=await pool.connect();let userId='',organizationId='';
  try{
   await client.query('BEGIN');
   const inv=await client.query<{id:string;organization_id:string;email:string;role:string;invited_by:string}>('SELECT id,organization_id,email,role,invited_by FROM organization_invitations WHERE token_hash=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>$2 FOR UPDATE',[digestToken(p.data.token),clock()]);
   if(!inv.rowCount){await client.query('ROLLBACK');return c.json(genericInvite,400);}
   organizationId=inv.rows[0].organization_id;const email=inv.rows[0].email;
   const inviter=await client.query<{active:boolean;authorized:boolean}>('SELECT u.active,EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.organization_id=$2 AND m.role IN (\'SUPERADMIN\',\'ADMIN\')) AS authorized FROM users u WHERE u.id=$1',[inv.rows[0].invited_by,inv.rows[0].organization_id]);
   if(!inviter.rowCount||!inviter.rows[0].active||!inviter.rows[0].authorized){await client.query('UPDATE organization_invitations SET revoked_at=$2 WHERE id=$1',[inv.rows[0].id,clock()]);await client.query('COMMIT');return c.json(genericInvite,400);}
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[email]);
   const user=await client.query<{id:string;active:boolean}>('SELECT id,active FROM users WHERE lower(email)=lower($1) FOR UPDATE',[email]);
   if(user.rowCount&&!user.rows[0].active){await client.query('ROLLBACK');return c.json(genericInvite,400);}
   if(!user.rowCount&&!p.data.password){await client.query('ROLLBACK');return c.json({error:'A password of at least 12 characters is required to create your account'},400);}
   if(user.rowCount)userId=user.rows[0].id;
   else{const created=await client.query<{id:string}>('INSERT INTO users(email,password_hash,email_verified_at) VALUES($1,$2,$3) RETURNING id',[email,passwordHash(p.data.password!),clock()]);userId=created.rows[0].id;}
   await client.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at,$2) WHERE id=$1',[userId,clock()]);
   await client.query('INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[organizationId,userId,inv.rows[0].role]);
   await client.query('UPDATE organization_invitations SET accepted_at=$2 WHERE id=$1',[inv.rows[0].id,clock()]);
   await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
  await writeSecurityAudit(pool,{organizationId,actorUserId:userId,targetUserId:userId,eventType:'INVITATION_ACCEPTED',outcome:'SUCCESS',requestId:c.get('requestId')});
  return c.json({ok:true,message:'Invitation accepted. Sign in to continue.'});
 });
 return app;
}
