// @vitest-environment jsdom
import React from 'react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import SupportAdmin from './SupportAdmin';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
function response(data:unknown,status=200){
 return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
}
const caseRow={id:'33333333-3333-4333-8333-333333333333',case_number:42,order_id:'44444444-4444-4444-8444-444444444444',category:'QUALITY',description:'The cut size was inconsistent across the delivered pack.',requested_resolution:'REFUND',state:'OPEN',resolution_note:null,resolution_type:null,created_at:'2026-12-03T08:00:00.000Z',updated_at:'2026-12-03T08:00:00.000Z',order_items:[]};

describe('support workspace interactions',()=>{
 it('validates resolution notes before allowing a case to close',async()=>{
  const fetchMock=vi.fn().mockImplementation((input:RequestInfo|URL)=>{
   const url=String(input);
   return Promise.resolve(response(url.endsWith('/v1/support/cases')?[caseRow]:[]));
  });
  vi.stubGlobal('fetch',fetchMock);
  render(<SupportAdmin base="/api" token="test-token" canResolve={true} onSessionExpired={()=>{}}/>);
  await screen.findByText(caseRow.description);
  fireEvent.click(screen.getByRole('button',{name:'Resolve'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Add a resolution note of at least 5 characters');
  expect(fetchMock).toHaveBeenCalledTimes(2);
 });

 it('shows a safe error when the support queue cannot be loaded',async()=>{
  const fetchMock=vi.fn().mockResolvedValue(response({error:'Service unavailable'},503));
  vi.stubGlobal('fetch',fetchMock);
  render(<SupportAdmin base="/api" token="test-token" canResolve={false} onSessionExpired={()=>{}}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('temporarily unavailable');
 });
});
