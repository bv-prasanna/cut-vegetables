import {describe,it,expect} from 'vitest';
import {Hono} from 'hono';
import type {Pool} from 'pg';
import type {Role} from './authorization.js';
import {createFinanceRoutes} from './finance-routes.js';
import {createOfferRoutes} from './offer-routes.js';
import {createRefundRoutes} from './refund-routes.js';
import {createLoyaltyRoutes} from './loyalty-routes.js';

type Env={Variables:{userId:string;organizationId:string;roles:Role[]}};
const userId='11111111-1111-4111-8111-111111111111';
const organizationId='22222222-2222-4222-8222-222222222222';
function harness(router:Hono<Env>,roles:Role[]=[]){
 let databaseCalls=0;
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{
  c.set('userId',userId);c.set('organizationId',organizationId);c.set('roles',roles);
  await next();
 });
 app.route('/',router);
 return {app,databaseCalls:()=>databaseCalls};
}
function poolWithoutAccess():Pool{
 return {async query(){throw new Error('Database must not be reached before authorization');}} as unknown as Pool;
}
async function denied(app:Hono<Env>,method:string,path:string,body?:unknown){
 const response=await app.request(path,{
  method,
  headers:body===undefined?undefined:{'content-type':'application/json'},
  body:body===undefined?undefined:JSON.stringify(body)
 });
 expect(response.status,method+' '+path).toBe(403);
 expect(await response.json()).toHaveProperty('error');
}

describe('finance, offers, refunds and loyalty authorization boundaries',()=>{
 it('blocks every finance endpoint before database access for a role without finance grants',async()=>{
  const app=harness(createFinanceRoutes(poolWithoutAccess())).app;
  await denied(app,'GET','/finance/statements/me');
  await denied(app,'GET','/finance/statements/'+organizationId);
  await denied(app,'GET','/finance/summary');
  await denied(app,'GET','/finance/receivables/aging');
  await denied(app,'GET','/finance/ready-orders');
  await denied(app,'GET','/finance/invoices');
  await denied(app,'POST','/finance/invoices/from-order/'+organizationId,{});
  await denied(app,'POST','/finance/receipts',{});
  await denied(app,'POST','/finance/invoices/'+organizationId+'/credit-notes',{});
  await denied(app,'PATCH','/finance/credit-notes/'+organizationId+'/approve',{});
 });
 it('blocks offer administration and promotion validation without their distinct grants',async()=>{
  const app=harness(createOfferRoutes(poolWithoutAccess())).app;
  await denied(app,'GET','/admin/offers');
  await denied(app,'POST','/admin/offers',{});
  await denied(app,'PATCH','/admin/offers/'+organizationId+'/status',{});
  await denied(app,'GET','/promotions/validate?code=SAVE10&kitchenId='+organizationId);
 });
 it('blocks refund registers, customer statements and mutations without finance grants',async()=>{
  const app=harness(createRefundRoutes(poolWithoutAccess())).app;
  await denied(app,'GET','/finance/refunds');
  await denied(app,'GET','/finance/refunds/candidates');
  await denied(app,'GET','/finance/refunds/me');
  await denied(app,'POST','/finance/refunds',{});
  await denied(app,'PATCH','/finance/refunds/'+organizationId,{});
 });
 it('blocks loyalty configuration, review, account and adjustment routes without their grants',async()=>{
  const app=harness(createLoyaltyRoutes(poolWithoutAccess())).app;
  await denied(app,'GET','/admin/loyalty/program');
  await denied(app,'PUT','/admin/loyalty/program',{});
  await denied(app,'PATCH','/admin/loyalty/program/approve',{});
  await denied(app,'GET','/loyalty/me');
  await denied(app,'GET','/admin/loyalty/accounts');
  await denied(app,'POST','/admin/loyalty/adjustments',{});
 });
 it('validates finance IDs, date ranges and request payloads after permission succeeds',async()=>{
  const app=harness(createFinanceRoutes(poolWithoutAccess()),['FINANCE']).app;
  expect((await app.request('/finance/statements/not-a-uuid')).status).toBe(400);
  expect((await app.request('/finance/statements/me?from=2026-12-31&to=2026-01-01')).status).toBe(400);
  expect((await app.request('/finance/invoices/from-order/not-a-uuid',{method:'POST'})).status).toBe(400);
  expect((await app.request('/finance/receipts',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
  expect((await app.request('/finance/invoices/not-a-uuid/credit-notes',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
  expect((await app.request('/finance/credit-notes/not-a-uuid/approve',{method:'PATCH'})).status).toBe(400);
 });
 it('validates offer draft fields and approval resource IDs without touching the database',async()=>{
  const marketing=harness(createOfferRoutes(poolWithoutAccess()),['MARKETING']).app;
  expect((await marketing.request('/admin/offers',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
  const approver=harness(createOfferRoutes(poolWithoutAccess()),['ADMIN']).app;
  expect((await approver.request('/admin/offers/not-a-uuid/status',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:'ACTIVE'})})).status).toBe(400);
  const buyer=harness(createOfferRoutes(poolWithoutAccess()),['CUSTOMER_BUYER']).app;
  expect((await buyer.request('/promotions/validate?code=bad%20code&kitchenId='+organizationId)).status).toBe(400);
 });
 it('validates refund IDs and request transitions for finance users',async()=>{
  const app=harness(createRefundRoutes(poolWithoutAccess()),['FINANCE']).app;
  expect((await app.request('/finance/refunds',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
  expect((await app.request('/finance/refunds/not-a-uuid',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:'APPROVED'})})).status).toBe(400);
 });
 it('validates loyalty programme and manual adjustment inputs for finance reviewers',async()=>{
  const app=harness(createLoyaltyRoutes(poolWithoutAccess()),['FINANCE']).app;
  expect((await app.request('/admin/loyalty/program',{method:'PUT',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
  expect((await app.request('/admin/loyalty/adjustments',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
 });

});
