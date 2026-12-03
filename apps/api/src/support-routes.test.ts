import {describe,it,expect} from 'vitest';
import {Hono} from 'hono';
import type {Pool} from 'pg';
import type {Role} from './authorization.js';
import {createSupportRoutes} from './support-routes.js';

type Env={Variables:{userId:string;organizationId:string;roles:Role[]}};
const userId='11111111-1111-4111-8111-111111111111';
const organizationId='22222222-2222-4222-8222-222222222222';
function appFor(roles:Role[]){
 const pool={async query(){throw new Error('Database should not be reached for invalid or forbidden requests');}} as unknown as Pool;
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('userId',userId);c.set('organizationId',organizationId);c.set('roles',roles);await next();});
 app.route('/',createSupportRoutes(pool));
 return app;
}
describe('support API authorization and validation',()=>{
 it('rejects support reads and decisions without the required grants',async()=>{
  const app=appFor([]);
  expect((await app.request('/support/cases')).status).toBe(403);
  expect((await app.request('/support/fulfilment')).status).toBe(403);
  expect((await app.request('/support/cases/'+organizationId,{method:'PATCH',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(403);
  expect((await app.request('/support/fulfilment/'+organizationId,{method:'PATCH',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(403);
 });
 it('validates customer case submissions before opening a database transaction',async()=>{
  const app=appFor(['SALES']);
  const response=await app.request('/support/cases',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  expect(response.status).toBe(400);
  expect(await response.json()).toHaveProperty('error');
 });
 it('validates support and fulfilment identifiers before database access',async()=>{
  const app=appFor(['ADMIN']);
  expect((await app.request('/support/cases/not-a-uuid',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({state:'RESOLVED',resolutionNote:'checked',resolutionType:'NO_ACTION'})})).status).toBe(400);
  expect((await app.request('/support/fulfilment/not-a-uuid',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:'COMPLETED',completionNote:'done'})})).status).toBe(400);
 });
});
