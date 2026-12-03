import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import OfferAdmin from './OfferAdmin';
const props={base:'/api',token:'test-token',canApprove:false,onSessionExpired:()=>{}};
describe('offer administration UI states',()=>{
 it('explains draft-only creation and server-enforced discount eligibility',()=>{
  const html=renderToStaticMarkup(<OfferAdmin {...props}/>);
  expect(html).toContain('Offers &amp; coupon codes');
  expect(html).toContain('New offers start as drafts');
  expect(html).toContain('calculated and enforced by the order API');
  expect(html).toContain('Save offer draft');
  expect(html).toContain('Loading offers…');
  expect(html).not.toContain('No offers configured.');
 });
 it('keeps activation controls unavailable to non-approvers',()=>{
  const html=renderToStaticMarkup(<OfferAdmin {...props}/>);
  expect(html).not.toContain('Activate');
  expect(html).toContain('Coupon code');
  expect(html).toContain('Starts at');
  expect(html).toContain('Ends at');
  expect(html).toContain('Uses per customer');
 });
});
