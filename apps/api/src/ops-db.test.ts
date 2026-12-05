import {afterEach,describe,it,expect,vi} from 'vitest';
import {logInternalError,respondError} from './ops-db.js';

afterEach(()=>vi.restoreAllMocks());
describe('safe API error handling',()=>{
 it('logs only safe metadata, never exception messages or SQL',()=>{
  const spy=vi.spyOn(console,'error').mockImplementation(()=>{});
  logInternalError('finance-routes',new Error('password=secret SQL SELECT * FROM users'),'request-123');
  const line=String(spy.mock.calls[0][0]);
  const record=JSON.parse(line);
  expect(record).toEqual({level:'error',event:'api_unhandled_error',component:'finance-routes',errorType:'Error',requestId:'request-123'});
  expect(line).not.toContain('password');
  expect(line).not.toContain('SELECT');
 });
 it('maps unexpected errors to a generic client response',()=>{
  expect(respondError(new Error('postgres password leaked'))).toEqual({status:500,message:'Internal server error'});
 });
});
