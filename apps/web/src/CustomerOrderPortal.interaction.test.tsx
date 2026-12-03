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

 it('ends an expired customer session and displays a safe API error',async()=>{
  const fetchMock=vi.fn().mockResolvedValue(response({error:'expired'},401));
  vi.stubGlobal('fetch',fetchMock);
  const onLogout=vi.fn();
  render(<CustomerOrderPortal token="expired-token" base="/api" roles={['CUSTOMER_BUYER']} onLogout={onLogout}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('session has expired');
  await waitFor(()=>expect(onLogout).toHaveBeenCalled());
 });
});
