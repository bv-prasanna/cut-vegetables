import {describe,it,expect,vi} from 'vitest';
import {Hono} from 'hono';
import type {Role} from './authorization.js';
import {createSecurityAuditRoutes} from './security-audit-routes.js';

const organizationId='22222222-2222-4222-8222-222222222222';
const actorId='11111111-1111-4111-8111-111111111111';
const event=(id:string,created_at:string)=>({id,organization_id:organizationId,created_at:new Date(created_at),event_type:'LOGIN_SUCCEEDED',outcome:'SUCCESS',actor_user_id:actorId,target_user_id:actorId,session_id:null,source_ip_hash:null,user_agent_hash:null,request_id:null,details:{authMethod:'PASSWORD'}});

function setup(roles:Role[],rows:unknown[]=[]){
 const query=vi.fn().mockResolvedValue({rows,rowCount:rows.length});
 const pool={query} as never;
 const app=new Hono<{Variables:{userId:string;organizationId:string;roles:Role[];requestId?:string}}>();
 app.use('*',async(c,next)=>{
  c.set('userId',actorId);c.set('organizationId',organizationId);c.set('roles',roles);
  await next();
 });
 app.route('/',createSecurityAuditRoutes(pool));
 return {app,query};
}
describe('Super Admin security audit query',()=>{
 it('returns only the authenticated organisation and uses bounded keyset pagination',async()=>{
  const first=event('11111111-1111-4111-8111-111111111111','2026-12-05T12:00:00.000Z');
  const second=event('22222222-2222-4222-8222-222222222222','2026-12-05T11:00:00.000Z');
  const {app,query}=setup(['SUPERADMIN'],[first,second]);
  const response=await app.request('/security-events?limit=1&eventType=LOGIN_SUCCEEDED&outcome=SUCCESS');
  expect(response.status).toBe(200);
  const body=await response.json() as {events:unknown[];hasMore:boolean;nextCursor:string|null};
  expect(body.events).toHaveLength(1);expect(body.hasMore).toBe(true);expect(body.nextCursor).toBeTruthy();
  const values=query.mock.calls[0][1] as unknown[];
  expect(values[0]).toBe(organizationId);expect(values[1]).toBe('LOGIN_SUCCEEDED');expect(values[2]).toBe('SUCCESS');expect(values[3]).toBe(2);
  const cursorResponse=await app.request('/security-events?limit=1&cursor='+encodeURIComponent(body.nextCursor!));
  expect(cursorResponse.status).toBe(200);
  expect(String(query.mock.calls[1][0])).toContain('created_at<');
  expect((query.mock.calls[1][1] as unknown[])[0]).toBe(organizationId);
 });
 it('rejects non-Super Admin access and invalid filters',async()=>{
  const {app}=setup(['ADMIN']);
  expect((await app.request('/security-events')).status).toBe(403);
  const superAdmin=setup(['SUPERADMIN']).app;
  expect((await superAdmin.request('/security-events?limit=101')).status).toBe(400);
  expect((await superAdmin.request('/security-events?eventType=NOT_ALLOWED')).status).toBe(400);
  expect((await superAdmin.request('/security-events?outcome=UNKNOWN')).status).toBe(400);
  expect((await superAdmin.request('/security-events?cursor=not-base64-json')).status).toBe(400);
 });
});
