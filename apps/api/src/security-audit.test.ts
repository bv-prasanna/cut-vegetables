import {describe,it,expect,vi} from 'vitest';
import {writeSecurityAudit} from './security-audit.js';

describe('security audit writer',()=>{
 it('stores only SHA-256 hashes for source IP and user agent',async()=>{
  const query=vi.fn().mockResolvedValue({rowCount:1,rows:[]});
  const pool={query} as never;
  await writeSecurityAudit(pool,{
   eventType:'LOGIN_FAILED',outcome:'FAILURE',
   sourceIp:'203.0.113.42',userAgent:'FreshPrep-Test-Agent',
   details:{reason:'INVALID_CREDENTIALS'}
  });
  const values=query.mock.calls[0][1] as unknown[];
  expect(values[6]).toMatch(/^[a-f0-9]{64}$/);
  expect(values[7]).toMatch(/^[a-f0-9]{64}$/);
  expect(values[6]).not.toBe('203.0.113.42');
  expect(values[7]).not.toBe('FreshPrep-Test-Agent');
  expect(JSON.stringify(values)).not.toContain('203.0.113.42');
  expect(JSON.stringify(values)).not.toContain('FreshPrep-Test-Agent');
 });
 it('never writes raw credentials or tokens into audit details',async()=>{
  const query=vi.fn().mockResolvedValue({rowCount:1,rows:[]});
  const pool={query} as never;
  await writeSecurityAudit(pool,{eventType:'LOGIN_SUCCEEDED',outcome:'SUCCESS',details:{authMethod:'PASSWORD'}});
  const values=query.mock.calls[0][1] as unknown[];
  expect(JSON.stringify(values)).not.toMatch(/Bearer |accessToken|refreshToken|secretValue|rawToken/i);
 });
});
