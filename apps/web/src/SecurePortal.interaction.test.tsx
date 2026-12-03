// @vitest-environment jsdom
import React from 'react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import SecurePortal from './SecurePortal';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
describe('secure portal sign-in interactions',()=>{
 it('maps rejected credentials to a safe sign-in message without creating a session',async()=>{
  const fetchMock=vi.fn().mockResolvedValue(new Response(JSON.stringify({error:'invalid credentials'}),{status:401,headers:{'content-type':'application/json'}}));
  vi.stubGlobal('fetch',fetchMock);
  render(<SecurePortal onHome={()=>{}}/>);
  fireEvent.change(screen.getByLabelText('Email address'),{target:{value:'operator@example.com'}});
  fireEvent.change(screen.getByLabelText('Password'),{target:{value:'wrong-password'}});
  fireEvent.change(screen.getByLabelText(/Organisation ID/),{target:{value:'22222222-2222-4222-8222-222222222222'}});
  fireEvent.submit(screen.getByRole('button',{name:'Sign in securely'}).closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toContain('Email, password or organisation ID is incorrect.');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toContain('/auth/login');
 });

 it('returns to the public home page from the branded portal control',()=>{
  const onHome=vi.fn();
  render(<SecurePortal onHome={onHome}/>);
  fireEvent.click(screen.getByLabelText('FreshPrep home'));
  expect(onHome).toHaveBeenCalledTimes(1);
 });
});
