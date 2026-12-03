import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import SupportAdmin from './SupportAdmin';
const props={base:'/api',token:'test-token',canResolve:false,onSessionExpired:()=>{}};
describe('support workspace access and status UI',()=>{
 it('shows the case queue, filter and refresh control',()=>{
  const html=renderToStaticMarkup(<SupportAdmin {...props}/>);
  expect(html).toContain('Complaints, shortages &amp; returns');
  expect(html).toContain('Supplier-side case queue');
  expect(html).toContain('Case status');
  expect(html).toContain('Loading…');
  expect(html).toContain('disabled=""');
  expect(html).toContain('Loading cases…');
  expect(html).not.toContain('No cases in this view');
 });
 it('does not render resolver-only resupply and replacement queue for read-only users',()=>{
  const html=renderToStaticMarkup(<SupportAdmin {...props}/>);
  expect(html).not.toContain('Approved resupply &amp; replacement queue');
  expect(html).not.toContain('Resolve');
  expect(html).not.toContain('Reject');
 });
});
