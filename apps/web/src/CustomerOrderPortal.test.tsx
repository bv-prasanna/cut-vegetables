import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import CustomerOrderPortal from './CustomerOrderPortal';
describe('customer ordering portal access and empty states',()=>{
 it('shows ordering, recurring and history navigation with clear role limitation',()=>{
  const html=renderToStaticMarkup(<CustomerOrderPortal token="test-token" base="/api" roles={[]} onLogout={()=>{}}/>);
  expect(html).toContain('Fresh preparation, on your schedule.');
  expect(html).toContain('One-time order');
  expect(html).toContain('Recurring supply');
  expect(html).toContain('Orders &amp; schedules');
  expect(html).toContain('Your role permits viewing orders but not creating or changing them.');
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('Refreshing…');
  expect(html).not.toContain('No orders yet.');
  expect(html).not.toContain('role="alert"');
 });
 it('renders product availability and order totals without inventing a catalogue',()=>{
  const html=renderToStaticMarkup(<CustomerOrderPortal token="test-token" base="/api" roles={['CUSTOMER_BUYER']} onLogout={()=>{}}/>);
  expect(html).toContain('PREPARATIONS AVAILABLE');
  expect(html).toContain('YOUR ORDERS');
  expect(html).toContain('RECURRING PLANS');
  expect(html).toContain('Estimated total incl. delivery');
 });
});
