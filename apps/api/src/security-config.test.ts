import {describe,it,expect} from 'vitest';
import {configuredOrigins} from './security-config.js';

describe('CORS origin configuration',()=>{
 it('requires exact HTTPS origins in production',()=>{
  expect(configuredOrigins('https://shop.example.com,https://admin.example.com',true)).toEqual(['https://shop.example.com','https://admin.example.com']);
  expect(()=>configuredOrigins('',true)).toThrow('exact HTTPS');
  expect(()=>configuredOrigins('http://shop.example.com',true)).toThrow('HTTPS');
 });
 it('rejects wildcards and URL paths or credentials',()=>{
  expect(()=>configuredOrigins('*',true)).toThrow('wildcard');
  expect(()=>configuredOrigins('https://shop.example.com/app',true)).toThrow('exact origins');
  expect(()=>configuredOrigins('https://user:pass@shop.example.com',true)).toThrow('exact origins');
 });
 it('adds only explicit localhost origins for non-production',()=>{
  expect(configuredOrigins('',false)).toEqual(['http://127.0.0.1:5173','http://localhost:5173']);
 });
});
