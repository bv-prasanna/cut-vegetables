import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import SecurePortal from './SecurePortal';
describe('secure portal sign-in and access messaging',()=>{
 it('shows the authenticated business portal sign-in requirements',()=>{
  const html=renderToStaticMarkup(<SecurePortal onHome={()=>{}}/>);
  expect(html).toContain('SECURE BUSINESS PORTAL');
  expect(html).toContain('Welcome back');
  expect(html).toContain('Email address');
  expect(html).toContain('Password');
  expect(html).toContain('Organisation ID');
  expect(html).toContain('Sign in securely');
  expect(html).toContain('aria-label="FreshPrep home"');
 });
 it('sets expectations for unavailable self-service recovery without displaying a false success',()=>{
  const html=renderToStaticMarkup(<SecurePortal onHome={()=>{}}/>);
  expect(html).toContain('Forgot your password?');
  expect(html).not.toContain('Public registration and self-service password recovery are not yet available.');
  expect(html).not.toContain('role="status"');
  expect(html).not.toContain('Signing in…');
 });
});
