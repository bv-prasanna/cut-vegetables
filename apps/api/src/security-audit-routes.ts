import {Hono} from 'hono';
import {z} from 'zod';
import type {Pool} from 'pg';
import type {Role} from './authorization.js';
import {BusinessFailure,respondError,logInternalError} from './ops-db.js';

type Env={Variables:{userId:string;organizationId:string;roles:Role[];requestId?:string}};
const eventTypes=[
 'LOGIN_SUCCEEDED','LOGIN_FAILED','LOGIN_THROTTLED',
 'SESSION_CREATED','SESSION_REVOKED','SESSIONS_REVOKED_OTHERS',
 'ORGANIZATION_SESSIONS_REVOKED','MFA_ENROLLED','MFA_ENABLED','MFA_DISABLED',
 'MFA_RECOVERY_CODES_REGENERATED','MFA_ENCRYPTION_KEY_ROTATED',
 'PASSWORD_CHANGED','PASSWORD_RESET_REQUESTED','PASSWORD_RESET_COMPLETED',
 'INVITATION_CREATED','INVITATION_ACCEPTED','USER_ROLE_CHANGED','STAFF_ACCOUNT_CREATED','CUSTOMER_ACCOUNT_CREATED','FINANCE_INVOICE_PROVISIONAL_CREATED','FINANCE_RECEIPT_RECORDED','FINANCE_CREDIT_NOTE_DRAFTED','FINANCE_CREDIT_NOTE_APPROVED','FINANCE_REFUND_REQUESTED','FINANCE_REFUND_STATUS_CHANGED'
] as const;
const outcomes=['SUCCESS','FAILURE','BLOCKED'] as const;
const cursorSchema=z.object({createdAt:z.string().datetime(),id:z.string().uuid()});

export function createSecurityAuditRoutes(pool:Pool){
 const app=new Hono<Env>();
 app.onError((err,c)=>{
  const error=respondError(err);
  if(error.status===500)logInternalError('security-audit-routes',err,c.get('requestId'));
  return c.json(error.status===500?{error:error.message,requestId:c.get('requestId')}:{error:error.message},error.status);
 });
 app.get('/security-events',async c=>{
  if(!c.get('roles').includes('SUPERADMIN'))throw new BusinessFailure(403,'Forbidden');
  const query=c.req.query();
  const rawLimit=query.limit??'50';
  if(!/^\d{1,3}$/.test(rawLimit))throw new BusinessFailure(400,'Invalid result limit');
  const limit=Number(rawLimit);
  if(limit<1||limit>100)throw new BusinessFailure(400,'Result limit must be between 1 and 100');
  if(query.eventType&&!eventTypes.includes(query.eventType as typeof eventTypes[number]))throw new BusinessFailure(400,'Invalid event type');
  if(query.outcome&&!outcomes.includes(query.outcome as typeof outcomes[number]))throw new BusinessFailure(400,'Invalid outcome');
  const values:unknown[]=[c.get('organizationId')],where=['organization_id=$1'];
  if(query.eventType){values.push(query.eventType);where.push('event_type=$'+values.length);}
  if(query.outcome){values.push(query.outcome);where.push('outcome=$'+values.length);}
  if(query.from){
   const parsed=z.string().datetime().safeParse(query.from);
   if(!parsed.success)throw new BusinessFailure(400,'Invalid from timestamp');
   values.push(parsed.data);where.push('created_at>=$'+values.length);
  }
  if(query.to){
   const parsed=z.string().datetime().safeParse(query.to);
   if(!parsed.success)throw new BusinessFailure(400,'Invalid to timestamp');
   values.push(parsed.data);where.push('created_at<=$'+values.length);
  }
  if(query.cursor){
   let decoded:unknown;
   try{decoded=JSON.parse(Buffer.from(query.cursor,'base64url').toString('utf8'));}
   catch{throw new BusinessFailure(400,'Invalid pagination cursor');}
   const parsed=cursorSchema.safeParse(decoded);
   if(!parsed.success)throw new BusinessFailure(400,'Invalid pagination cursor');
   values.push(parsed.data.createdAt,parsed.data.id);
   const position=values.length-1;
   where.push('(created_at<$'+position+' OR (created_at=$'+position+' AND id<$'+(position+1)+'))');
  }
  values.push(limit+1);
  const result=await pool.query(
   'SELECT id,organization_id,created_at,event_type,outcome,actor_user_id,target_user_id,session_id,source_ip_hash,user_agent_hash,request_id,details FROM security_audit_events WHERE '+where.join(' AND ')+' ORDER BY created_at DESC,id DESC LIMIT $'+values.length,
   values
  );
  const hasMore=result.rows.length>limit,events=result.rows.slice(0,limit),last=events[events.length-1];
  const nextCursor=hasMore&&last?Buffer.from(JSON.stringify({createdAt:new Date(last.created_at).toISOString(),id:last.id})).toString('base64url'):null;
  return c.json({events,hasMore,nextCursor});
 });
 return app;
}
