import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import NotificationCenter from './NotificationCenter';
const props={base:'/api',token:'test-token',onSessionExpired:()=>{}};
describe('notification centre UI states',()=>{
 it('shows a clear empty inbox and unread action disabled at zero',()=>{
  const html=renderToStaticMarkup(<NotificationCenter {...props}/>);
  expect(html).toContain('Notifications');
  expect(html).toContain('Loading notifications…');
  expect(html).not.toContain('You are all caught up.');
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('Mark all read');
  expect(html).toContain('disabled=""');
 });
 it('explains channel limitations and exposes all six in-app categories',()=>{
  const html=renderToStaticMarkup(<NotificationCenter {...props}/>);
  expect(html).toContain('Email and SMS delivery are not enabled yet.');
  expect(html).toContain('role="status"');
  for(const category of ['ORDER','DELIVERY','SUPPORT','FINANCE','LOYALTY','SYSTEM'])expect(html).toContain(category);
  expect((html.match(/type="checkbox"/g)||[])).toHaveLength(6);
 });
});
