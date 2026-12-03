import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {loadContractPricing} from './commercial-pricing.js';
const buyer='11111111-1111-4111-8111-111111111111',producer='22222222-2222-4222-8222-222222222222',kitchen='33333333-3333-4333-8333-333333333333';
const contract={id:'44444444-4444-4444-8444-444444444444',version:3,minimum_order_value_paise:50000,delivery_fee_paise:2500,credit_limit_paise:null,payment_terms_days:14};
describe('effective contract pricing lookup',()=>{
 it('returns null when no active contract matches the buyer, producer, kitchen and date',async()=>{
  const calls:string[]=[];
  const client={async query(sql:string){calls.push(sql);return {rows:[],rowCount:0};}} as unknown as PoolClient;
  expect(await loadContractPricing(client,buyer,producer,kitchen,'2026-12-03',['55555555-5555-4555-8555-555555555555'])).toBeNull();
  expect(calls).toHaveLength(1);
 });
 it('loads the effective contract and only approved effective price rules',async()=>{
  const calls:{sql:string;args:unknown[]}[]=[];
  const variant='55555555-5555-4555-8555-555555555555';
  const rule={id:'66666666-6666-4666-8666-666666666666',variant_id:variant,price_paise_per_kg:8200,minimum_grams:500,increment_grams:250,version:2};
  const client={async query(sql:string,args:unknown[]){calls.push({sql,args});return calls.length===1?{rows:[contract],rowCount:1}:{rows:[rule],rowCount:1};}} as unknown as PoolClient;
  const result=await loadContractPricing(client,buyer,producer,kitchen,'2026-12-03',[variant]);
  expect(result?.contract).toEqual(contract);
  expect(result?.rules.get(variant)).toEqual(rule);
  expect(calls[0].sql).toContain("status='ACTIVE'");
  expect(calls[1].sql).toContain("status='APPROVED'");
  expect(calls[1].args).toEqual([contract.id,[variant],'2026-12-03',kitchen]);
 });
});
