import {test,expect,type Page} from '@playwright/test';
const ORG='22222222-2222-4222-8222-222222222222';
const KITCHEN='33333333-3333-4333-8333-333333333333';
const PRODUCT='44444444-4444-4444-8444-444444444444';
const SLOT='55555555-5555-4555-8555-555555555555';
const DATE='2026-11-18';
const activeProduct={id:PRODUCT,sku:'CARROT-10',vegetable:'Carrot',preparation:'DICED',
 size_kind:'numeric',size_number:'10',size_unit:'mm',size_label:null,image_url:'',
 price_paise_per_kg:6000,minimum_grams:500,increment_grams:250,delivery_fee_paise:500};
const metrics={asOf:'2026-11-10',
 metrics:{upcomingOrders:2,exceptionOrders:0,bookedValuePaise:12000,customersWithOrders:1},
 daily:[{date:DATE,orders:2,grams:1500,bookedPaise:12000}],
 topCuts:[{name:'Carrot · DICED · 10 mm',grams:1500,orders:2}],
 slots:[{date:DATE,label:'Morning delivery',orders:2,capacity:30}],
 recentEvents:[{event_type:'ORDER_CREATED',subject_type:'ORDER',created_at:'2026-11-10T06:20:00Z'}]};
async function mockApi(page:Page,roles:string[]|null){
 let mockQuote:{id:string;quote_number:number;state:string;delivery_date:string;valid_until:string;subtotal_paise:number;delivery_fee_paise:number;discount_paise:number;total_paise:number;note:string|null;accepted_order_id:string|null}|null=null;
 await page.route('**/api/**',async route=>{
  const req=route.request(),p=new URL(req.url()).pathname.replace(/^\/api/,'');
  const ok=(data:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
  if(p==='/home/slides'||p==='/home/announcements')return ok([]);
  if(p==='/auth/login')return roles?ok({accessToken:'test.jwt.token',tokenType:'Bearer',expiresInSeconds:900}):ok({error:'Invalid credentials'},401);
  if(p==='/v1/me')return ok({userId:'11111111-1111-4111-8111-111111111111',organizationId:ORG,roles});
  if(p==='/v1/admin/overview')return ok({staff:2,activeKitchens:1,ordersByState:[]});
  if(p==='/v1/admin/staff')return ok([{id:'a',email:'team@freshprep.test',roles:['OPERATOR'],active:true}]);
  if(p==='/v1/invitations'&&req.method()==='GET')return ok({invitations:[]});
  if(p==='/v1/invitations'&&req.method()==='POST')return ok({id:'inv-1',email:'new@freshprep.test',role:'OPERATOR',expiresInHours:48},201);
  if(p.startsWith('/v1/invitations/')&&req.method()==='DELETE')return ok({ok:true});
  if(p==='/v1/admin/customers')return ok([{kitchen_id:KITCHEN,kitchen_name:'Commercial Kitchen',organization_name:'UAT Client',address:'Bengaluru test address',zone_code:'BENGALURU_TEST'}]);
  if(p==='/v1/admin/contracts/customers')return ok([]);
  if(p==='/v1/admin/contracts')return ok([]);
  if(p==='/v1/admin/quotes')return ok([]);
  if(p==='/v1/admin/insights')return ok(metrics);
  if(p==='/v1/admin/vegetables')return ok([{id:'33333333-3333-4333-8333-333333333334',name:'Carrot',active:true}]);
  if(p==='/v1/admin/variants')return ok([]);
  if(p==='/v1/admin/slots')return ok([]);
  if(p==='/v1/catalog')return ok([activeProduct]);
  if(p==='/v1/quotes'&&req.method()==='POST'){
   mockQuote={id:'88888888-8888-4888-8888-888888888888',quote_number:1,state:'REQUESTED',delivery_date:(req.postDataJSON() as {deliveryDate:string}).deliveryDate,valid_until:'2026-11-30T12:00:00.000Z',subtotal_paise:3000,delivery_fee_paise:500,discount_paise:0,total_paise:3500,note:null,accepted_order_id:null};
   return ok({id:mockQuote.id,quoteNumber:mockQuote.quote_number},201);
  }
  if(p==='/v1/quotes')return ok(mockQuote?[mockQuote]:[]);
  if(p==='/v1/support/cases'&&req.method()==='POST')return ok({id:'77777777-7777-4777-8777-777777777777',caseNumber:1},201);
  if(p==='/v1/support/cases')return ok([]);
  if(p==='/v1/support/fulfilment')return ok([]);
  if(p.startsWith('/v1/support/fulfilment/'))return ok({status:'IN_PROGRESS'});
  if(p==='/v1/finance/statements/me')return ok({entries:[],closingBalancePaise:0,currency:'INR'});
  if(p==='/v1/finance/invoices')return ok([]);
  if(p==='/v1/finance/ready-orders')return ok([]);
  if(p==='/v1/finance/summary')return ok({invoices:{invoice_count:0,invoiced_paise:0,outstanding_paise:0},receipts:{received_paise:0,receipt_count:0},credits:{approved_credit_paise:0},taxInvoiceIssuingEnabled:false});
  if(p==='/v1/admin/loyalty/program')return ok(null);
  if(p==='/v1/admin/loyalty/accounts')return ok([]);
  if(p==='/v1/finance/refunds'||p==='/v1/finance/refunds/candidates'||p==='/v1/finance/refunds/me')return ok([]);
  if(p==='/v1/loyalty/me')return ok({balancePoints:45,programActive:true,paisePerPoint:10,minimumRedeemPoints:1,maximumDiscountBps:1000,entries:[{entry_type:'EARN',points_delta:45,note:'UAT delivery reward',created_at:'2026-11-24T00:00:00.000Z'}]});
  if(p==='/v1/notifications'&&req.method()==='GET')return ok({items:[{id:'88888888-8888-4888-8888-888888888888',category:'ORDER',title:'Order confirmed',body:'Your order is confirmed.',subject_type:'ORDER',subject_id:'uat-order',created_at:'2026-11-24T00:00:00.000Z',read_at:null}],unreadCount:1});
  if(p==='/v1/notifications/preferences'&&req.method()==='GET')return ok([]);
  if(p==='/v1/notifications/read-all'||p.startsWith('/v1/notifications/'))return ok({id:'88888888-8888-4888-8888-888888888888',read_at:'2026-11-24T00:01:00.000Z'});
  if(p.startsWith('/v1/notifications/preferences/'))return ok({category:'ORDER',in_app_enabled:true});
  if(p==='/v1/promotions/validate')return ok({code:'WELCOME10',name:'Welcome offer',discountType:'PERCENT_BPS',discountValue:1000,maxDiscountPaise:1000,minimumSubtotalPaise:0});

  if(p.startsWith('/v1/quotes/')&&p.endsWith('/accept'))return ok({id:'99999999-9999-4999-8999-999999999998',replayed:false},201);
  if(p.startsWith('/v1/quotes/')&&p.endsWith('/reject'))return ok({ok:true});
  if(p==='/v1/kitchens')return ok([{id:KITCHEN,name:'UAT Kitchen',address:'Bengaluru test address',zone_code:'BENGALURU_TEST'}]);
  if(p==='/v1/delivery-slots')return ok([{id:SLOT,zone_code:'BENGALURU_TEST',label:'Morning 05:00–08:00',
   start_minute:300,end_minute:480,cutoff_day_offset:1,cutoff_minute:1380,capacity_orders:30}]);
  if(p==='/v1/orders')return ok([]);
  if(p==='/v1/recurrences')return ok([]);
  if(p.startsWith('/v1/ops/delivery-board'))return ok([{delivery_date:DATE,slot_label:'Morning 05:00–08:00',
   order_id:'99999999-9999-4999-8999-999999999999',state:'DISPATCHED',vegetable:'Carrot'}]);
  if(p.startsWith('/v1/ops/production-plan'))return ok([]);
  if(p.startsWith('/v1/ops/packing-board'))return ok([]);
  if(p.startsWith('/v1/ops/batches'))return ok([]);
  if(p.startsWith('/v1/ops/raw-lots'))return ok([]);
  if(p==='/v1/logout')return ok({ok:true});
  return ok({error:'Unknown mocked endpoint: '+p},404);
 });
}
async function signin(page:Page){
 await page.getByRole('button',{name:/Sign in \/ Get Started/}).click();
 await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
 await page.getByLabel('Email address').fill('tester@freshprep.example');
 await page.getByLabel('Password',{exact:true}).fill('Example-secure-password-123');
 await page.getByLabel('Organisation ID').fill(ORG);
 await page.getByRole('button',{name:/Sign in securely/}).click();
}
async function assertNoHorizontalOverflow(page:Page){
 const size=await page.evaluate(()=>({document:document.documentElement.scrollWidth,viewport:window.innerWidth}));
 expect(size.document,'page must fit viewport without horizontal scrolling').toBeLessThanOrEqual(size.viewport+2);
}
test('desktop marketing: premium landing, complete navigation and responsive layout',async({page},info)=>{
 await mockApi(page,[]);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/');
 await expect(page.getByRole('heading',{name:/Shop by Preparation/})).toBeVisible();
 await expect(page.getByRole('heading',{level:1})).toContainText('Freshly Cut.');
 await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeVisible();
 await assertNoHorizontalOverflow(page);
 await page.screenshot({path:info.outputPath('desktop-marketing.png'),fullPage:true});
 expect(errors).toEqual([]);
});
test('mobile: menu is accessible, opens and closes, no clipped content',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});
 await mockApi(page,[]);
 await page.goto('/');
 const menu=page.getByRole('button',{name:'Open navigation menu'});
 await expect(menu).toBeVisible();
 await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeHidden();
 await assertNoHorizontalOverflow(page);
 await page.screenshot({path:info.outputPath('mobile-marketing.png'),fullPage:true});
 await menu.click();
 await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Close navigation menu'})).toHaveAttribute('aria-expanded','true');
 await page.screenshot({path:info.outputPath('mobile-navigation.png'),fullPage:true});
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Recurring Orders'}).click();
 await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
 await assertNoHorizontalOverflow(page);
});
test('login: incorrect credentials are safe and password visibility is operable',async({page},info)=>{
 await mockApi(page,null);
 await page.goto('/');
 await page.getByRole('button',{name:/Sign in \/ Get Started/}).click();
 await page.getByLabel('Email address').fill('buyer@freshprep.example');
 await page.getByLabel('Password',{exact:true}).fill('bad-password');
 await page.getByLabel('Organisation ID').fill(ORG);
 const show=page.getByRole('button',{name:'Show password'});
 await show.click();
 await expect(page.getByLabel('Password',{exact:true})).toHaveAttribute('type','text');
 await page.getByRole('button',{name:'Hide password'}).click();
 await expect(page.getByLabel('Password',{exact:true})).toHaveAttribute('type','password');
 await page.getByRole('button',{name:/Sign in securely/}).click();
 await expect(page.getByRole('alert')).toContainText('Email, password or organisation ID is incorrect.');
 await expect(page.getByText('relation "users"')).toHaveCount(0);
 await page.screenshot({path:info.outputPath('login-negative.png'),fullPage:true});
});
test('admin: dashboard, staff, customers, catalogue and slots all mount without exceptions',async({page},info)=>{
 await mockApi(page,['SUPERADMIN']);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Business overview'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Production & delivery outlook'})).toBeVisible();
 await expect(page.getByText('Booked order value')).toBeVisible();
 await expect(page.getByText('Database connected')).toHaveCount(0);
 await page.screenshot({path:info.outputPath('admin-dashboard.png'),fullPage:true});
 await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:/Team management|Staff/}).click();
 await expect(page.getByRole('heading',{name:'Invite staff member'})).toBeVisible();
 await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:/Customer network|Customers/}).click();
 await expect(page.getByRole('heading',{name:'Onboard a customer kitchen'})).toBeVisible();
 await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Catalogue'}).click();
 await expect(page.getByRole('heading',{name:'Product Master'})).toBeVisible();
 await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Slots'}).click();
 await expect(page.getByRole('heading',{name:'Delivery Windows',exact:true})).toBeVisible();
 await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Contracts'}).click();
 await expect(page.locator('#workspace-content').getByRole('heading',{name:'Buyer contracts & price books'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Buyer quote requests'})).toBeVisible();
 expect(errors).toEqual([]);
});
test('admin support workspace loads its queue and protects decision controls',async({page})=>{
 await mockApi(page,['SUPERADMIN']);
 await page.goto('/');await signin(page);
 const nav=page.getByRole('navigation',{name:'Workspace navigation'});
 await expect(nav.getByRole('button',{name:'Support'})).toBeVisible();
 await nav.getByRole('button',{name:'Support'}).click();
 await expect(page.locator('#workspace-content').getByRole('heading',{name:'Complaints, shortages & returns'})).toBeVisible();
 await expect(page.getByText('No cases in this view')).toBeVisible();
 await expect(page.getByLabel('Case status')).toBeVisible();
});
test('notification inbox loads and supports marking a message read',async({page})=>{
 await mockApi(page,['CUSTOMER_BUYER']);
 await page.goto('/');await signin(page);
 const nav=page.getByRole('navigation',{name:'Workspace navigation'});
 await nav.getByRole('button',{name:'Notifications'}).click();
 await expect(page.locator('#workspace-content').getByRole('heading',{name:'Notifications'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Order confirmed'})).toBeVisible();
 await expect(page.locator('.fp-notifications-head')).toContainText('1');
 await expect(page.locator('.fp-notifications-head')).toContainText('unread');
 await page.getByRole('button',{name:'Mark as read'}).click();
});
test('finance: role-scoped invoices and collections workspace renders safely',async({page},info)=>{
 await mockApi(page,['FINANCE']);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/');await signin(page);
 const nav=page.getByRole('navigation',{name:'Workspace navigation'});
 await expect(nav.getByRole('button',{name:'Finance'})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Overview'})).toHaveCount(0);
 await nav.getByRole('button',{name:'Finance'}).click();
 await expect(page.locator('#workspace-content').getByRole('heading',{name:'Invoices, collections & credits'})).toBeVisible();
 await expect(page.getByText('Tax control:')).toBeVisible();
 await expect(page.getByText('No delivered orders are waiting for an invoice.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Loyalty programme'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Customer points accounts'})).toBeVisible();
 await expect(errors).toEqual([]);
 await assertNoHorizontalOverflow(page);
 await page.screenshot({path:info.outputPath('finance-workspace.png'),fullPage:true});
});
test('customer: role-scoped buying catalogue has no admin overview or staff controls',async({page},info)=>{
 await mockApi(page,['CUSTOMER_BUYER']);
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Your kitchen, always prepared'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Prepared vegetables'})).toBeVisible();
 await expect(page.getByText('Carrot',{exact:true})).toBeVisible();
 await expect(page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Overview'})).toHaveCount(0);
 await expect(page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Staff'})).toHaveCount(0);
 await page.getByRole('button',{name:'Orders & schedules'}).click();
 await expect(page.getByRole('heading',{name:'Rewards balance'})).toBeVisible();
 await expect(page.getByText('45 points')).toBeVisible();
 await assertNoHorizontalOverflow(page);
 await page.screenshot({path:info.outputPath('customer-catalogue.png'),fullPage:true});
});
test('customer can validate a coupon before order confirmation',async({page})=>{
 await mockApi(page,['CUSTOMER_BUYER']);
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Prepared vegetables'})).toBeVisible();
 await page.getByLabel('Offer code').fill('WELCOME10');
 await page.getByRole('button',{name:'Apply offer'}).click();
 await expect(page.getByText('Offer WELCOME10 applied')).toBeVisible();
});
test('customer can request a quote and review its proposal queue',async({page})=>{
 await mockApi(page,['CUSTOMER_BUYER']);
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Prepared vegetables'})).toBeVisible();
 await page.getByLabel('Delivery date').fill(DATE);
 await page.getByLabel('Delivery window').selectOption(SLOT);
 await page.getByRole('button',{name:'Increase Carrot'}).click();
 await page.getByRole('button',{name:'Request a quote'}).click();
 await expect(page.locator('.fp-customer-ok')).toContainText('Quote request submitted: #1');
 await expect(page.getByRole('heading',{name:'Quote requests'})).toBeVisible();
 await expect(page.getByText('Quote #1 · REQUESTED')).toBeVisible();
});
test('driver: assigned delivery only; no admin or customer orders',async({page})=>{
 await mockApi(page,['DRIVER']);
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Delivery control'})).toBeVisible();
 const nav=page.getByRole('navigation',{name:'Workspace navigation'});
 await expect(nav.getByRole('button',{name:'Delivery'})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Staff'})).toHaveCount(0);
 await expect(nav.getByRole('button',{name:'Overview'})).toHaveCount(0);
 await expect(page.getByText('DISPATCHED')).toBeVisible();
});

for(const entry of [
 {role:'PROCUREMENT',heading:'Procurement & inventory',menu:'Procurement'},
 {role:'OPERATOR',heading:'Production planning',menu:'Cutting'},
 {role:'QC',heading:'Quality assurance',menu:'Quality'},
 {role:'PACKER',heading:'Packing operations',menu:'Packing'}
]){
 test(entry.role.toLowerCase()+' operator sees a role-specific queue without unrelated administration',async({page},info)=>{
  await mockApi(page,[entry.role]);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/');await signin(page);
  await expect(page.getByRole('heading',{name:entry.heading})).toBeVisible();
  const navigation=page.getByRole('navigation',{name:'Workspace navigation'});
  await expect(navigation.getByRole('button',{name:entry.menu})).toBeVisible();
  await expect(navigation.getByRole('button',{name:'Staff'})).toHaveCount(0);
  await expect(navigation.getByRole('button',{name:'Overview'})).toHaveCount(0);
  await expect(page.getByText('No records for this role and delivery date')).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await page.screenshot({path:info.outputPath(entry.role.toLowerCase()+'-workboard.png'),fullPage:true});
  expect(errors).toEqual([]);
 });
}
test('delivery date change reloads the current work queue rather than showing yesterday’s data',async({page})=>{
 await mockApi(page,['DRIVER']);
 const dates:string[]=[];
 page.on('request',request=>{
  if(request.url().includes('/v1/ops/delivery-board?date=')){
   dates.push(new URL(request.url()).searchParams.get('date')||'');
  }
 });
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Delivery control'})).toBeVisible();
 const newDay='2026-11-19';
 await page.getByLabel('Delivery date').fill(newDay);
 await expect.poll(()=>dates.includes(newDay)).toBe(true);
});

test('auditor has an honest read-only access state, not a blank sidebar',async({page})=>{
 await mockApi(page,['AUDITOR']);
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Business overview'})).toBeVisible();
 const nav=page.getByRole('navigation',{name:'Workspace navigation'});
 await expect(nav.getByRole('button',{name:'Overview'})).toBeVisible();
 await expect(page.getByText('Your role currently has no interactive workspaces.')).toBeVisible();
 await expect(nav.getByRole('button',{name:'Staff'})).toHaveCount(0);
});

test('customer retries an uncertain checkout using the original idempotency key',async({page,context})=>{
 await context.grantPermissions(['geolocation']);
 await context.setGeolocation({latitude:12.9716,longitude:77.5946,accuracy:30});
 await mockApi(page,['CUSTOMER_BUYER']);
 const sentKeys:string[]=[];
 await page.route('**/api/v1/orders',async route=>{
  if(route.request().method()!=='POST')return route.fallback();
  const payload=route.request().postDataJSON() as {idempotencyKey:string};
  sentKeys.push(payload.idempotencyKey);
  return route.fulfill({status:sentKeys.length===1?503:200,contentType:'application/json',
   body:sentKeys.length===1?'{"error":"simulated post-commit network failure"}':
    '{"id":"99999999-9999-4999-8999-999999999999","replayed":true}'});
 });
 await page.goto('/');await signin(page);
 await expect(page.getByRole('heading',{name:'Prepared vegetables'})).toBeVisible();
 await page.getByRole('button',{name:'Increase Carrot'}).click();
 await page.getByLabel('Delivery date').fill(DATE);
 await page.getByLabel('Delivery window').selectOption(SLOT);
 await page.getByRole('button',{name:'Confirm order'}).click();
 await expect(page.getByRole('alert')).toContainText('temporarily unavailable');
 await page.getByRole('button',{name:'Confirm order'}).click();
 await expect(page.locator('.fp-customer-ok')).toContainText('Existing order confirmed');
 expect(sentKeys).toHaveLength(2);
 expect(sentKeys[0]).toBe(sentKeys[1]);
});

test('daily schedule never pretends that only three weekdays are selected',async({page})=>{
 await mockApi(page,[]);
 await page.goto('/');
 await expect(page.getByText('Every day is included.')).toBeVisible();
 await expect(page.getByLabel('Selected weekdays')).toHaveCount(0);
 await page.getByLabel('Delivery frequency').selectOption('WEEKLY');
 await expect(page.getByLabel('Selected weekdays')).toBeVisible();
 await expect(page.getByRole('button',{name:'Mon',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('eight genuine checked-in WebP demo asset files load and render on desktop and mobile',async({page},info)=>{
 await mockApi(page,[]);
 await page.goto('/');
 const cards=page.locator('.fp-product-grid .fp-product-card');
 await expect(cards).toHaveCount(8);
 const imgs=page.locator('.fp-product-grid .fp-product-photo img');
 await expect(imgs).toHaveCount(8);
 await expect.poll(async()=>imgs.evaluateAll(nodes=>
  nodes.filter(n=>n instanceof HTMLImageElement&&n.complete&&n.naturalWidth>0&&n.naturalHeight>0).length
 )).toBe(8);
 expect(await imgs.evaluateAll(nodes=>new Set(nodes.map(n=>n.getAttribute('src'))).size)).toBe(8);
 await expect(page.locator('.fp-product-grid .fp-sample-mark')).toHaveCount(8);
 await page.screenshot({path:info.outputPath('eight-prepared-cut-photos-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await assertNoHorizontalOverflow(page);
 await page.screenshot({path:info.outputPath('eight-prepared-cut-photos-mobile.png'),fullPage:true});
});

test('finance workspace shows a safe retry message when a data panel is unavailable',async({page})=>{
 await mockApi(page,['FINANCE']);
 await page.route('**/api/v1/finance/summary',route=>route.fulfill({
  status:503,contentType:'application/json',
  body:JSON.stringify({error:'relation "finance_private_ledger" does not exist'})
 }));
 await page.goto('/');await signin(page);
 const nav=page.getByRole('navigation',{name:'Workspace navigation'});
 await nav.getByRole('button',{name:'Finance'}).click();
 await expect(page.getByRole('alert')).toContainText('temporarily unavailable');
 await expect(page.getByRole('alert')).not.toContainText('finance_private_ledger');
 await expect(page.getByRole('heading',{name:'Invoices, collections & credits'})).toBeVisible();
});

test('support workspace shows a permission-specific message without leaking server details',async({page})=>{
 await mockApi(page,['SUPERADMIN']);
 await page.route('**/api/v1/support/fulfilment',route=>route.fulfill({
  status:403,contentType:'application/json',
  body:JSON.stringify({error:'permission denied: producer_org_id internal SQL policy'})
 }));
 await page.goto('/');await signin(page);
 await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('button',{name:'Support'}).click();
 await expect(page.getByRole('alert')).toContainText('does not have permission for this action');
 await expect(page.getByRole('alert')).not.toContainText('producer_org_id');
});
