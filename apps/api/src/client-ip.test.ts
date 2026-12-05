import {describe,it,expect} from 'vitest';
import {resolveClientIp} from './client-ip.js';

describe('client IP resolution',()=>{
 const env=(remoteAddress:string)=>({incoming:{socket:{remoteAddress}}});
 it('uses the socket peer and ignores forwarded headers from untrusted peers',()=>{
  expect(resolveClientIp(env('203.0.113.8'),'198.51.100.4','')).toBe('203.0.113.8');
 });
 it('accepts a forwarded address only from an explicitly trusted proxy',()=>{
  expect(resolveClientIp(env('127.0.0.1'),'198.51.100.4','127.0.0.1')).toBe('198.51.100.4');
 });
 it('walks a trusted proxy chain from right to left',()=>{
  expect(resolveClientIp(env('10.0.0.2'),'198.51.100.4, 10.0.0.1','10.0.0.1,10.0.0.2')).toBe('198.51.100.4');
 });
 it('falls back to the peer if the forwarded chain contains malformed values',()=>{
  expect(resolveClientIp(env('127.0.0.1'),'spoofed, 198.51.100.4','127.0.0.1')).toBe('127.0.0.1');
 });
 it('normalises IPv4-mapped IPv6 peers',()=>{
  expect(resolveClientIp(env('::ffff:127.0.0.1'),'198.51.100.4','127.0.0.1')).toBe('198.51.100.4');
 });
 it('returns null when the runtime has no socket peer',()=>{
  expect(resolveClientIp({},'198.51.100.4','127.0.0.1')).toBeNull();
 });
});
