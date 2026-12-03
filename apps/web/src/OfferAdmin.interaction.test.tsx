// @vitest-environment jsdom
import React from 'react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import OfferAdmin from './OfferAdmin';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
const offer={id:'33333333-3333-4333-8333-333333333333',code:'WELCOME10',name:'Welcome offer',description:null,discount_type:'PERCENT_BPS' as const,discount_value:1000,minimum_subtotal_paise:10000,max_discount_paise:5000,starts_at:'2026-12-01T00:00:00.000Z',ends_at:'2027-01-01T00:00:00.000Z',max_redemptions:100,per_buyer_limit:1,status:'DRAFT',stacking_allowed:false};

function response(data:unknown,status=200){
 return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
}

describe('offer administration interactions',()=>{
 it('activates a draft only for an approver and confirms the server result',async()=>{
  const fetchMock=vi.fn()
   .mockResolvedValueOnce(response([offer]))
   .mockResolvedValueOnce(response({id:offer.id,status:'ACTIVE'}))
   .mockResolvedValueOnce(response([{...offer,status:'ACTIVE'}]));
  vi.stubGlobal('fetch',fetchMock);
  render(<OfferAdmin base="/api" token="test-token" canApprove={true} onSessionExpired={()=>{}}/>);
  await screen.findByText('WELCOME10');
  fireEvent.click(screen.getByRole('button',{name:'Activate'}));
  await screen.findByRole('status');
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(fetchMock.mock.calls[1][1]).toMatchObject({method:'PATCH'});
  expect(String(fetchMock.mock.calls[1][0])).toContain('/v1/admin/offers/'+offer.id+'/status');
  expect(screen.getByRole('status').textContent).toContain('Offer active.');
 });

 it('shows inline validation and does not send an invalid draft',async()=>{
  const fetchMock=vi.fn().mockResolvedValue(response([]));
  vi.stubGlobal('fetch',fetchMock);
  render(<OfferAdmin base="/api" token="test-token" canApprove={false} onSessionExpired={()=>{}}/>);
  await screen.findByText(/No offers configured/);
  const button=screen.getByRole('button',{name:'Save offer draft'});
  fireEvent.submit(button.closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toContain('Enter valid discount value and offer dates.');
  expect(fetchMock).toHaveBeenCalledTimes(1);
 });
});
