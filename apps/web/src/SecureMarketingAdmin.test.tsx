import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import SecureMarketingAdmin from './SecureMarketingAdmin';
describe('secure marketing workspace UI',()=>{
 it('explains authenticated scheduling and accessible hero content requirements',()=>{
  const html=renderToStaticMarkup(<SecureMarketingAdmin base="/api" token="test-token"/>);
  expect(html).toContain('Marketing content management');
  expect(html).toContain('Authenticated, scheduled content.');
  expect(html).toContain('Publish hero banner');
  expect(html).toContain('Descriptive alt text');
  expect(html).toContain('Publish announcement');
  expect(html).toContain('No hero banners are configured.');
  expect(html).toContain('No announcements are configured.');
 });
});
