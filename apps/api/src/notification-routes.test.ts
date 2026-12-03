import {describe,it,expect} from 'vitest';
import {Hono} from 'hono';
import type {Pool} from 'pg';
import type {Role} from './authorization.js';
import {createNotificationRoutes} from './notification-routes.js';

type Env={Variables:{userId:string;organizationId:string;roles:Role[]}};
const userId='11111111-1111-4111-8111-111111111111';
const organizationId='22222222-2222-4222-8222-222222222222';
function harness(query:(sql:string,args:unknown[])=>unknown){
 const pool={async query(sql:string,args:unknown[]=[]){return query(sql,args);}} as unknown as Pool;
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('userId',userId);c.set('organizationId',organizationId);c.set('roles',['SUPERADMIN']);await next();});
 app.route('/',createNotificationRoutes(pool));
 return app;
}
const notification={id:'33333333-3333-4333-8333-333333333333',category:'ORDER',title:'Order updated',body:'Your order changed',read_at:null};
describe('notification API routes',()=>{
 it('lists only the signed-in user notifications and unread count',async()=>{
  const calls:{sql:string;args:unknown[]}[]=[];
  const app=harness((sql,args)=>{calls.push({sql,args});return sql.includes('count(*)')?{rows:[{unread_count:2}],rowCount:1}:{rows:[notification],rowCount:1};});
  const response=await app.request('/notifications?unreadOnly=true');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({items:[notification],unreadCount:2});
  expect(calls).toHaveLength(2);
  expect(calls.every(c=>c.args[0]===userId)).toBe(true);
  expect(calls.find(c=>c.sql.includes('FROM notifications'))?.args[1]).toBe(true);
 });
 it('validates notification IDs and enforces recipient ownership',async()=>{
  const app=harness(()=>({rows:[],rowCount:0}));
  expect((await app.request('/notifications/not-a-uuid/read',{method:'PATCH'})).status).toBe(400);
  expect((await app.request('/notifications/33333333-3333-4333-8333-333333333333/read',{method:'PATCH'})).status).toBe(404);
  const owned=harness(()=>({rows:[{id:notification.id,read_at:'2026-12-03T10:00:00Z'}],rowCount:1}));
  const response=await owned.request('/notifications/'+notification.id+'/read',{method:'PATCH'});
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({id:notification.id});
 });
 it('marks all unread notifications as read for the current user only',async()=>{
  let args:unknown[]=[];
  const app=harness((_sql,a)=>{args=a;return {rows:[{id:'a'},{id:'b'}],rowCount:2};});
  const response=await app.request('/notifications/read-all',{method:'POST'});
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({markedRead:2});
  expect(args).toEqual([userId]);
 });
 it('reads and updates valid in-app preferences and rejects invalid inputs',async()=>{
  const app=harness((sql)=>sql.startsWith('INSERT')?{rows:[{category:'FINANCE',in_app_enabled:false}],rowCount:1}:{rows:[],rowCount:0});
  expect((await app.request('/notifications/preferences')).status).toBe(200);
  expect((await app.request('/notifications/preferences/INVALID',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({inAppEnabled:true})})).status).toBe(400);
  expect((await app.request('/notifications/preferences/FINANCE',{method:'PUT',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(400);
  const updated=await app.request('/notifications/preferences/FINANCE',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({inAppEnabled:false})});
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({category:'FINANCE',in_app_enabled:false});
 });
});
