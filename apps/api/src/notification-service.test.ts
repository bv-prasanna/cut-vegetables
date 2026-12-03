import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {notifyOrganization} from './notification-service.js';
const organization='22222222-2222-4222-8222-222222222222';
describe('organization notification fan-out',()=>{
 it('does no database work when no recipient roles are supplied',async()=>{
  let calls=0;
  const tx={async query(){calls++;return {rows:[],rowCount:0};}} as unknown as PoolClient;
  expect(await notifyOrganization(tx,organization,[],'ORDER','Title','Body','ORDER','order-1','dedupe')).toBe(0);
  expect(calls).toBe(0);
 });
 it('returns zero when an organization has no active matching recipients',async()=>{
  const tx={async query(){return {rows:[],rowCount:0};}} as unknown as PoolClient;
  expect(await notifyOrganization(tx,organization,['CUSTOMER_ADMIN'],'ORDER','Title','Body','ORDER','order-1','dedupe')).toBe(0);
 });
 it('deduplicates notifications and honours per-category in-app preferences',async()=>{
  const calls:{sql:string;args:unknown[]}[]=[];
  const tx={async query(sql:string,args:unknown[]=[]){calls.push({sql,args});if(sql.startsWith('SELECT DISTINCT'))return {rows:[{user_id:'user-1'},{user_id:'user-2'}],rowCount:2};return {rows:calls.length===2?[{id:'notification-1'}]:[],rowCount:calls.length===2?1:0};}} as unknown as PoolClient;
  const count=await notifyOrganization(tx,organization,['CUSTOMER_ADMIN','CUSTOMER_BUYER'],'FINANCE','Credit approved','A credit note is approved','CREDIT_NOTE','credit-1','CREDIT_NOTE_APPROVED:credit-1',{status:'APPROVED'});
  expect(count).toBe(1);
  expect(calls).toHaveLength(3);
  expect(calls[0].args).toEqual([organization,['CUSTOMER_ADMIN','CUSTOMER_BUYER']]);
  expect(calls[1].args[0]).toBe('user-1');
  expect(calls[1].args[8]).toBe(JSON.stringify({status:'APPROVED'}));
  expect(calls[2].args[0]).toBe('user-2');
 });
});
