import {createHash} from 'node:crypto';
type AuditQueryable={query:(...args:any[])=>Promise<any>};

export type SecurityAuditEvent={
 organizationId?:string|null;
 actorUserId?:string|null;
 targetUserId?:string|null;
 sessionId?:string|null;
 eventType:'LOGIN_SUCCEEDED'|'LOGIN_FAILED'|'LOGIN_THROTTLED'|'SESSION_CREATED'|'SESSION_REVOKED'|'SESSIONS_REVOKED_OTHERS'|'ORGANIZATION_SESSIONS_REVOKED'|'MFA_ENROLLED'|'MFA_ENABLED'|'MFA_DISABLED'|'MFA_RECOVERY_CODES_REGENERATED'|'MFA_ENCRYPTION_KEY_ROTATED'|'PASSWORD_CHANGED'|'PASSWORD_RESET_REQUESTED'|'PASSWORD_RESET_COMPLETED'|'INVITATION_CREATED'|'INVITATION_ACCEPTED'|'USER_ROLE_CHANGED'|'STAFF_ACCOUNT_CREATED'|'CUSTOMER_ACCOUNT_CREATED'|'FINANCE_INVOICE_PROVISIONAL_CREATED'|'FINANCE_RECEIPT_RECORDED'|'FINANCE_CREDIT_NOTE_DRAFTED'|'FINANCE_CREDIT_NOTE_APPROVED'|'FINANCE_REFUND_REQUESTED'|'FINANCE_REFUND_STATUS_CHANGED';
 outcome:'SUCCESS'|'FAILURE'|'BLOCKED';
 sourceIp?:string|null;
 userAgent?:string|null;
 requestId?:string|null;
 details?:Record<string,string|number|boolean|null>;
};
const hash=(value:string|undefined|null)=>value?createHash('sha256').update(value).digest('hex'):null;

/** Never stores raw IPs, user agents, credentials, tokens, or exception messages. */
export async function writeSecurityAudit(pool:AuditQueryable,event:SecurityAuditEvent):Promise<void>{
 await pool.query(`INSERT INTO security_audit_events(
  organization_id,actor_user_id,target_user_id,session_id,event_type,outcome,
  source_ip_hash,user_agent_hash,request_id,details
 ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,[
  event.organizationId??null,event.actorUserId??null,event.targetUserId??null,event.sessionId??null,
  event.eventType,event.outcome,hash(event.sourceIp),hash(event.userAgent),event.requestId??null,
  JSON.stringify(event.details??{})
 ]);
}
