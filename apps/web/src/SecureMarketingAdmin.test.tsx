import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import SecureMarketingAdmin from './SecureMarketingAdmin';
describe('secure marketing loading and access messaging',()=>{
 it('does not present empty content registers before the first API response',()=>{
  const html=renderToStaticMarkup(<SecureMarketingAdmin base="/api" token="test-token" onSessionExpired={()=>{}}/>);
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('Loading banners…');
  expect(html).toContain('Loading announcements…');
  expect(html).not.toContain('No hero banners are configured.');
  expect(html).not.toContain('No announcements are configured.');
 });
});
