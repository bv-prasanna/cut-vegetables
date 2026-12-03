import {Hono} from 'hono';
import {describe,it,expect,vi} from 'vitest';
import type {Pool} from 'pg';
import type {Role} from './authorization.js';
import {createStaffBoardRoutes} from './staff-query-routes.js';

type Env={Variables:{userId:string;organizationId:string;roles:Role[]}};
function createTestApp(pool:Pool,roles:Role[]=['OPERATOR']){
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{
  c.set('userId','staff-user');
  c.set('organizationId','producer-org');
  c.set('roles',roles);
  await next();
 });
 app.route('/',createStaffBoardRoutes(pool));
 return app;
}
describe('authenticated staff workboard query validation',()=>{
 const endpoints=['/ops/production-plan','/ops/production-summary','/ops/packing-board','/ops/delivery-board'];
 it.each(endpoints)('rejects impossible calendar dates for %s before querying PostgreSQL',async endpoint=>{
  const query=vi.fn().mockResolvedValue({rows:[]});
  const roles:Role[]=endpoint==='/ops/packing-board'?['PACKER']:endpoint==='/ops/delivery-board'?['DRIVER']:['OPERATOR'];
  const app=createTestApp({query} as unknown as Pool,roles);
  const response=await app.request(endpoint+'?date=2026-02-30');
  expect(response.status).toBe(400);
  const expectedError=endpoint==='/ops/production-summary'?'Valid date YYYY-MM-DD is required':endpoint==='/ops/production-plan'?'Valid date YYYY-MM-DD and optional slotId are required':'Valid date and optional slotId are required';
  expect(await response.json()).toMatchObject({error:expectedError});
  expect(query).not.toHaveBeenCalled();
 });
 it('accepts a real leap day and executes the production summary query',async()=>{
  const query=vi.fn().mockResolvedValue({rows:[]});
  const app=createTestApp({query} as unknown as Pool);
  const response=await app.request('/ops/production-summary?date=2024-02-29');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
  expect(query).toHaveBeenCalledOnce();
  expect(query.mock.calls[0][1]).toEqual(['producer-org','2024-02-29']);
 });
});
