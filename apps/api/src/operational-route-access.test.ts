import {describe,it,expect} from 'vitest';
import {Hono} from 'hono';
import type {Pool} from 'pg';
import type {Role} from './authorization.js';
import {createCommercialRoutes} from './commercial-routes.js';
import {createDeliveryExceptionRoutes} from './delivery-exception-routes.js';
import {createOperationsRoutes} from './ops-routes.js';
import {createOrderLifecycleRoutes} from './order-lifecycle-routes.js';
import {createQuoteRoutes} from './quote-routes.js';
import {createRecurrenceRoutes} from './recurrence-routes.js';
import {createStaffBoardRoutes} from './staff-query-routes.js';
import {createCatalogAdminRoutes} from './catalog-admin.js';

type Env={Variables:{userId:string;organizationId:string;roles:Role[]}};
const userId='11111111-1111-4111-8111-111111111111';
const organizationId='22222222-2222-4222-8222-222222222222';
const id='33333333-3333-4333-8333-333333333333';
function pool():Pool{
 return {async query(){throw new Error('Unauthorized request must not reach PostgreSQL');}} as unknown as Pool;
}
function appFor(router:Hono<Env>){
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('userId',userId);c.set('organizationId',organizationId);c.set('roles',[]);await next();});
 app.route('/',router);
 return app;
}
async function forbidden(app:Hono<Env>,method:string,path:string){
 const response=await app.request(path,{method,headers:{'content-type':'application/json'},body:method==='GET'?undefined:'{}'});
 expect(response.status,method+' '+path).toBe(403);
}

describe('operational route authorization boundaries',()=>{
 it('requires contract, pricing and quote permissions on every commercial route',async()=>{
  const app=appFor(createCommercialRoutes(pool()));
  await forbidden(app,'GET','/admin/contracts/customers');
  await forbidden(app,'GET','/admin/contracts');
  await forbidden(app,'POST','/admin/contracts');
  await forbidden(app,'GET','/admin/contracts/'+id+'/prices');
  await forbidden(app,'POST','/admin/contracts/'+id+'/prices');
  await forbidden(app,'PATCH','/admin/contracts/'+id+'/prices/'+id+'/approve');
  await forbidden(app,'PATCH','/admin/contracts/'+id+'/status');
 });
 it('requires delivery permissions for attempts, exceptions and retry actions',async()=>{
  const app=appFor(createDeliveryExceptionRoutes(pool()));
  await forbidden(app,'GET','/delivery/stops/'+id+'/attempts');
  await forbidden(app,'GET','/delivery/orders/'+id+'/attempts');
  await forbidden(app,'POST','/ops/stops/'+id+'/exception');
  await forbidden(app,'POST','/ops/stops/'+id+'/retry');
 });
 it('requires operational grants for procurement, inventory, production, packing and dispatch',async()=>{
  const app=appFor(createOperationsRoutes(pool()));
  for(const path of ['/ops/suppliers','/ops/purchases','/ops/raw-lots','/ops/raw-lots/'+id+'/traceability','/ops/stops','/ops/summary','/ops/orders','/ops/batches','/ops/runs','/ops/audit'])
   await forbidden(app,'GET',path);
  const safeOptions=await app.request('/ops/action-options');
  expect(safeOptions.status).toBe(200);
  expect(await safeOptions.json()).toEqual({suppliers:[],purchases:[],vegetables:[],variants:[],rawLots:[],orders:[],batches:[],drivers:[],slots:[],runs:[],stops:[]});
  for(const path of ['/ops/suppliers','/ops/purchases','/ops/purchases/'+id+'/receive','/ops/batches','/ops/batches/'+id+'/complete','/ops/batches/'+id+'/qc','/ops/batches/'+id+'/rework','/ops/batches/'+id+'/pack','/ops/runs','/ops/runs/'+id+'/stops','/ops/stops/'+id+'/arrive','/ops/stops/'+id+'/complete'])
   await forbidden(app,'POST',path);
 });
 it('requires customer and staff permissions for order cancellation, quotes and recurring schedules',async()=>{
  const lifecycle=appFor(createOrderLifecycleRoutes(pool()));
  await forbidden(lifecycle,'POST','/orders/'+id+'/cancel');
  const quotes=appFor(createQuoteRoutes(pool()));
  await forbidden(quotes,'POST','/quotes');
  await forbidden(quotes,'GET','/quotes');
  await forbidden(quotes,'GET','/quotes/'+id);
  await forbidden(quotes,'GET','/admin/quotes');
  await forbidden(quotes,'POST','/admin/quotes/'+id+'/propose');
  await forbidden(quotes,'POST','/quotes/'+id+'/accept');
  await forbidden(quotes,'POST','/quotes/'+id+'/reject');
  const recurrence=appFor(createRecurrenceRoutes(pool()));
  await forbidden(recurrence,'GET','/admin/recurrences');
  await forbidden(recurrence,'GET','/recurrences');
  await forbidden(recurrence,'POST','/recurrences');
  await forbidden(recurrence,'PATCH','/recurrences/'+id);
  await forbidden(recurrence,'POST','/recurrences/'+id+'/skips');
  await forbidden(recurrence,'POST','/admin/recurrences/generate');
 });
 it('requires production, packing, delivery and catalogue grants for board and catalogue routes',async()=>{
  const boards=appFor(createStaffBoardRoutes(pool()));
  await forbidden(boards,'GET','/ops/production-plan');
  await forbidden(boards,'GET','/ops/production-summary');
  await forbidden(boards,'GET','/ops/packing-board');
  await forbidden(boards,'GET','/ops/delivery-board');
  const catalog=appFor(createCatalogAdminRoutes(pool()));
  await forbidden(catalog,'GET','/admin/vegetables');
  await forbidden(catalog,'GET','/admin/variants');
  await forbidden(catalog,'GET','/admin/slots');
  await forbidden(catalog,'POST','/admin/vegetables');
  await forbidden(catalog,'POST','/admin/variants');
  await forbidden(catalog,'PATCH','/admin/variants/'+id);
  await forbidden(catalog,'POST','/admin/slots');
  await forbidden(catalog,'PATCH','/admin/slots/'+id);
 });
});
