import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import AdminDashboard from './AdminDashboard';
describe('admin dashboard disclosure and navigation',()=>{
 it('clearly labels demo metrics and non-production operational controls',()=>{
  const html=renderToStaticMarkup(<AdminDashboard/>);
  expect(html).toContain('Admin Dashboard');
  expect(html).toContain('Development data only.');
  expect(html).toContain('not actual payments');
  expect(html).toContain('not yet live business operations');
  expect(html).toContain('Refresh data');
 });
 it('exposes all reporting sections with accessible navigation label',()=>{
  const html=renderToStaticMarkup(<AdminDashboard/>);
  expect(html).toContain('aria-label="Admin reporting sections"');
  for(const tab of ['Overview','Orders','Production','Delivery','Permissions'])expect(html).toContain(tab);
 });
});
