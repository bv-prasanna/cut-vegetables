// @vitest-environment jsdom
import React from 'react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import CustomerOrderPortal from './CustomerOrderPortal';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
function response(data:unknown,status=200){
 return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
}
function emptyFetch(){
 return vi.fn().mockImplementation((input:RequestInfo|URL)=>{
  const url=String(input);
  if(url.endsWith('/v1/finance/statements/me'))return Promise.resolve(response({entries:[],closingBalancePaise:0,currency:'INR'}));
  return Promise.resolve(response([]));
 });
}
describe('customer ordering interactions and feedback',()=>{
 it('validates one-time and recurring submissions and renders true empty history states',async()=>{
  const fetchMock=emptyFetch();vi.stubGlobal('fetch',fetchMock);
  render(<CustomerOrderPortal token="test-token" base="/api" roles={['CUSTOMER_BUYER']} onLogout={()=>{}}/>);
  await screen.findByText('Your catalogue is being prepared');
  fireEvent.click(screen.getByRole('button',{name:'Confirm order'}));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Choose your kitchen, delivery slot and at least one product.'));
  fireEvent.click(screen.getByRole('button',{name:'Recurring supply'}));
  fireEvent.click(screen.getByRole('button',{name:'Create recurring schedule'}));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Choose your kitchen, delivery slot and at least one product.'));
  fireEvent.click(screen.getByRole('button',{name:'Orders & schedules'}));
  expect(await screen.findByText('No orders yet.')).toBeTruthy();
  expect(screen.getByText('No recurring schedules.')).toBeTruthy();
  expect(screen.getByText('No quote requests yet.')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalled();
 });

 it('prepares a reorder with current catalogue pricing and a fresh delivery date',async()=>{
  vi.setSystemTime(new Date('2026-12-04T08:00:00Z'));
  const orderId='22222222-2222-4222-8222-222222222222';
  const variantId='33333333-3333-4333-8333-333333333333';
  const detail={id:orderId,kitchen_name:'Central Kitchen',slot_label:'Morning',delivery_date:'2026-12-03',state:'DELIVERED',subtotal_paise:25000,delivery_fee_paise:1500,discount_paise:0,total_paise:26500,items:[{variant_id:variantId,grams:2500,price_paise_per_kg:10000,line_total_paise:25000,sku:'POT-DIC-10',vegetable:'Potato',preparation:'DICED',size_kind:'numeric',size_number:10,size_unit:'mm',size_label:null}],packUnits:[],delivery:null};
  const fetchMock=vi.fn().mockImplementation((input:RequestInfo|URL)=>{
   const url=String(input);
   if(url.endsWith('/v1/finance/statements/me'))return Promise.resolve(response({entries:[],closingBalancePaise:0}));
   if(url.endsWith('/v1/orders'))return Promise.resolve(response([{id:orderId,kitchen_id:'k1',slot_id:'s1',delivery_date:'2026-12-03',state:'DELIVERED',created_at:'2026-12-03'}]));
   if(url.endsWith('/v1/orders/'+orderId))return Promise.resolve(response(detail));
   if(url.endsWith('/v1/kitchens'))return Promise.resolve(response([{id:'k1',name:'Central Kitchen',zone_code:'BLR-CENTRAL',address:'Bengaluru'}]));
   if(url.endsWith('/v1/delivery-slots'))return Promise.resolve(response([{id:'s1',zone_code:'BLR-CENTRAL',label:'Morning',start_minute:300,cutoff_day_offset:1,cutoff_minute:1380,capacity_orders:30}]));
   if(url.includes('/v1/catalog?'))return Promise.resolve(response([{id:variantId,vegetable:'Potato',preparation:'DICED',sku:'POT-DIC-10',size_kind:'numeric',size_number:'10',size_unit:'mm',size_label:null,price_paise_per_kg:12500,minimum_grams:500,increment_grams:250,image_url:'',delivery_fee_paise:1500}]));
   return Promise.resolve(response([]));
  });
  vi.stubGlobal('fetch',fetchMock);
  render(<CustomerOrderPortal token='test-token' base='/api' roles={['CUSTOMER_BUYER']} onLogout={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Orders & schedules'}));
  fireEvent.click(await screen.findByRole('button',{name:'View details'}));
  fireEvent.click(await screen.findByRole('button',{name:'Reorder these items'}));
  expect(await screen.findByText(/Reorder prepared for 2026-12-05/)).toBeTruthy();
  expect(screen.getByText('2.50 kg')).toBeTruthy();
  expect(screen.getByText('₹125.00')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('deliveryDate=2026-12-05'),expect.anything());
 });
 it('ends an expired customer session and displays a safe API error',async()=>{
  const fetchMock=vi.fn().mockResolvedValue(response({error:'expired'},401));
  vi.stubGlobal('fetch',fetchMock);
  const onLogout=vi.fn();
  render(<CustomerOrderPortal token="expired-token" base="/api" roles={['CUSTOMER_BUYER']} onLogout={onLogout}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('session has expired');
  await waitFor(()=>expect(onLogout).toHaveBeenCalled());
 });

 it('loads authenticated order details with cut lines, packed labels and proof of delivery',async()=>{
  const orderId='22222222-2222-4222-8222-222222222222';
  const detail={id:orderId,kitchen_name:'Central Kitchen',slot_label:'Morning',delivery_date:'2026-12-05',state:'DELIVERED',
   subtotal_paise:25000,delivery_fee_paise:1500,discount_paise:0,total_paise:26500,
   items:[{variant_id:'33333333-3333-4333-8333-333333333333',grams:2500,price_paise_per_kg:10000,line_total_paise:25000,sku:'POT-DIC-10',vegetable:'Potato',preparation:'DICED',size_kind:'numeric',size_number:10,size_unit:'mm',size_label:null}],
   packUnits:[{id:'44444444-4444-4444-8444-444444444444',label_code:'FP-LOT-001',net_grams:2500,packed_at:'2026-12-05T03:00:00Z',use_by:'2026-12-05',batch_state:'PACKED'}],
   delivery:{delivery_status:'DELIVERED',run_status:'COMPLETED',received_by:'Kitchen Manager',proof_received_at:'2026-12-05T05:00:00Z',proof_note:'Received in good condition',completed_at:'2026-12-05T05:00:00Z'}};
  const fetchMock=vi.fn().mockImplementation((input:RequestInfo|URL)=>{
   const url=String(input);
   if(url.endsWith('/v1/finance/statements/me'))return Promise.resolve(response({entries:[],closingBalancePaise:0}));
   if(url.endsWith('/v1/orders'))return Promise.resolve(response([{id:orderId,kitchen_id:'k1',slot_id:'s1',delivery_date:'2026-12-05',state:'DELIVERED',created_at:'2026-12-04'}]));
   if(url.endsWith('/v1/orders/'+orderId))return Promise.resolve(response(detail));
   return Promise.resolve(response([]));
  });
  vi.stubGlobal('fetch',fetchMock);
  render(<CustomerOrderPortal token="test-token" base="/api" roles={['CUSTOMER_BUYER']} onLogout={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Orders & schedules'}));
  fireEvent.click(await screen.findByRole('button',{name:'View details'}));
  expect(await screen.findByText('Central Kitchen · Morning')).toBeTruthy();
  expect(screen.getByText('POT-DIC-10 · 10 mm')).toBeTruthy();
  expect(screen.getByText('FP-LOT-001 · 2.5 kg · Use by 2026-12-05 · PACKED')).toBeTruthy();
  expect(screen.getByText('Received in good condition')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/v1/orders/'+orderId),expect.anything());
 });

});
