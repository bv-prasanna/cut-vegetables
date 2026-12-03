// @vitest-environment jsdom
import React from 'react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import FinanceAdmin from './FinanceAdmin';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
function response(data:unknown,status=200){
 return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
}
const summary={invoices:{invoice_count:0,invoiced_paise:0,outstanding_paise:0},receipts:{received_paise:0,receipt_count:0},credits:{approved_credit_paise:0},taxInvoiceIssuingEnabled:false};
const aging={asOf:'2026-12-03',basis:'Contractual due date',rows:[],totalOutstandingPaise:0,currency:'INR'};

describe('finance workspace form validation interactions',()=>{
 it('validates receipt, credit, refund and loyalty forms before sending mutations',async()=>{
  const fetchMock=vi.fn().mockImplementation((input:RequestInfo|URL)=>{
   const url=String(input);
   if(url.endsWith('/v1/finance/summary'))return Promise.resolve(response(summary));
   if(url.endsWith('/v1/finance/receivables/aging'))return Promise.resolve(response(aging));
   if(url.endsWith('/v1/admin/loyalty/program'))return Promise.resolve(response(null));
   return Promise.resolve(response([]));
  });
  vi.stubGlobal('fetch',fetchMock);
  render(<FinanceAdmin base="/api" token="test-token" onSessionExpired={()=>{}}/>);
  await screen.findByText('No invoices recorded yet.');

  const submit=(heading:string)=>{
   const section=screen.getByRole('heading',{name:heading}).closest('section');
   const form=section?.querySelector('form');
   expect(form).not.toBeNull();
   fireEvent.submit(form!);
  };
  const expectError=async(message:string)=>{
   await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain(message));
  };

  submit('Record customer receipt');
  await expectError('Select a customer and enter a valid amount.');
  submit('Credit note');
  await expectError('Choose an invoice, amount and reason');
  submit('Refund requests');
  await expectError('Select a resolved refund case, amount and reason.');
  submit('Loyalty programme');
  await expectError('Complete all loyalty programme values.');
  submit('Customer points accounts');
  await expectError('Select a customer and provide a points adjustment reason.');
  expect(fetchMock).toHaveBeenCalledTimes(8);
 });
});
