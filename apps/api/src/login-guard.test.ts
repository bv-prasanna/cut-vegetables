import {describe,it,expect} from 'vitest';
import {loginScope,clientLoginScope} from './login-guard.js';
describe('login throttle keys',()=>{
 it('normalizes email case and whitespace',()=>{
  expect(loginScope(' A@Example.com ','org-1')).toBe(loginScope('a@example.com','org-1'));
 });
 it('separates independent organizations',()=>{
  expect(loginScope('a@example.com','org-1')).not.toBe(loginScope('a@example.com','org-2'));
 });
 it('does not store raw email in scope key',()=>{
  expect(loginScope('a@example.com','org-1')).not.toContain('a@example.com');
 });
 it('hashes client IP scopes with a separate namespace',()=>{
  expect(clientLoginScope('203.0.113.1')).not.toContain('203.0.113.1');
  expect(clientLoginScope('203.0.113.1')).not.toBe(loginScope('203.0.113.1','org'));
 });
});
