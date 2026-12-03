// @vitest-environment jsdom
import React from 'react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
const {apiRequestMock}=vi.hoisted(()=>({apiRequestMock:vi.fn()}));
vi.mock('./api-errors',async importOriginal=>{
 const actual=await importOriginal<typeof import('./api-errors')>();
 return {...actual,apiRequest:apiRequestMock};
});
import SecureOperations from './SecureOperations';
const props={base:'/api',token:'test-token',date:'2026-12-04',onChanged:()=>{},onSessionExpired:()=>{}};
beforeEach(()=>{
 apiRequestMock.mockReset();
 apiRequestMock.mockImplementation(async(_base:string,path:string)=>{
  if(path==='/v1/ops/action-options')return {suppliers:[],purchases:[],vegetables:[],variants:[],rawLots:[],orders:[],batches:[],drivers:[],slots:[],runs:[],stops:[]};
  if(path.startsWith('/v1/ops/production-summary'))return [{
   variant_id:'variant-1',sku:'POT-DIC-10',vegetable:'Potato',preparation:'DICED',size:'10 mm',
   daily_required_grams:12000,order_count:3,input_grams:13000,qc_approved_grams:11500,packed_grams:8000,
   slot_breakdown:[
    {slotId:'slot-am',slot:'05:00–08:00',requiredGrams:7000,orderCount:2,inputGrams:8000,qcApprovedGrams:7000,packedGrams:5000},
    {slotId:'slot-pm',slot:'14:00–17:00',requiredGrams:5000,orderCount:1,inputGrams:5000,qcApprovedGrams:4500,packedGrams:3000}
   ]
  }];
  throw new Error('Unexpected API request: '+path);
 });
});
afterEach(()=>{cleanup();vi.clearAllMocks();});
describe('secure consolidated production board',()=>{
 it('loads authenticated daily SKU totals and displays each delivery-slot allocation',async()=>{
  render(<SecureOperations {...props} tab="Cutting" roles={['OPERATOR']}/>);
  expect(await screen.findByText('POT-DIC-10')).toBeTruthy();
  expect(screen.getByText((_,element)=>element?.textContent?.replace(/\\s+/g,' ').trim()==='Potato · DICED · 10 mm')).toBeTruthy();
  expect(screen.getByText((_,element)=>element?.textContent?.replace(/\\s+/g,' ').trim()==='05:00–08:00: 7 kg (2 orders)')).toBeTruthy();
  expect(screen.getByText((_,element)=>element?.textContent?.replace(/\\s+/g,' ').trim()==='14:00–17:00: 5 kg (1 orders)')).toBeTruthy();
  expect(apiRequestMock).toHaveBeenCalledWith('/api','/v1/ops/production-summary?date=2026-12-04',{token:'test-token'});
 });
 it('does not request the production summary for a role without production-read permission',()=>{
  render(<SecureOperations {...props} tab="Cutting" roles={['DRIVER']}/>);
  expect(apiRequestMock).not.toHaveBeenCalledWith('/api',expect.stringContaining('/v1/ops/production-summary'),expect.anything());
 });
});
