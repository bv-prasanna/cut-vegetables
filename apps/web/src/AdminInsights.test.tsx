import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import AdminInsights from './AdminInsights';
describe('admin insights page states',()=>{
 it('communicates loading state and that metrics are live rather than illustrative',()=>{
  const html=renderToStaticMarkup(<AdminInsights base="/api" token="test-token"/>);
  expect(html).toContain('Production &amp; delivery outlook');
  expect(html).toContain('Live PostgreSQL data for the next 14 days. No illustrative KPIs.');
  expect(html).toContain('Loading business insights…');
  expect(html).toContain('role="status"');
 });
});
