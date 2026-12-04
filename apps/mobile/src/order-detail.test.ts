import {describe,it,expect} from 'vitest';
import {orderDetailTotals,canCancelCustomerOrder} from './order-detail';
describe('mobile customer order detail summary',()=>{
 it('calculates verified line quantities and totals without using historical pricing as a new quote',()=>{
  expect(orderDetailTotals({subtotal_paise:25000,delivery_fee_paise:1500,discount_paise:500,total_paise:26000,items:[{grams:1250,line_total_paise:12500,price_paise_per_kg:10000,sku:'A'},{grams:1250,line_total_paise:12500,price_paise_per_kg:10000,sku:'B'}]})).toEqual({subtotal:25000,delivery:1500,discount:500,total:26000,lineCount:2,totalGrams:2500});
 });
 it('rejects invalid negative or non-finite order amounts',()=>{
  expect(()=>orderDetailTotals({subtotal_paise:-1,delivery_fee_paise:0,discount_paise:0,total_paise:0,items:[]})).toThrow('Invalid order detail amounts');
  expect(()=>orderDetailTotals({subtotal_paise:0,delivery_fee_paise:0,discount_paise:0,total_paise:NaN,items:[]})).toThrow('Invalid order detail amounts');
 });
});

describe('mobile customer order cancellation eligibility',()=>{
 it('allows only authorised customer roles to cancel confirmed orders',()=>{
  expect(canCancelCustomerOrder('CONFIRMED',['CUSTOMER_BUYER'])).toBe(true);
  expect(canCancelCustomerOrder('CONFIRMED',['CUSTOMER_ADMIN'])).toBe(true);
  expect(canCancelCustomerOrder('CONFIRMED',['CUSTOMER_VIEWER'])).toBe(false);
  expect(canCancelCustomerOrder('DISPATCHED',['CUSTOMER_BUYER'])).toBe(false);
  expect(canCancelCustomerOrder('CANCELLED',['SUPERADMIN'])).toBe(false);
 });
});
