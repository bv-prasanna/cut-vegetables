import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import ContractAdmin from './ContractAdmin';
describe('buyer contracts and price books workspace',()=>{
 it('renders the commercial contract, price-rule and quote workflows',()=>{
  const html=renderToStaticMarkup(<ContractAdmin base="/api" token="test-token" canManage={false} onSessionExpired={()=>{}}/>);
  expect(html).toContain('Buyer contracts &amp; price books');
  expect(html).toContain('Create buyer contract');
  expect(html).toContain('Contract register');
  expect(html).toContain('Approved and proposed price rules');
  expect(html).toContain('No price rules yet.');
  expect(html).toContain('Buyer quote requests');
  expect(html).toContain('No buyer quote requests are waiting.');
 });
 it('does not expose approval actions before contract rules are loaded',()=>{
  const html=renderToStaticMarkup(<ContractAdmin base="/api" token="test-token" canManage={false} onSessionExpired={()=>{}}/>);
  expect(html).not.toContain('Activate contract');
  expect(html).not.toContain('>Approve<');
 });
});
