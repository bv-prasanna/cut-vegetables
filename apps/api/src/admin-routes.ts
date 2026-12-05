import {Hono,type Context} from 'hono';
import {z} from 'zod';
import type {Pool} from 'pg';
import {passwordHash} from './security.js';
import {writeSecurityAudit} from './security-audit.js';
import {permissions,canAny,isRole,type Role} from './authorization.js';
import {inTransaction,BusinessFailure,respondError,recordEvent,systemEvent,logInternalError} from './ops-db.js';

type Env={Variables:{userId:string;organizationId:string;roles:Role[];requestId?:string}};
const roles=z.array(z.string().refine(isRole,{message:'Unknown role'})).min(1).max(4)
 .refine(items=>new Set(items).size===items.length,{message:'Duplicate role'});
const password=z.string().min(12).max(1024);
const roleUpdateSchema=z.object({roles});
const staffSchema=z.object({
 email:z.string().email().max(254),password,roles
});
const customerSchema=z.object({
 organizationName:z.string().trim().min(2).max(160),
 contactEmail:z.string().email().max(254),contactPassword:password,
 kitchenName:z.string().trim().min(2).max(160),
 address:z.string().trim().min(10).max(500),
 zoneCode:z.string().trim().min(2).max(100)
});
function authorizedAdmin(c:Context<Env>):void {
 if(!canAny(c.get('roles'),'users:manage'))throw new BusinessFailure(403,'Only administrators may manage accounts');
}
export function createAdminRoutes(pool:Pool){
 const app=new Hono<Env>();
 app.onError((err,c)=>{
  const e=respondError(err);
  if(e.status===500)logInternalError('admin-routes',err,c.get('requestId'));
  return c.json(e.status===500?{error:e.message,requestId:c.get('requestId')}:{error:e.message},e.status);
 });
 app.get('/admin/roles',c=>{
  authorizedAdmin(c);
  return c.json(Object.entries(permissions).map(([role,grants])=>({role,permissions:grants})));
 });
 app.get('/admin/staff',async c=>{
  authorizedAdmin(c);
  const q=await pool.query(`SELECT u.id,u.email,u.active,ARRAY_AGG(m.role ORDER BY m.role) AS roles
   FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.organization_id=$1
   GROUP BY u.id,u.email,u.active ORDER BY u.email LIMIT 250`,[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.post('/admin/staff',async c=>{
  authorizedAdmin(c);
  const input=staffSchema.safeParse(await c.req.json().catch(()=>null));
  if(!input.success)return c.json({error:'Invalid staff account',issues:input.error.flatten()},400);
  const isSuper=c.get('roles').includes('SUPERADMIN');
  const allowed=isSuper?new Set(Object.keys(permissions)):new Set(
   ['SALES','PROCUREMENT','STORE','OPERATOR','PRODUCTION_SUPERVISOR','QC','PACKER','DISPATCH','DRIVER','FINANCE','MARKETING','AUDITOR']
  );
  if(input.data.roles.some(role=>!allowed.has(role)))return c.json({error:'Role grant requires Super Admin'},403);
  const created=await inTransaction(pool,async tx=>{
   const result=await tx.query<{id:string}>(`INSERT INTO users(email,password_hash)
    VALUES(lower($1),$2) ON CONFLICT(email) DO NOTHING RETURNING id`,[
     input.data.email.trim(),passwordHash(input.data.password)
    ]);
   if(!result.rowCount)throw new BusinessFailure(409,'This email already has an account');
   const userId=result.rows[0].id;
   for(const role of input.data.roles){
    await tx.query('INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,$3)',[
      c.get('organizationId'),userId,role
    ]);
   }
   await recordEvent(tx,c.get('organizationId'),c.get('userId'),
    systemEvent('STAFF_ACCOUNT_CREATED','USER',userId),'STAFF_ACCOUNT_CREATED','USER',userId);
   await writeSecurityAudit(tx,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:userId,eventType:'STAFF_ACCOUNT_CREATED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{roles:input.data.roles.join(',')}});
   return {id:userId,email:input.data.email.trim().toLowerCase(),roles:input.data.roles};
  });
  return c.json(created,201);
 });
 app.patch('/admin/staff/:userId/roles',async c=>{
  authorizedAdmin(c);
  const parsed=roleUpdateSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'A valid role list is required',issues:parsed.error.flatten()},400);
  const isSuper=c.get('roles').includes('SUPERADMIN');
  const staffRoles=new Set(['SALES','PROCUREMENT','STORE','OPERATOR','PRODUCTION_SUPERVISOR','QC','PACKER','DISPATCH','DRIVER','FINANCE','MARKETING','AUDITOR','CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER']);
  if(parsed.data.roles.some(role=>role==='SUPERADMIN'||(!isSuper&&(!staffRoles.has(role)||role==='ADMIN'))))return c.json({error:'Role grant requires Super Admin or is not assignable'},403);
  const targetId=c.req.param('userId');
  if(targetId===c.get('userId'))return c.json({error:'Administrators cannot change their own roles'},409);
  const result=await inTransaction(pool,async tx=>{
   const user=await tx.query<{id:string;active:boolean}>('SELECT id,active FROM users WHERE id=$1 FOR UPDATE',[targetId]);
   if(!user.rowCount)return null;
   const current=await tx.query<{role:string}>('SELECT role FROM memberships WHERE user_id=$1 AND organization_id=$2 FOR UPDATE',[targetId,c.get('organizationId')]);
   if(!current.rowCount)return null;
   const currentRoles=current.rows.map(row=>row.role);
   if(!isSuper&&currentRoles.some(role=>role==='ADMIN'||role==='SUPERADMIN'))throw new BusinessFailure(403,'Only Super Admin may change an administrator account');
   if(currentRoles.includes('SUPERADMIN')&&!parsed.data.roles.includes('SUPERADMIN')){
    const remaining=await tx.query<{count:string}>('SELECT count(*)::text AS count FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND m.role=\'SUPERADMIN\' AND u.active=true AND m.user_id<>$2',[c.get('organizationId'),targetId]);
    if(Number(remaining.rows[0]?.count??0)===0)throw new BusinessFailure(409,'The organisation must retain at least one active Super Admin');
   }
   await tx.query('DELETE FROM memberships WHERE user_id=$1 AND organization_id=$2',[targetId,c.get('organizationId')]);
   for(const role of parsed.data.roles)await tx.query('INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,$3)',[c.get('organizationId'),targetId,role]);
   await writeSecurityAudit(tx,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),targetUserId:targetId,eventType:'USER_ROLE_CHANGED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{previousRoles:currentRoles.join(','),newRoles:parsed.data.roles.join(',')}});
   return {previousRoles:currentRoles,newRoles:parsed.data.roles};
  });
  if(!result)return c.json({error:'Staff account not found in this organisation'},404);
  return c.json({userId:targetId,roles:result.newRoles});
 });
 app.get('/admin/customers',async c=>{
  authorizedAdmin(c);
  const result=await pool.query(`SELECT k.id AS kitchen_id,k.name AS kitchen_name,k.address,k.zone_code,
    org.id AS organization_id,org.name AS organization_name,k.active
    FROM kitchens k JOIN organizations org ON org.id=k.organization_id
    WHERE k.producer_organization_id=$1 ORDER BY org.name,k.name LIMIT 250`,[c.get('organizationId')]);
  return c.json(result.rows);
 });
 app.post('/admin/customers',async c=>{
  authorizedAdmin(c);
  const parsed=customerSchema.safeParse(await c.req.json().catch(()=>null));
  if(!parsed.success)return c.json({error:'Invalid customer registration',issues:parsed.error.flatten()},400);
  const data=parsed.data;
  const created=await inTransaction(pool,async tx=>{
   const kind=await tx.query<{kind:string}>('SELECT kind FROM organizations WHERE id=$1',[c.get('organizationId')]);
   if(kind.rows[0]?.kind!=='PRODUCER')throw new BusinessFailure(403,'Staff organization must be a producer');
   const org=await tx.query<{id:string}>(`INSERT INTO organizations(name,kind) VALUES($1,'CUSTOMER') RETURNING id`,[data.organizationName]);
   const user=await tx.query<{id:string}>(`INSERT INTO users(email,password_hash)
    VALUES(lower($1),$2) ON CONFLICT(email) DO NOTHING RETURNING id`,[
     data.contactEmail.trim(),passwordHash(data.contactPassword)
    ]);
   if(!user.rowCount)throw new BusinessFailure(409,'Customer email is already registered');
   await tx.query(`INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,'CUSTOMER_ADMIN')`,[
    org.rows[0].id,user.rows[0].id
   ]);
   const kitchen=await tx.query<{id:string}>(`INSERT INTO kitchens(organization_id,producer_organization_id,name,address,zone_code)
    VALUES($1,$2,$3,$4,$5) RETURNING id`,[
    org.rows[0].id,c.get('organizationId'),data.kitchenName,data.address,data.zoneCode
   ]);
   await recordEvent(tx,c.get('organizationId'),c.get('userId'),
    systemEvent('CUSTOMER_KITCHEN_CREATED','KITCHEN',kitchen.rows[0].id),
    'CUSTOMER_KITCHEN_CREATED','KITCHEN',kitchen.rows[0].id);
   await writeSecurityAudit(tx,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'CUSTOMER_ACCOUNT_CREATED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{customerOrganizationId:org.rows[0].id,kitchenId:kitchen.rows[0].id}});
   return {organizationId:org.rows[0].id,kitchenId:kitchen.rows[0].id,contactEmail:data.contactEmail.toLowerCase()};
  });
  return c.json(created,201);
 });
 app.get('/admin/overview',async c=>{
  authorizedAdmin(c);
  const org=c.get('organizationId');
  const [staff,customers,orders]=await Promise.all([
   pool.query<{count:number}>('SELECT count(DISTINCT user_id)::int AS count FROM memberships WHERE organization_id=$1',[org]),
   pool.query<{count:number}>('SELECT count(*)::int AS count FROM kitchens WHERE producer_organization_id=$1 AND active=true',[org]),
   pool.query<{state:string;count:number}>(`SELECT state,count(*)::int AS count FROM orders WHERE producer_organization_id=$1 GROUP BY state`,[org])
  ]);
  return c.json({staff:staff.rows[0]?.count??0,activeKitchens:customers.rows[0]?.count??0,ordersByState:orders.rows});
 });
 app.get('/admin/insights',async c=>{
  authorizedAdmin(c);
  const org=c.get('organizationId');
  const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
  // Producer-scoped PostgreSQL aggregation. Booked amounts are NOT recognised revenue.
  const [summary,daily,topCuts,slots,events]=await Promise.all([
   pool.query<{upcoming_orders:number;exception_orders:number;booked_paise:string;customer_count:number}>([
    "SELECT COUNT(*) FILTER (WHERE delivery_date >= $2::date AND o.state NOT IN ('CANCELLED','DELIVERED'))::int AS upcoming_orders,",
    "COUNT(*) FILTER (WHERE o.state='EXCEPTION')::int AS exception_orders,",
    "COALESCE(SUM(COALESCE(t.amount,0)) FILTER (WHERE o.state<>'CANCELLED'),0)::text AS booked_paise,",
    "COUNT(DISTINCT o.organization_id)::int AS customer_count",
    "FROM orders o LEFT JOIN (SELECT order_id,SUM(line_total_paise) AS amount FROM order_items GROUP BY order_id) t ON t.order_id=o.id",
    "WHERE o.producer_organization_id=$1"
   ].join(' '),[org,today]),
   pool.query<{date:string;orders:number;grams:string;booked_paise:string}>([
    "SELECT o.delivery_date::text AS date,COUNT(*)::int AS orders,",
    "COALESCE(SUM(t.grams),0)::text AS grams,COALESCE(SUM(t.amount),0)::text AS booked_paise",
    "FROM orders o LEFT JOIN (SELECT order_id,SUM(grams) AS grams,SUM(line_total_paise) AS amount",
    "FROM order_items GROUP BY order_id) t ON t.order_id=o.id",
    "WHERE o.producer_organization_id=$1 AND o.delivery_date >= $2::date",
    "AND o.delivery_date < ($2::date + INTERVAL '15 days') AND o.state<>'CANCELLED'",
    "GROUP BY o.delivery_date ORDER BY o.delivery_date"
   ].join(' '),[org,today]),
   pool.query<{name:string;grams:string;orders:number}>([
    "SELECT v.name||' · '||pv.method_code||' · '||",
    "(CASE WHEN pv.size_kind='numeric' THEN pv.size_number::text||' '||pv.size_unit ELSE pv.size_label END) AS name,",
    "SUM(oi.grams)::text AS grams,COUNT(DISTINCT o.id)::int AS orders",
    "FROM orders o JOIN order_items oi ON oi.order_id=o.id",
    "JOIN product_variants pv ON pv.id=oi.variant_id JOIN vegetables v ON v.id=pv.vegetable_id",
    "WHERE o.producer_organization_id=$1 AND o.delivery_date >= $2::date",
    "AND o.delivery_date < ($2::date + INTERVAL '15 days') AND o.state<>'CANCELLED'",
    "GROUP BY pv.id,v.name,pv.method_code,pv.size_kind,pv.size_number,pv.size_unit,pv.size_label",
    "ORDER BY SUM(oi.grams) DESC LIMIT 8"
   ].join(' '),[org,today]),
   pool.query<{date:string;label:string;orders:number;capacity:number}>([
    "SELECT o.delivery_date::text AS date,ds.label,COUNT(*)::int AS orders,ds.capacity_orders AS capacity",
    "FROM orders o JOIN delivery_slots ds ON ds.id=o.slot_id",
    "WHERE o.producer_organization_id=$1 AND o.delivery_date >= $2::date",
    "AND o.delivery_date < ($2::date + INTERVAL '8 days') AND o.state<>'CANCELLED'",
    "GROUP BY o.delivery_date,ds.id,ds.label,ds.capacity_orders,ds.start_minute",
    "ORDER BY o.delivery_date,ds.start_minute LIMIT 30"
   ].join(' '),[org,today]),
   pool.query<{event_type:string;subject_type:string;created_at:string}>([
    "SELECT event_type,subject_type,occurred_at AS created_at FROM event_log",
    "WHERE organization_id=$1 ORDER BY occurred_at DESC LIMIT 12"
   ].join(' '),[org])
  ]);
  const num=(value:unknown)=>Number(value??0)||0;
  const m=summary.rows[0];
  return c.json({
   asOf:today,
   metrics:{upcomingOrders:num(m?.upcoming_orders),exceptionOrders:num(m?.exception_orders),
    bookedValuePaise:num(m?.booked_paise),customersWithOrders:num(m?.customer_count)},
   daily:daily.rows.map(x=>({date:x.date,orders:num(x.orders),grams:num(x.grams),bookedPaise:num(x.booked_paise)})),
   topCuts:topCuts.rows.map(x=>({name:x.name,grams:num(x.grams),orders:num(x.orders)})),
   slots:slots.rows.map(x=>({date:x.date,label:x.label,orders:num(x.orders),capacity:num(x.capacity)})),
   recentEvents:events.rows
  });
 });
 app.get('/delivery-slots',async c=>{
  if(!canAny(c.get('roles'),'catalog:read')&&!canAny(c.get('roles'),'orders:read'))
   return c.json({error:'Forbidden'},403);
  const q=await pool.query(`SELECT id,label,zone_code,start_minute,end_minute,cutoff_day_offset,cutoff_minute,capacity_orders
   FROM delivery_slots WHERE active=true ORDER BY start_minute LIMIT 100`);
  return c.json(q.rows);
 });
 app.get('/kitchens',async c=>{
  if(!canAny(c.get('roles'),'orders:write')&&!canAny(c.get('roles'),'orders:read'))
   return c.json({error:'Forbidden'},403);
  const q=await pool.query('SELECT id,name,address,zone_code FROM kitchens WHERE organization_id=$1 AND active=true ORDER BY name',
    [c.get('organizationId')]);
  return c.json(q.rows);
 });
 return app;
}
