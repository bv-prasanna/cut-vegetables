import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import AccountLifecycle from './AccountLifecycle';
describe('account lifecycle screens',()=>{
 it('renders generic password recovery request guidance',()=>{
  const html=renderToStaticMarkup(<AccountLifecycle base="/api" mode="reset-request" token="" onBack={()=>{}}/>);
  expect(html).toContain('Reset your password');
  expect(html).toContain('If an active account matches');
  expect(html).toContain('Send reset link');
 });
 it('requires a valid reset token before enabling password submission',()=>{
  const html=renderToStaticMarkup(<AccountLifecycle base="/api" mode="reset-complete" token="" onBack={()=>{}}/>);
  expect(html).toContain('Choose a new password');
  expect(html).toContain('disabled=""');
 });
 it('allows an existing invitee to accept without changing their password',()=>{
  const html=renderToStaticMarkup(<AccountLifecycle base="/api" mode="invitation-accept" token={'x'.repeat(43)} onBack={()=>{}}/>);
  expect(html).toContain('Existing users can leave it blank');
  expect(html).toContain('Accept invitation');
 });
});
