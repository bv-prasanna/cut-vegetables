import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import CatalogAdmin from './CatalogAdmin';
const props={base:'/api',token:'test-token',superadmin:false};
describe('catalogue and delivery slot UI states',()=>{
 it('shows read-only product master with clear variant fields',()=>{
  const html=renderToStaticMarkup(<CatalogAdmin {...props} mode="Catalogue"/>);
  expect(html).toContain('Product Master');
  expect(html).toContain('Read-only.');
  expect(html).toContain('Vegetable master');
  expect(html).toContain('New preparation variant');
  expect(html).toContain('Search SKU or vegetable');
  expect(html).not.toContain('Create product variant');
 });
 it('shows read-only delivery windows with cutoff and capacity context',()=>{
  const html=renderToStaticMarkup(<CatalogAdmin {...props} mode="Slots"/>);
  expect(html).toContain('Delivery Windows');
  expect(html).toContain('Configure windows, booking cutoff and capacity.');
  expect(html).toContain('Create delivery window');
  expect(html).toContain('Configured delivery windows');
  expect(html).not.toContain('Create slot');
 });
});
