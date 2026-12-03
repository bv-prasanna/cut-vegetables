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
function harness(router:Hono<Env>){
 let databaseCalls=0;
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{
  c.set('userId',userId);c.set('organizationId',organizationId);c.set('roles',[]);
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
});
