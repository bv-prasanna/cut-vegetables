import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {Pool} from 'pg';
import {createProductionApp} from './production-app.js';
import {totpAt} from './mfa.js';
import {passwordMatches} from './security.js';
import {verifyJwt} from './jwt-auth.js';

/** Real PostgreSQL lifecycle test. CI starts a disposable PostgreSQL 16 service,
 * runs numbered migrations, bootstraps the admin, and inserts demo catalogue.
 * No application account, production DB, or network provider is used.
 */
const enabled=process.env.FRESHPREP_PG_INTEGRATION==='true';
const suite=enabled?describe:describe.skip;
const secret='freshprep-ci-isolated-jwt-key-at-least-32-chars-long-123456';
const adminEmail='freshprep-ci-admin@example.invalid';
const adminPassword='CI-only-password-never-use-in-prod-123!';
const mfaKey='freshprep-ci-mfa-encryption-key-32-bytes-minimum';
type Login={accessToken:string};
type Created={organizationId:string;kitchenId:string};
suite('real PostgreSQL UAT and negative flows',()=>{
 let pool:Pool;
 let app:ReturnType<typeof createProductionApp>;
 let adminToken='',financeToken='',customerToken='',customerOrg='',kitchenId='',slotId='',variantId='',grams=500,deliveryDate='',producerOrg='',orderId='',contractId='',basePrice=0,minimumGrams=0,incrementGrams=0,quoteVariantId='',quoteGrams=0,quoteBasePrice=0,quoteMinimum=0,quoteIncrement=0,quoteId='',supportCaseId='';
 const event={eventType:'ORDER_CREATED',subjectType:'ORDER',subjectId:'pending',
  location:{source:'UNAVAILABLE',unavailableReason:'CI cannot read device GPS',consentStatus:'NOT_REQUESTED'},
  details:{client:'ci-integration'}};
 const request=(path:string,method='GET',body?:unknown,token=adminToken)=>
  app.request(path,{method,headers:{
   ...(body?{'Content-Type':'application/json'}:{}),
   ...(token?{Authorization:'Bearer '+token}:{})
  },body:body?JSON.stringify(body):undefined});
 beforeAll(async()=>{
  if(!process.env.DATABASE_URL)throw Error('DATABASE_URL required for PostgreSQL integration');
  process.env.MFA_ENCRYPTION_KEY=mfaKey;
  pool=new Pool({connectionString:process.env.DATABASE_URL,max:5});
  await pool.query('SELECT 1');
  app=createProductionApp(pool,()=>new Date(),secret);
  const org=await pool.query<{organization_id:string}>("SELECT organization_id FROM memberships WHERE role='SUPERADMIN' LIMIT 1");
  if(!org.rowCount)throw Error('No bootstrapped Super Admin in CI database');
  producerOrg=org.rows[0].organization_id;
  const r=await request('/auth/login','POST',{email:adminEmail,password:adminPassword,
   organizationId:producerOrg},'');
  if(r.status!==200)throw Error('Bootstrap admin login failed ('+r.status+'): '+await r.text());
  adminToken=(await r.json() as Login).accessToken;
  // Use a date within the admin's rolling 7-day slot-utilisation horizon.
  deliveryDate=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
 });
 afterAll(async()=>{if(pool)await pool.end()});
 it('migrates, authenticates and loads at least 100 sample product variants',async()=>{
  const [health,me,cat]=await Promise.all([
   app.request('/health'),request('/v1/me'),request('/v1/catalog')
  ]);
  expect(health.status).toBe(200);expect(me.status).toBe(200);expect(cat.status).toBe(200);
  const products=await cat.json() as {id:string;minimum_grams:number;increment_grams:number;price_paise_per_kg:number}[];
  expect(products.length).toBeGreaterThanOrEqual(100);
  variantId=products[0].id;grams=products[0].minimum_grams;basePrice=products[0].price_paise_per_kg;minimumGrams=products[0].minimum_grams;incrementGrams=products[0].increment_grams;quoteVariantId=products[1].id;quoteGrams=products[1].minimum_grams;quoteBasePrice=products[1].price_paise_per_kg;quoteMinimum=products[1].minimum_grams;quoteIncrement=products[1].increment_grams;
 });
 it('lists sessions, revokes selected sessions and revokes other sessions safely',async()=>{
  const first=await request('/v1/sessions');
  expect(first.status).toBe(200);
  const initial=await first.json() as {id:string;current:boolean;active:boolean}[];
  expect(initial.some(s=>s.current&&s.active)).toBe(true);
  const secondLogin=await request('/auth/login','POST',{
   email:adminEmail,password:adminPassword,organizationId:producerOrg
  },'');
  expect(secondLogin.status).toBe(200);
  const secondToken=(await secondLogin.json() as Login).accessToken;
  const afterSecond=await request('/v1/sessions');
  const rows=await afterSecond.json() as {id:string;current:boolean;active:boolean}[];
  expect(rows.filter(s=>s.active).length).toBeGreaterThanOrEqual(2);
  const revokedOthers=await request('/v1/sessions/revoke-others','POST',{});
  expect(revokedOthers.status).toBe(200);
  expect((await revokedOthers.json() as {revokedCount:number}).revokedCount).toBeGreaterThanOrEqual(1);
  expect((await request('/v1/me','GET',undefined,secondToken)).status).toBe(401);
  expect((await request('/v1/me')).status).toBe(200);
  const thirdLogin=await request('/auth/login','POST',{
   email:adminEmail,password:adminPassword,organizationId:producerOrg
  },'');
  const thirdToken=(await thirdLogin.json() as Login).accessToken;
  const thirdSessions=await request('/v1/sessions','GET',undefined,thirdToken);
  const third= (await thirdSessions.json() as {id:string;current:boolean}[]).find(s=>s.current);
  expect(third).toBeTruthy();
  const deleted=await request('/v1/sessions/'+third!.id,'DELETE',undefined,adminToken);
  expect(deleted.status).toBe(200);
  expect((await request('/v1/me','GET',undefined,thirdToken)).status).toBe(401);
 });
 it('enrols TOTP MFA, verifies login challenges, consumes recovery codes and disables MFA safely',async()=>{
  const originalRequiredRoles=process.env.MFA_ENFORCE_ROLES;
  process.env.MFA_ENFORCE_ROLES='SUPERADMIN';
  const blockedUntilEnrolled=await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'');
  expect(blockedUntilEnrolled.status).toBe(403);
  if(originalRequiredRoles===undefined)delete process.env.MFA_ENFORCE_ROLES;else process.env.MFA_ENFORCE_ROLES=originalRequiredRoles;
  const identity=await request('/v1/me');
  const identityBody=await identity.json() as {userId:string};
  const passwordRow=await pool.query<{password_hash:string}>('SELECT password_hash FROM users WHERE id=$1',[identityBody.userId]);
  expect(passwordRow.rowCount).toBe(1);
  expect(passwordMatches(adminPassword,passwordRow.rows[0].password_hash)).toBe(true);
  const status=await request('/v1/mfa/status');
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({enabled:false,remainingBackupCodes:0});
  expect((await request('/v1/mfa/enrol','POST',{password:'wrong-password'})).status).toBe(401);
  const enrollment=await request('/v1/mfa/enrol','POST',{password:adminPassword});
  expect(enrollment.status,await enrollment.clone().text()).toBe(200);
  const setup=await enrollment.json() as {secret:string;otpauthUri:string};
  expect(setup.otpauthUri).toContain('otpauth://totp/');
  const confirmed=await request('/v1/mfa/confirm','POST',{code:totpAt(setup.secret,new Date()).code});
  expect(confirmed.status).toBe(200);
  const initialBackup=(await confirmed.json() as {enabled:boolean;backupCodes:string[]});
  expect(initialBackup.enabled).toBe(true);expect(initialBackup.backupCodes).toHaveLength(10);
  const badRegeneration=await request('/v1/mfa/recovery-codes/regenerate','POST',{password:'wrong-password',code:initialBackup.backupCodes[0]});
  expect(badRegeneration.status).toBe(401);
  const regenerated=await request('/v1/mfa/recovery-codes/regenerate','POST',{password:adminPassword,code:initialBackup.backupCodes[0]});
  expect(regenerated.status,await regenerated.clone().text()).toBe(200);
  const backup=await regenerated.json() as {backupCodes:string[];remainingBackupCodes:number};
  expect(backup.backupCodes).toHaveLength(10);expect(backup.remainingBackupCodes).toBe(10);
  expect((await request('/v1/mfa/recovery-codes/regenerate','POST',{password:adminPassword,code:initialBackup.backupCodes[0]})).status).toBe(401);
  await expect((await request('/v1/mfa/status')).json()).resolves.toMatchObject({enabled:true,remainingBackupCodes:10});
  const login=await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'');
  expect(login.status).toBe(202);
  const challenge=(await login.json() as {mfaRequired:boolean;challengeToken:string});
  expect(challenge.mfaRequired).toBe(true);
  const verified=await request('/auth/mfa/verify','POST',{challengeToken:challenge.challengeToken,code:totpAt(setup.secret,new Date(Date.now()+30_000)).code},'');
  expect(verified.status).toBe(200);
  const verifiedBody=await verified.json() as Login;
  const verifiedToken=verifiedBody.accessToken;
  expect(typeof verifiedToken).toBe('string');
  expect(verifiedToken.split('.')).toHaveLength(3);
  const payload=JSON.parse(Buffer.from(verifiedToken.split('.')[1],'base64url').toString('utf8')) as Record<string,unknown>;
  const verifiedClaims=await verifyJwt(verifiedToken,secret,new Date());
  expect(verifiedClaims,JSON.stringify({payload,tokenLength:verifiedToken.length})).not.toBeNull();
  const persistedSession=await pool.query('SELECT session_id,token_hash,revoked_at,expires_at FROM auth_sessions WHERE token_hash=$1',[verifiedClaims!.sessionHash]);
  expect(persistedSession.rowCount).toBe(1);
  expect(persistedSession.rows[0].revoked_at).toBeNull();
  expect((await request('/v1/me','GET',undefined,verifiedToken)).status).toBe(200);
  expect((await request('/auth/mfa/verify','POST',{challengeToken:challenge.challengeToken,code:totpAt(setup.secret,new Date()).code},'')).status).toBe(401);
  const lockedLogin=await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'');
  const lockedChallenge=(await lockedLogin.json() as {challengeToken:string}).challengeToken;
  for(let attempt=0;attempt<5;attempt++){
   expect((await request('/auth/mfa/verify','POST',{challengeToken:lockedChallenge,code:'invalid-code'},'')).status).toBe(401);
  }
  expect((await request('/auth/mfa/verify','POST',{challengeToken:lockedChallenge,code:'invalid-code'},'')).status).toBe(401);
  const backupLogin=await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'');
  const backupChallenge=(await backupLogin.json() as {challengeToken:string}).challengeToken;
  const backupVerified=await request('/auth/mfa/verify','POST',{challengeToken:backupChallenge,code:backup.backupCodes[0]},'');
  expect(backupVerified.status).toBe(200);
  const backupToken=(await backupVerified.json() as Login).accessToken;
  expect((await request('/v1/me','GET',undefined,backupToken)).status).toBe(200);
  const disabled=await request('/v1/mfa/disable','POST',{password:adminPassword,code:backup.backupCodes[0]});
  expect(disabled.status).toBe(401);
  const disabledWithUnusedRecovery=await request('/v1/mfa/disable','POST',{password:adminPassword,code:backup.backupCodes[1]});
  expect(disabledWithUnusedRecovery.status).toBe(200);
  expect(await (await request('/v1/mfa/status')).json()).toMatchObject({enabled:false,remainingBackupCodes:0});
 });
 it('rejects untrusted role header and unauthorised endpoints',async()=>{
  expect((await app.request('/v1/admin/staff',{headers:{'x-role':'SUPERADMIN'}})).status).toBe(401);
  expect((await app.request('/v1/ops/production-plan?date='+deliveryDate)).status).toBe(401);
 });
 it('onboards a kitchen and rejects conflicting customer email',async()=>{
  const body={organizationName:'FreshPrep UAT Test Kitchen',contactEmail:'uat-customer@example.invalid',
   contactPassword:'Customer-ci-secret-123456',kitchenName:'Kitchen One',
   address:'12 Mock Street, Bengaluru 560040',zoneCode:'BENGALURU_DEMO'};
  const first=await request('/v1/admin/customers','POST',body);
  expect(first.status).toBe(201);
  const created=await first.json() as Created;customerOrg=created.organizationId;kitchenId=created.kitchenId;
  const duplicate=await request('/v1/admin/customers','POST',body);
  expect(duplicate.status).toBe(409);
  const login=await request('/auth/login','POST',{
   email:body.contactEmail,password:body.contactPassword,organizationId:customerOrg
  },'');
  expect(login.status).toBe(200);
  customerToken=(await login.json() as Login).accessToken;
  expect((await request('/v1/admin/staff','GET',undefined,customerToken)).status).toBe(403);
  const kitchenRes=await request('/v1/kitchens','GET',undefined,customerToken);
  expect(kitchenRes.status).toBe(200);
  expect((await kitchenRes.json() as {id:string}[]).map(x=>x.id)).toContain(kitchenId);
  expect((await request('/v1/catalog?kitchenId='+kitchenId,'GET',undefined,customerToken)).status).toBe(409);
  expect((await request('/v1/admin/contracts','GET',undefined,customerToken)).status).toBe(403);
  const today=new Date().toISOString().slice(0,10);
  const createdContract=await request('/v1/admin/contracts','POST',{
   buyerOrganizationId:customerOrg,kitchenId,contractCode:'UAT-KITCHEN-001',name:'UAT Kitchen Contract',
   validFrom:today,minimumOrderValuePaise:0,deliveryFeePaise:1500,paymentTermsDays:7
  });
  expect(createdContract.status,await createdContract.clone().text()).toBe(201);
  contractId=(await createdContract.json() as {id:string}).id;
  const priceRule=await request('/v1/admin/contracts/'+contractId+'/prices','POST',{
   variantId,pricePaisePerKg:basePrice+250,minimumGrams,incrementGrams,effectiveFrom:today
  });
  expect(priceRule.status).toBe(201);
  expect(await priceRule.json()).toMatchObject({status:'APPROVED'});
  const quotePriceRule=await request('/v1/admin/contracts/'+contractId+'/prices','POST',{
   variantId:quoteVariantId,pricePaisePerKg:quoteBasePrice+400,minimumGrams:quoteMinimum,incrementGrams:quoteIncrement,effectiveFrom:today
  });
  expect(quotePriceRule.status).toBe(201);
  const activated=await request('/v1/admin/contracts/'+contractId+'/status','PATCH',{status:'ACTIVE'});
  expect(activated.status).toBe(200);
  const contractedCatalog=await request('/v1/catalog?kitchenId='+kitchenId+'&deliveryDate='+deliveryDate,'GET',undefined,customerToken);
  expect(contractedCatalog.status).toBe(200);
  const contractedProducts=await contractedCatalog.json() as {id:string;price_paise_per_kg:number;delivery_fee_paise:number}[];
  expect(Number(contractedProducts.find(x=>x.id===variantId)?.price_paise_per_kg)).toBe(basePrice+250);
  expect(Number(contractedProducts.find(x=>x.id===variantId)?.delivery_fee_paise)).toBe(1500);
 });
 it('validates order payloads, rejects invalid quantity and enforces scoped kitchen',async()=>{
  const slots=await request('/v1/delivery-slots','GET',undefined,customerToken);
  expect(slots.status).toBe(200);
  slotId=(await slots.json() as {id:string;zone_code:string}[]).find(x=>x.zone_code==='BENGALURU_DEMO')!.id;
  const body={kitchenId,slotId,deliveryDate,idempotencyKey:'integration-negative-case',
   items:[{variantId,grams}],event};
  expect((await request('/v1/orders','POST',{...body,deliveryDate:'2026-02-30'},customerToken)).status).toBe(400);
  expect((await request('/v1/orders','POST',{...body,items:[]},customerToken)).status).toBe(400);
  expect((await request('/v1/orders','POST',{...body,items:[{variantId,grams:grams+1}]},customerToken)).status).toBe(422);
  expect((await request('/v1/orders','POST',{...body,kitchenId:'11111111-1111-4111-8111-111111111111'},customerToken)).status).toBe(422);
 });
 it('supports buyer quote request, sales proposal, acceptance and idempotent replay',async()=>{
  const created=await request('/v1/quotes','POST',{
   kitchenId,slotId,deliveryDate,idempotencyKey:'quote-request-idempotency-0001',
   items:[{variantId:quoteVariantId,grams:quoteGrams}]
  },customerToken);
  expect(created.status).toBe(201);
  quoteId=(await created.json() as {id:string}).id;
  expect((await request('/v1/quotes/'+quoteId,'GET',undefined,customerToken)).status).toBe(200);
  expect((await request('/v1/admin/quotes/'+quoteId+'/propose','POST',{discountPaise:0},customerToken)).status).toBe(403);
  const proposed=await request('/v1/admin/quotes/'+quoteId+'/propose','POST',{discountPaise:100,validHours:48,note:'Approved UAT discount'});
  expect(proposed.status).toBe(200);
  expect(await proposed.json()).toMatchObject({state:'PROPOSED',discountPaise:100});
  const accepted=await request('/v1/quotes/'+quoteId+'/accept','POST',{},customerToken);
  expect(accepted.status).toBe(201);
  const acceptedBody=await accepted.json() as {id:string;replayed:boolean};
  expect(acceptedBody.replayed).toBe(false);
  const replay=await request('/v1/quotes/'+quoteId+'/accept','POST',{},customerToken);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({id:acceptedBody.id,replayed:true});
  const snapshot=await pool.query<{quote_id:string;discount_paise:string;total_paise:string;subtotal_paise:string;delivery_fee_paise:string}>(
   'SELECT quote_id,discount_paise,total_paise,subtotal_paise,delivery_fee_paise FROM orders WHERE id=$1',[acceptedBody.id]);
  expect(snapshot.rows[0].quote_id).toBe(quoteId);
  expect(Number(snapshot.rows[0].discount_paise)).toBe(100);
  expect(Number(snapshot.rows[0].total_paise)).toBe(Number(snapshot.rows[0].subtotal_paise)-100+Number(snapshot.rows[0].delivery_fee_paise));
 });
 it('creates one order and replays idempotently without double-reserving the slot',async()=>{
  const startsAt=new Date(Date.now()-60_000).toISOString(),endsAt=new Date(Date.now()+86_400_000).toISOString();
  const offer=await request('/v1/admin/offers','POST',{
   code:'CI10',name:'UAT ten percent offer',discountType:'PERCENT_BPS',discountValue:1000,
   maxDiscountPaise:1000,minimumSubtotalPaise:0,startsAt,endsAt,maxRedemptions:2,perBuyerLimit:2
  });
  expect(offer.status).toBe(201);
  const offerId=(await offer.json() as {id:string}).id;
  const marketingEmail='uat-marketing@example.invalid',marketingPassword='Marketing-ci-secret-123456';
  expect((await request('/v1/admin/staff','POST',{email:marketingEmail,password:marketingPassword,roles:['MARKETING']})).status).toBe(201);
  const marketingLogin=await request('/auth/login','POST',{email:marketingEmail,password:marketingPassword,organizationId:producerOrg},'');
  const marketingToken=(await marketingLogin.json() as Login).accessToken;
  expect((await request('/v1/admin/offers/'+offerId+'/status','PATCH',{status:'ACTIVE'},marketingToken)).status).toBe(403);
  expect((await request('/v1/admin/offers/'+offerId+'/status','PATCH',{status:'ACTIVE'})).status).toBe(200);
  const validation=await request('/v1/promotions/validate?code=CI10&kitchenId='+kitchenId,'GET',undefined,customerToken);
  expect(validation.status).toBe(200);
  expect(await validation.json()).toMatchObject({code:'CI10',discountType:'PERCENT_BPS',discountValue:1000});
  const key='integration-safe-order-key-0001';
  const body={kitchenId,slotId,deliveryDate,idempotencyKey:key,items:[{variantId,grams}],promotionCode:'CI10',event};
  const first=await request('/v1/orders','POST',body,customerToken);
  expect(first.status).toBe(201);
  const created=await first.json() as {id:string;replayed:boolean};
  orderId=created.id;
  const buyerInbox=await request('/v1/notifications','GET',undefined,customerToken);
  expect(buyerInbox.status).toBe(200);
  const buyerNotices=await buyerInbox.json() as {items:{id:string;title:string;category:string}[];unreadCount:number};
  expect(buyerNotices.items.some(n=>n.title==='Order confirmed'&&n.category==='ORDER')).toBe(true);
  const supplierInbox=await request('/v1/notifications','GET',undefined,adminToken);
  expect((await supplierInbox.json() as {items:{title:string}[]}).items.some(n=>n.title==='New customer order')).toBe(true);
  const orderNotice=buyerNotices.items.find(n=>n.title==='Order confirmed')!;
  expect((await request('/v1/notifications/'+orderNotice.id+'/read','PATCH',{},customerToken)).status).toBe(200);
  expect((await request('/v1/notifications/'+orderNotice.id+'/read','PATCH',{},adminToken)).status).toBe(404);
  const unreadInbox=await request('/v1/notifications?unreadOnly=true','GET',undefined,customerToken);
  expect((await unreadInbox.json() as {items:{id:string}[]}).items.some(n=>n.id===orderNotice.id)).toBe(false);
  expect((await request('/v1/notifications/preferences/ORDER','PUT',{inAppEnabled:false},customerToken)).status).toBe(200);
  expect(created.replayed).toBe(false);
  const replay=await request('/v1/orders','POST',body,customerToken);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({id:created.id,replayed:true});
  const conflictingReplay=await request('/v1/orders','POST',{
   ...body,items:[{variantId,grams:grams+incrementGrams}]
  },customerToken);
  expect(conflictingReplay.status).toBe(409);
  expect(await conflictingReplay.json()).toMatchObject({
   error:'This idempotency key was already used for a different or unverifiable order request. Start a new order.'
  });
  const db=await pool.query<{n:string}>('SELECT count(*)::text AS n FROM slot_reservations WHERE order_id=$1',[created.id]);
  expect(Number(db.rows[0].n)).toBe(1);
  const snapshot=await pool.query<{contract_id:string;subtotal_paise:string;delivery_fee_paise:string;discount_paise:string;total_paise:string;price_paise_per_kg:string}>(
   'SELECT o.contract_id,o.subtotal_paise,o.delivery_fee_paise,o.discount_paise,o.total_paise,oi.price_paise_per_kg FROM orders o JOIN order_items oi ON oi.order_id=o.id WHERE o.id=$1',[created.id]);
  expect(snapshot.rows[0].contract_id).toBe(contractId);
  expect(Number(snapshot.rows[0].price_paise_per_kg)).toBe(basePrice+250);
  expect(Number(snapshot.rows[0].delivery_fee_paise)).toBe(1500);
  expect(Number(snapshot.rows[0].discount_paise)).toBeGreaterThan(0);
  expect(Number(snapshot.rows[0].total_paise)).toBe(Number(snapshot.rows[0].subtotal_paise)-Number(snapshot.rows[0].discount_paise)+1500);
  const redemption=await pool.query<{n:string}>('SELECT count(*)::text AS n FROM offer_redemptions WHERE order_id=$1',[created.id]);
  expect(Number(redemption.rows[0].n)).toBe(1);
 });


 it('cancels a confirmed customer order before cutoff and releases its slot reservation exactly once',async()=>{
  const created=await request('/v1/orders','POST',{
   kitchenId,slotId,deliveryDate,idempotencyKey:'integration-cancel-order-key-0001',
   items:[{variantId,grams}],promotionCode:'CI10',event
  },customerToken);
  expect(created.status).toBe(201);
  const inboxAfterOptOut=await request('/v1/notifications','GET',undefined,customerToken);
  const orderNoticeCount=(await inboxAfterOptOut.json() as {items:{category:string;title:string}[]}).items.filter(n=>n.category==='ORDER'&&n.title==='Order confirmed').length;
  expect(orderNoticeCount).toBe(1);
  const id=(await created.json() as {id:string}).id;
  const cancellationEvent={eventType:'ORDER_CANCELLED',subjectType:'ORDER',subjectId:id,
   location:{source:'UNAVAILABLE',unavailableReason:'CI has no device GPS',consentStatus:'NOT_REQUESTED'},
   details:{client:'freshprep-ci-cancellation'}};
  expect((await request('/v1/orders/'+id+'/cancel','POST',{event:cancellationEvent},customerToken)).status).toBe(200);
  const replay=await request('/v1/orders/'+id+'/cancel','POST',{},customerToken);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({id,state:'CANCELLED',replayed:true});
  const db=await pool.query<{state:string;reservations:string}>(
   "SELECT o.state,(SELECT count(*)::text FROM slot_reservations sr WHERE sr.order_id=o.id) AS reservations FROM orders o WHERE o.id=$1",[id]);
  expect(db.rows[0]).toMatchObject({state:'CANCELLED',reservations:'0'});
  const afterReversal=await request('/v1/orders','POST',{kitchenId,slotId,deliveryDate,idempotencyKey:'integration-after-coupon-reversal-0001',items:[{variantId,grams}],promotionCode:'CI10',event},customerToken);
  expect(afterReversal.status).toBe(201);
  const afterReversalId=(await afterReversal.json() as {id:string}).id;
  expect((await request('/v1/orders/'+afterReversalId+'/cancel','POST',{},customerToken)).status).toBe(200);
  const quota=await pool.query<{total:string;active:string}>('SELECT count(*)::text AS total,count(*) FILTER(WHERE reversed_at IS NULL)::text AS active FROM offer_redemptions WHERE offer_id=(SELECT id FROM customer_offers WHERE producer_organization_id=$1 AND code=$2)',[producerOrg,'CI10']);
  expect(Number(quota.rows[0].total)).toBe(3);
  expect(Number(quota.rows[0].active)).toBe(1);
  expect((await request('/v1/orders/'+id+'/cancel','POST',{},'')).status).toBe(401);
 });

 it('consolidates cutter demand across all delivery slots with a slot-wise breakdown',async()=>{
  const slot=await pool.query<{id:string}>(`INSERT INTO delivery_slots
   (zone_code,label,start_minute,end_minute,cutoff_day_offset,cutoff_minute,capacity_orders,active)
   VALUES('BENGALURU_DEMO','Afternoon CI',840,1020,0,660,100,true) RETURNING id`);
  const secondOrder=await request('/v1/orders','POST',{
   kitchenId,slotId:slot.rows[0].id,deliveryDate,idempotencyKey:'integration-safe-order-key-0002',
   items:[{variantId,grams}],event
  },customerToken);
  expect(secondOrder.status).toBe(201);
  const response=await request('/v1/ops/production-summary?date='+deliveryDate);
  expect(response.status).toBe(200);
  const rows=await response.json() as {variant_id:string;daily_required_grams:number;order_count:number;
   slot_breakdown:{slotId:string;requiredGrams:number}[]}[];
  const item=rows.find(x=>x.variant_id===variantId);
  expect(item).toBeTruthy();
  expect(item!.daily_required_grams).toBe(grams*2);
  expect(item!.order_count).toBe(2);
  expect(item!.slot_breakdown).toHaveLength(2);
  expect(item!.slot_breakdown.map(x=>x.slotId)).toContain(slot.rows[0].id);
  expect((await request('/v1/ops/production-summary?date='+deliveryDate,'GET',undefined,customerToken)).status).toBe(403);
 });

 it('generates a recurring order exactly once and exposes it only to the customer org',async()=>{
  const newSchedule=await request('/v1/recurrences','POST',{
   kitchenId,slotId,startDate:deliveryDate,frequency:'DAILY',weekdays:[],
   items:[{variantId,grams}]
  },customerToken);
  expect(newSchedule.status).toBe(201);
  const generation=await request('/v1/admin/recurrences/generate','POST',{deliveryDate});
  expect(generation.status).toBe(200);
  expect((await generation.json() as {summary:{CREATED:number}}).summary.CREATED).toBeGreaterThanOrEqual(1);
  const second=await request('/v1/admin/recurrences/generate','POST',{deliveryDate});
  expect(second.status).toBe(200);
  expect((await second.json() as {summary:{EXISTS:number}}).summary.EXISTS).toBeGreaterThanOrEqual(1);
  const orders=await request('/v1/orders','GET',undefined,customerToken);
  expect(orders.status).toBe(200);
  expect((await orders.json() as unknown[]).length).toBeGreaterThanOrEqual(2);
 });
 it('rejects a customer attempting to generate schedules or manage catalogue',async()=>{
  expect((await request('/v1/admin/recurrences/generate','POST',{deliveryDate},customerToken)).status).toBe(403);
  expect((await request('/v1/admin/variants','POST',{sku:'FAKE-FOOD'},customerToken)).status).toBe(403);
 });

 it('configures and approves a loyalty program before order fulfilment',async()=>{
  const email='uat-finance@example.invalid',password='Finance-ci-secret-123456';
  const created=await request('/v1/admin/staff','POST',{email,password,roles:['FINANCE']});
  expect(created.status).toBe(201);
  const login=await request('/auth/login','POST',{email,password,organizationId:producerOrg},'');
  expect(login.status).toBe(200);
  financeToken=(await login.json() as Login).accessToken;
  const saved=await request('/v1/admin/loyalty/program','PUT',{
   pointsPer100Rupees:10,paisePerPoint:10,minimumRedeemPoints:1,maximumDiscountBps:1000
  },financeToken);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({status:'DRAFT'});
  expect((await request('/v1/admin/loyalty/program/approve','PATCH',{},financeToken)).status).toBe(200);
  const wallet=await request('/v1/loyalty/me?kitchenId='+kitchenId,'GET',undefined,customerToken);
  expect(wallet.status).toBe(200);
  expect(await wallet.json()).toMatchObject({balancePoints:0,programActive:true});
 });
 it('executes and audits procurement → cutter → QC → packer → dispatch → assigned-driver POD',async()=>{
  expect(orderId).toBeTruthy();
  const actorRoles=['PROCUREMENT','OPERATOR','PRODUCTION_SUPERVISOR','QC','PACKER','DISPATCH','DRIVER'] as const;
  const accounts=new Map<string,{id:string;token:string}>();
  for(const role of actorRoles){
   const email='uat-'+role.toLowerCase()+'@example.invalid';
   const password='UAT-only-actor-secret-123456';
   const created=await request('/v1/admin/staff','POST',{email,password,roles:[role]});
   expect(created.status).toBe(201);
   const actor=await created.json() as {id:string};
   const login=await request('/auth/login','POST',{email,password,organizationId:producerOrg},'');
   expect(login.status).toBe(200);
   accounts.set(role,{id:actor.id,token:(await login.json() as Login).accessToken});
  }
  const actor=(role:typeof actorRoles[number])=>accounts.get(role)!.token;
  const ev=(eventType:string,subjectType:string)=>({
   eventType,subjectType,subjectId:'ci-pending',
   location:{source:'UNAVAILABLE',unavailableReason:'CI has no device GPS',consentStatus:'NOT_REQUESTED'},
   details:{client:'freshprep-ci-operations'}
  });
  // Producer procurement: raw lot must match the vegetable of the customer order line.
  const vegetable=await pool.query<{vegetable_id:string}>(
   'SELECT vegetable_id FROM product_variants WHERE id=$1',[variantId]);
  const vegId=vegetable.rows[0].vegetable_id;
  const supplier=await request('/v1/ops/suppliers','POST',{
   name:'FreshPrep UAT Local Farm',event:ev('SUPPLIER_CREATED','SUPPLIER')
  },actor('PROCUREMENT'));
  expect(supplier.status).toBe(201);
  const supplierId=(await supplier.json() as {id:string}).id;
  const purchase=await request('/v1/ops/purchases','POST',{
   supplierId,event:ev('PURCHASE_ORDER_CREATED','PURCHASE')
  },actor('PROCUREMENT'));
  expect(purchase.status).toBe(201);
  const purchaseId=(await purchase.json() as {id:string}).id;
  const raw=await request('/v1/ops/purchases/'+purchaseId+'/receive','POST',{
   vegetableId:vegId,receivedGrams:grams*2,usableGrams:grams*2,rejectedGrams:0,
   supplierLot:'CI-LOT-A',event:ev('RAW_LOT_RECEIVED','RAW_LOT')
  },actor('PROCUREMENT'));
  expect(raw.status).toBe(201);
  const rawId=(await raw.json() as {id:string}).id;
  // Customer cannot call staff mutation endpoints.
  const denied=await request('/v1/ops/batches','POST',{
   orderId,variantId,rawLotId:rawId,inputGrams:grams,event:ev('PRODUCTION_BATCH_STARTED','BATCH')
  },customerToken);
  expect(denied.status).toBe(403);
  const started=await request('/v1/ops/batches','POST',{
   orderId,variantId,rawLotId:rawId,inputGrams:grams,event:ev('PRODUCTION_BATCH_STARTED','BATCH')
  },actor('OPERATOR'));
  expect(started.status).toBe(201);
  const batchId=(await started.json() as {id:string}).id;
  const failEarlyPack=await request('/v1/ops/batches/'+batchId+'/pack','POST',{
   netGrams:grams,labelCode:'CI-PACK-DO-NOT-CREATE',useBy:new Date(Date.now()+7*86400000).toISOString(),
   event:ev('PACK_UNIT_CREATED','PACK_UNIT')
  },actor('PACKER'));
  expect(failEarlyPack.status).toBe(409);
  const failEarlyQc=await request('/v1/ops/batches/'+batchId+'/qc','POST',{
   passed:true,findings:'Too early',event:ev('QC_CHECK_RECORDED','QC_CHECK')
  },actor('QC'));
  expect(failEarlyQc.status).toBe(409);
  const unbalancedYield=await request('/v1/ops/batches/'+batchId+'/complete','POST',{
   outputGrams:grams-10,wasteGrams:0,event:ev('PRODUCTION_BATCH_COMPLETED','BATCH')
  },actor('OPERATOR'));
  expect(unbalancedYield.status).toBe(422);
  const complete=await request('/v1/ops/batches/'+batchId+'/complete','POST',{
   outputGrams:grams,wasteGrams:0,event:ev('PRODUCTION_BATCH_COMPLETED','BATCH')
  },actor('OPERATOR'));
  expect(complete.status).toBe(200);
  const failedQc=await request('/v1/ops/batches/'+batchId+'/qc','POST',{
   passed:false,findings:'Foreign material detected; isolate and rework batch',
   temperatureC:5,event:ev('QC_CHECK_RECORDED','QC_CHECK')
  },actor('QC'));
  expect(failedQc.status).toBe(201);
  expect((await pool.query<{state:string}>('SELECT state FROM orders WHERE id=$1',[orderId])).rows[0].state).toBe('EXCEPTION');
  const operatorCannotRework=await request('/v1/ops/batches/'+batchId+'/rework','POST',{
   note:'Remove foreign material and repeat inspection',event:ev('PRODUCTION_BATCH_REWORK_REQUESTED','BATCH')
  },actor('OPERATOR'));
  expect(operatorCannotRework.status).toBe(403);
  const rework=await request('/v1/ops/batches/'+batchId+'/rework','POST',{
   note:'Foreign material removed; batch segregated and reprocessed under supervisor oversight',
   event:ev('PRODUCTION_BATCH_REWORK_REQUESTED','BATCH')
  },actor('PRODUCTION_SUPERVISOR'));
  expect(rework.status).toBe(200);
  expect(await rework.json()).toMatchObject({id:batchId,state:'PROCESSING',orderState:'IN_PRODUCTION'});
  const repeatComplete=await request('/v1/ops/batches/'+batchId+'/complete','POST',{
   outputGrams:grams,wasteGrams:0,event:ev('PRODUCTION_BATCH_COMPLETED','BATCH')
  },actor('OPERATOR'));
  expect(repeatComplete.status).toBe(200);
  const qc=await request('/v1/ops/batches/'+batchId+'/qc','POST',{
   passed:true,findings:'Rework verified; foreign material absent and product clean',
   temperatureC:5,event:ev('QC_CHECK_RECORDED','QC_CHECK')
  },actor('QC'));
  expect(qc.status).toBe(201);
  const pack=await request('/v1/ops/batches/'+batchId+'/pack','POST',{
   netGrams:grams,labelCode:'CI-PACK-A-001',useBy:new Date(Date.now()+7*86400000).toISOString(),
   event:ev('PACK_UNIT_CREATED','PACK_UNIT')
  },actor('PACKER'));
  expect(pack.status).toBe(201);
  expect((await pool.query<{state:string}>('SELECT state FROM orders WHERE id=$1',[orderId])).rows[0].state).toBe('PACKED');
  const extraPack=await request('/v1/ops/batches/'+batchId+'/pack','POST',{
   netGrams:grams,labelCode:'CI-PACK-OVERAGE',useBy:new Date(Date.now()+7*86400000).toISOString(),
   event:ev('PACK_UNIT_CREATED','PACK_UNIT')
  },actor('PACKER'));
  expect(extraPack.status).toBe(422);
  const run=await request('/v1/ops/runs','POST',{
   slotId,deliveryDate,driverId:accounts.get('DRIVER')!.id,
   event:ev('DELIVERY_RUN_CREATED','DELIVERY_RUN')
  },actor('DISPATCH'));
  expect(run.status).toBe(201);
  const runId=(await run.json() as {id:string}).id;
  const stop=await request('/v1/ops/runs/'+runId+'/stops','POST',{
   orderId,stopNumber:1,event:ev('DELIVERY_STOP_ASSIGNED','DELIVERY_STOP')
  },actor('DISPATCH'));
  expect(stop.status).toBe(201);
  const stopId=(await stop.json() as {id:string}).id;
  const dispatcherCannotMarkArrival=await request('/v1/ops/stops/'+stopId+'/arrive','POST',{event:ev('DELIVERY_STOP_ARRIVED','DELIVERY_STOP')},actor('DISPATCH'));
  expect(dispatcherCannotMarkArrival.status).toBe(403);
  const arrival=await request('/v1/ops/stops/'+stopId+'/arrive','POST',{notes:'Reached customer gate',event:ev('DELIVERY_STOP_ARRIVED','DELIVERY_STOP')},actor('DRIVER'));
  expect(arrival.status).toBe(200);
  expect(await arrival.json()).toMatchObject({id:stopId,status:'ARRIVED'});
  const duplicateArrival=await request('/v1/ops/stops/'+stopId+'/arrive','POST',{event:ev('DELIVERY_STOP_ARRIVED','DELIVERY_STOP')},actor('DRIVER'));
  expect(duplicateArrival.status).toBe(409);
  const invalidPartial=await request('/v1/ops/stops/'+stopId+'/exception','POST',{
   outcome:'PARTIAL',reasonCode:'ITEM_SHORTAGE',notes:'Incorrect full quantity supplied',
   deliveredGrams:grams,event:ev('DELIVERY_ATTEMPT_PARTIAL','DELIVERY_STOP')
  },actor('DRIVER'));
  expect(invalidPartial.status).toBe(422);
  const failedAttempt=await request('/v1/ops/stops/'+stopId+'/exception','POST',{
   outcome:'FAILED',reasonCode:'CUSTOMER_UNAVAILABLE',notes:'Customer contact was unavailable at the delivery address.',
   event:ev('DELIVERY_ATTEMPT_FAILED','DELIVERY_STOP')
  },actor('DRIVER'));
  expect(failedAttempt.status).toBe(201);
  expect(await failedAttempt.json()).toMatchObject({stopId,attemptNumber:1,outcome:'FAILED',orderState:'EXCEPTION'});
  const buyerAttemptHistory=await request('/v1/delivery/orders/'+orderId+'/attempts','GET',undefined,customerToken);
  expect(buyerAttemptHistory.status).toBe(200);
  expect(await buyerAttemptHistory.json()).toEqual(expect.arrayContaining([expect.objectContaining({
   attempt_number:1,outcome:'FAILED',reason_code:'CUSTOMER_UNAVAILABLE',delivered_grams:'0'
  })]));
  const unrelatedOrderHistory=await request('/v1/delivery/orders/11111111-1111-4111-8111-111111111111/attempts','GET',undefined,customerToken);
  expect(unrelatedOrderHistory.status).toBe(404);
  const wrongRetry=await request('/v1/ops/stops/'+stopId+'/retry','POST',{
   notes:'Retry requested by unauthorised driver',event:ev('DELIVERY_RETRY_SCHEDULED','DELIVERY_STOP')
  },actor('DRIVER'));
  expect(wrongRetry.status).toBe(403);
  const retry=await request('/v1/ops/stops/'+stopId+'/retry','POST',{
   notes:'Customer confirmed availability for another attempt.',
   event:ev('DELIVERY_RETRY_SCHEDULED','DELIVERY_STOP')
  },actor('DISPATCH'));
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({stopId,status:'PENDING',orderState:'DISPATCHED'});
  const attemptHistory=await request('/v1/delivery/stops/'+stopId+'/attempts','GET',undefined,actor('DISPATCH'));
  expect(attemptHistory.status).toBe(200);
  expect(await attemptHistory.json()).toEqual(expect.arrayContaining([expect.objectContaining({
   attempt_number:1,outcome:'FAILED',reason_code:'CUSTOMER_UNAVAILABLE'
  })]));
  const arrivalAfterRetry=await request('/v1/ops/stops/'+stopId+'/arrive','POST',{
   notes:'Returned after customer confirmed',event:ev('DELIVERY_STOP_ARRIVED','DELIVERY_STOP')
  },actor('DRIVER'));
  expect(arrivalAfterRetry.status).toBe(200);
  const deliveryEvent=ev('DELIVERY_POD_CAPTURED','DELIVERY_STOP');
  const wrongDriver=await request('/v1/ops/stops/'+stopId+'/complete','POST',{
   receivedBy:'UAT Customer',notes:'Handover confirmed',event:deliveryEvent
  },actor('DISPATCH'));
  expect(wrongDriver.status).toBe(403);
  const handed=await request('/v1/ops/stops/'+stopId+'/complete','POST',{
   receivedBy:'UAT Customer',notes:'Handover confirmed',event:deliveryEvent
  },actor('DRIVER'));
  expect(handed.status).toBe(201);
  const replay=await request('/v1/ops/stops/'+stopId+'/complete','POST',{
   receivedBy:'UAT Customer',notes:'Handover confirmed',event:deliveryEvent
  },actor('DRIVER'));
  expect(replay.status).toBe(409);
  const state=await pool.query<{state:string}>('SELECT state FROM orders WHERE id=$1',[orderId]);
  expect(state.rows[0].state).toBe('DELIVERED');
  const traced=await request('/v1/ops/raw-lots/'+rawId+'/traceability','GET',undefined,actor('PROCUREMENT'));
  expect(traced.status).toBe(200);
  expect(await traced.json()).toEqual(expect.arrayContaining([expect.objectContaining({
   raw_lot_id:rawId,batch_id:batchId,order_id:orderId,label_code:'CI-PACK-A-001',delivery_status:'DELIVERED',received_by:'UAT Customer'
  })]));
  expect((await request('/v1/ops/raw-lots/'+rawId+'/traceability','GET',undefined,customerToken)).status).toBe(403);
  const deliveryInbox=await request('/v1/notifications','GET',undefined,customerToken);
  const deliveryNotices=(await deliveryInbox.json() as {items:{category:string;title:string}[]}).items;
  expect(deliveryNotices.some(n=>n.category==='DELIVERY'&&n.title==='Order delivered')).toBe(true);
  expect(deliveryNotices.some(n=>n.category==='LOYALTY'&&n.title==='Loyalty points added')).toBe(true);
  const wallet=await request('/v1/loyalty/me?kitchenId='+kitchenId,'GET',undefined,customerToken);
  expect(wallet.status).toBe(200);
  const walletBody=await wallet.json() as {balancePoints:number;entries:{entry_type:string;points_delta:number}[]};
  expect(walletBody.balancePoints).toBeGreaterThan(0);
  expect(walletBody.entries).toContainEqual(expect.objectContaining({entry_type:'EARN',points_delta:walletBody.balancePoints}));
  const customerOrderDetail=await request('/v1/orders/'+orderId,'GET',undefined,customerToken);
  expect(customerOrderDetail.status).toBe(200);
  const detail=await customerOrderDetail.json() as {
   state:string;items:{variant_id:string;grams:number}[];
   packUnits:{label_code:string;net_grams:number}[];
   delivery:{delivery_status:string;received_by:string;proof_received_at:string}|null
  };
  expect(detail.state).toBe('DELIVERED');
  expect(detail.items).toContainEqual(expect.objectContaining({variant_id:variantId,grams}));
  expect(detail.packUnits).toContainEqual(expect.objectContaining({label_code:'CI-PACK-A-001',net_grams:grams}));
  expect(detail.delivery).toMatchObject({delivery_status:'DELIVERED',received_by:'UAT Customer'});
  expect((await request('/v1/orders/not-a-uuid','GET',undefined,customerToken)).status).toBe(400);
  const audit=await pool.query<{count:string}>(
   "SELECT count(*)::text AS count FROM event_log WHERE organization_id=$1 AND event_type='DELIVERY_POD_CAPTURED'",[producerOrg]);
  expect(Number(audit.rows[0].count)).toBe(1);
 });


 it('opens tenant-scoped shortage/return cases and enforces authorised resolution',async()=>{
  const opened=await request('/v1/support/cases','POST',{
   orderId,category:'SHORTAGE',
   description:'One pack was short by 250 grams compared with the confirmed order.',
   requestedResolution:'Please arrange a replacement or issue an account credit.',
   event:{eventType:'SUPPORT_CASE_CREATED',subjectType:'SUPPORT_CASE',subjectId:'pending',
    location:{source:'UNAVAILABLE',unavailableReason:'CI has no device GPS',consentStatus:'NOT_REQUESTED'},
    details:{client:'freshprep-ci-support'}}
  },customerToken);
  expect(opened.status,await opened.clone().text()).toBe(201);
  const caseBody=await opened.json() as {id:string;case_number:number;state:string};
  supportCaseId=caseBody.id;
  expect(caseBody.state).toBe('OPEN');
  const customerSupportInbox=await request('/v1/notifications','GET',undefined,customerToken);
  expect((await customerSupportInbox.json() as {items:{category:string;title:string}[]}).items.some(n=>n.category==='SUPPORT'&&n.title==='Support request received')).toBe(true);
  const supplierSupportInbox=await request('/v1/notifications','GET',undefined,adminToken);
  expect((await supplierSupportInbox.json() as {items:{category:string;title:string}[]}).items.some(n=>n.category==='SUPPORT'&&n.title==='New customer support case')).toBe(true);
  const duplicate=await request('/v1/support/cases','POST',{
   orderId,category:'SHORTAGE',description:'A duplicate active shortage report for the same order.',
   event:{eventType:'SUPPORT_CASE_CREATED',subjectType:'SUPPORT_CASE',subjectId:'pending',
    location:{source:'UNAVAILABLE',unavailableReason:'CI has no device GPS',consentStatus:'NOT_REQUESTED'},details:{}}
  },customerToken);
  expect(duplicate.status).toBe(409);
  const customerCases=await request('/v1/support/cases','GET',undefined,customerToken);
  expect(customerCases.status).toBe(200);
  expect((await customerCases.json() as {id:string}[]).some(x=>x.id===caseBody.id)).toBe(true);
  const customerCannotResolve=await request('/v1/support/cases/'+caseBody.id,'PATCH',{
   state:'RESOLVED',resolutionNote:'Customer cannot resolve supplier case'
  },customerToken);
  expect(customerCannotResolve.status).toBe(403);
  const supplierCases=await request('/v1/support/cases');
  expect(supplierCases.status).toBe(200);
  expect((await supplierCases.json() as {id:string}[]).some(x=>x.id===caseBody.id)).toBe(true);
  const invalidResolve=await request('/v1/support/cases/'+caseBody.id,'PATCH',{state:'RESOLVED'});
  expect(invalidResolve.status).toBe(422);
  const resolved=await request('/v1/support/cases/'+caseBody.id,'PATCH',{
   state:'RESOLVED',resolutionNote:'Refund approved for the documented shortage and invoice.',resolutionType:'REFUND'
  });
  expect(resolved.status).toBe(200);
  const resolvedInbox=await request('/v1/notifications','GET',undefined,customerToken);
  expect((await resolvedInbox.json() as {items:{category:string;title:string}[]}).items.some(n=>n.category==='SUPPORT'&&n.title==='Support case updated')).toBe(true);
  expect(await resolved.json()).toMatchObject({id:caseBody.id,state:'RESOLVED'});
  const closedAgain=await request('/v1/support/cases/'+caseBody.id,'PATCH',{
   state:'CLOSED',resolutionNote:'Attempt to modify a resolved case'
  });
  expect(closedAgain.status).toBe(409);
  const persisted=await pool.query<{state:string;resolved_by:string|null;resolved_at:Date|null}>(
   'SELECT state,resolved_by,resolved_at FROM support_cases WHERE id=$1',[caseBody.id]);
  expect(persisted.rows[0].state).toBe('RESOLVED');
  expect(persisted.rows[0].resolved_by).toBeTruthy();
  expect(persisted.rows[0].resolved_at).toBeTruthy();

  const replacementCase=await request('/v1/support/cases','POST',{
   orderId,category:'WRONG_ITEM',description:'The delivered pack contains a different vegetable than the order.',
   requestedResolution:'Please replace the incorrect item.',
   event:{eventType:'SUPPORT_CASE_CREATED',subjectType:'SUPPORT_CASE',subjectId:'pending',
    location:{source:'UNAVAILABLE',unavailableReason:'CI has no device GPS',consentStatus:'NOT_REQUESTED'},details:{client:'freshprep-ci-support'}}
  },customerToken);
  expect(replacementCase.status).toBe(201);
  const replacementBody=await replacementCase.json() as {id:string};
  const missingAffectedItems=await request('/v1/support/cases/'+replacementBody.id,'PATCH',{
   state:'RESOLVED',resolutionNote:'Replacement approved after confirming wrong item.',resolutionType:'REPLACEMENT'
  });
  expect(missingAffectedItems.status).toBe(422);
  const excessiveAffectedItems=await request('/v1/support/cases/'+replacementBody.id,'PATCH',{
   state:'RESOLVED',resolutionNote:'Replacement approved after confirming wrong item.',resolutionType:'REPLACEMENT',
   fulfilmentItems:[{variantId,grams:grams+1}]
  });
  expect(excessiveAffectedItems.status).toBe(422);
  const replacementGrams=Math.max(1,Math.floor(grams/2));
  const approvedReplacement=await request('/v1/support/cases/'+replacementBody.id,'PATCH',{
   state:'RESOLVED',resolutionNote:'Replacement approved after confirming wrong item.',resolutionType:'REPLACEMENT',
   fulfilmentItems:[{variantId,grams:replacementGrams}]
  });
  expect(approvedReplacement.status).toBe(200);
  const fulfilmentQueue=await request('/v1/support/fulfilment');
  expect(fulfilmentQueue.status).toBe(200);
  const tasks=await fulfilmentQueue.json() as {id:string;support_case_id:string;status:string;action_type:string;item_snapshot:{variant_id:string;grams:number}[]}[];
  const task=tasks.find(x=>x.support_case_id===replacementBody.id);
  expect(task).toMatchObject({status:'PENDING',action_type:'REPLACEMENT'});
  expect(task?.item_snapshot).toHaveLength(1);
  expect(task?.item_snapshot.some(x=>x.variant_id===variantId&&x.grams===replacementGrams)).toBe(true);
  const customerCannotViewFulfilment=await request('/v1/support/fulfilment','GET',undefined,customerToken);
  expect(customerCannotViewFulfilment.status).toBe(403);
  const prematureCompletion=await request('/v1/support/fulfilment/'+task!.id,'PATCH',{status:'COMPLETED',completionNote:'Cannot complete before starting.'});
  expect(prematureCompletion.status).toBe(409);
  const started=await request('/v1/support/fulfilment/'+task!.id,'PATCH',{status:'IN_PROGRESS'});
  expect(started.status).toBe(200);
  const completed=await request('/v1/support/fulfilment/'+task!.id,'PATCH',{status:'COMPLETED',completionNote:'Replacement packed and handed to dispatch run CI-REPLACE-01.'});
  expect(completed.status).toBe(200);
  expect(await completed.json()).toMatchObject({status:'COMPLETED',action_type:'REPLACEMENT'});
  const cannotCompleteAgain=await request('/v1/support/fulfilment/'+task!.id,'PATCH',{status:'COMPLETED',completionNote:'Duplicate completion'});
  expect(cannotCompleteAgain.status).toBe(409);
 });
 
 it('creates provisional invoices and enforces receipt allocation and credit-note limits',async()=>{
  expect(financeToken).toBeTruthy();
  const walletBefore=await request('/v1/loyalty/me?kitchenId='+kitchenId,'GET',undefined,customerToken);
  const balanceBefore=(await walletBefore.json() as {balancePoints:number}).balancePoints;
  const stacked=await request('/v1/orders','POST',{kitchenId,slotId,deliveryDate,idempotencyKey:'integration-loyalty-stacking-blocked-0001',items:[{variantId,grams}],promotionCode:'CI10',loyaltyPoints:1,event},customerToken);
  expect(stacked.status).toBe(409);
  const redemptionOrder=await request('/v1/orders','POST',{kitchenId,slotId,deliveryDate,idempotencyKey:'integration-loyalty-redeem-order-0001',items:[{variantId,grams}],loyaltyPoints:1,event},customerToken);
  expect(redemptionOrder.status,await redemptionOrder.clone().text()).toBe(201);
  const redemptionOrderId=(await redemptionOrder.json() as {id:string}).id;
  const redemptionSnapshot=await pool.query<{discount_paise:string;pricing_snapshot:{loyaltyPointsRedeemed:number;loyaltyDiscountPaise:number}}>('SELECT discount_paise,pricing_snapshot FROM orders WHERE id=$1',[redemptionOrderId]);
  expect(Number(redemptionSnapshot.rows[0].discount_paise)).toBeGreaterThan(0);
  expect(redemptionSnapshot.rows[0].pricing_snapshot).toMatchObject({loyaltyPointsRedeemed:1,loyaltyDiscountPaise:10});
  const afterRedeem=await request('/v1/loyalty/me?kitchenId='+kitchenId,'GET',undefined,customerToken);
  expect((await afterRedeem.json() as {balancePoints:number}).balancePoints).toBe(balanceBefore-1);
  const excessive=await request('/v1/orders','POST',{kitchenId,slotId,deliveryDate,idempotencyKey:'integration-loyalty-excessive-0001',items:[{variantId,grams}],loyaltyPoints:100000,event},customerToken);
  expect(excessive.status).toBe(409);
  expect((await request('/v1/orders/'+redemptionOrderId+'/cancel','POST',{},customerToken)).status).toBe(200);
  const afterCancel=await request('/v1/loyalty/me?kitchenId='+kitchenId,'GET',undefined,customerToken);
  expect((await afterCancel.json() as {balancePoints:number}).balancePoints).toBe(balanceBefore);
  const adjustment=await request('/v1/admin/loyalty/adjustments','POST',{buyerOrganizationId:customerOrg,pointsDelta:2,idempotencyKey:'CI-LOYALTY-ADJUSTMENT-001',note:'UAT approved customer goodwill points.'},financeToken);
  expect(adjustment.status).toBe(201);
  expect(await adjustment.json()).toMatchObject({balancePoints:balanceBefore+2,replayed:false});
  const adjustmentReplay=await request('/v1/admin/loyalty/adjustments','POST',{buyerOrganizationId:customerOrg,pointsDelta:2,idempotencyKey:'CI-LOYALTY-ADJUSTMENT-001',note:'UAT approved customer goodwill points.'},financeToken);
  expect(adjustmentReplay.status).toBe(201);
  expect(await adjustmentReplay.json()).toMatchObject({balancePoints:balanceBefore+2,replayed:true});
  const invalidAdjustment=await request('/v1/admin/loyalty/adjustments','POST',{buyerOrganizationId:customerOrg,pointsDelta:-100,idempotencyKey:'CI-LOYALTY-ADJUSTMENT-002',note:'Negative balance must be blocked.'},financeToken);
  expect(invalidAdjustment.status).toBe(409);
  const invoiceResponse=await request('/v1/finance/invoices/from-order/'+orderId,'POST',{},financeToken);
  expect(invoiceResponse.status).toBe(201);
  const invoice=await invoiceResponse.json() as {id:string;total_paise:number;status:string;tax_policy_status:string};
  const financeInbox=await request('/v1/notifications','GET',undefined,customerToken);
  expect((await financeInbox.json() as {items:{category:string;title:string}[]}).items.some(n=>n.category==='FINANCE'&&n.title==='Invoice prepared')).toBe(true);
  expect(invoice).toMatchObject({status:'PROVISIONAL',tax_policy_status:'PENDING_APPROVAL'});
  const replay=await request('/v1/finance/invoices/from-order/'+orderId,'POST',{},financeToken);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({id:invoice.id,replayed:true});
  const customerInvoices=await request('/v1/finance/invoices','GET',undefined,customerToken);
  expect(customerInvoices.status).toBe(200);
  expect((await customerInvoices.json() as {id:string}[]).some(row=>row.id===invoice.id)).toBe(true);
  const noFinance=await request('/v1/finance/summary','GET',undefined,customerToken);
  expect(noFinance.status).toBe(403);
  const customerCannotReadAging=await request('/v1/finance/receivables/aging','GET',undefined,customerToken);
  expect(customerCannotReadAging.status).toBe(403);
  const aging=await request('/v1/finance/receivables/aging','GET',undefined,financeToken);
  expect(aging.status).toBe(200);
  const agingBody=await aging.json() as {rows:{buyer_organization_id:string;age_bucket:string;invoice_count:number;outstanding_paise:number}[];totalOutstandingPaise:number;basis:string};
  expect(agingBody.rows.some(row=>row.buyer_organization_id===customerOrg&&row.outstanding_paise===Number(invoice.total_paise))).toBe(true);
  expect(agingBody.totalOutstandingPaise).toBeGreaterThanOrEqual(Number(invoice.total_paise));
  expect(agingBody.basis).toContain('approved credit notes');
  expect(agingBody.rows.some(row=>row.buyer_organization_id===customerOrg&&row.age_bucket==='Not due')).toBe(true);

  const receipt=await request('/v1/finance/receipts','POST',{
   buyerOrganizationId:customerOrg,amountPaise:1000,paymentMethod:'UPI',reference:'CI-UPI-RECEIPT-001',
   receivedOn:new Date().toISOString().slice(0,10),allocations:[{invoiceId:invoice.id,amountPaise:1000}]
  },financeToken);
  expect(receipt.status).toBe(201);
  expect(await receipt.json()).toMatchObject({allocatedPaise:1000,unallocatedPaise:0});
  const duplicateReference=await request('/v1/finance/receipts','POST',{
   buyerOrganizationId:customerOrg,amountPaise:1000,paymentMethod:'UPI',reference:'CI-UPI-RECEIPT-001',
   receivedOn:new Date().toISOString().slice(0,10),allocations:[]
  },financeToken);
  expect(duplicateReference.status).toBe(409);
  const overAllocation=await request('/v1/finance/receipts','POST',{
   buyerOrganizationId:customerOrg,amountPaise:Number(invoice.total_paise)+1,paymentMethod:'BANK_TRANSFER',reference:'CI-UPI-OVERALLOC-001',
   receivedOn:new Date().toISOString().slice(0,10),allocations:[{invoiceId:invoice.id,amountPaise:Number(invoice.total_paise)+1}]
  },financeToken);
  expect(overAllocation.status).toBe(409);
  const credit=await request('/v1/finance/invoices/'+invoice.id+'/credit-notes','POST',{
   amountPaise:100,reason:'Approved shortage credit for the buyer.'
  },financeToken);
  expect(credit.status).toBe(201);
  const creditId=(await credit.json() as {id:string}).id;
  expect((await request('/v1/finance/credit-notes/'+creditId+'/approve','PATCH',{},financeToken)).status).toBe(200);
  const candidates=await request('/v1/finance/refunds/candidates','GET',undefined,financeToken);
  expect(candidates.status).toBe(200);
  expect((await candidates.json() as {support_case_id:string;available_paise:number}[]).some(x=>x.support_case_id===supportCaseId&&Number(x.available_paise)===900)).toBe(true);
  const overRefund=await request('/v1/finance/refunds','POST',{invoiceId:invoice.id,supportCaseId,amountPaise:901,method:'MANUAL',reason:'Refund above paid less credit balance.',idempotencyKey:'CI-REFUND-OVER-001'},financeToken);
  expect(overRefund.status).toBe(422);
  const refund=await request('/v1/finance/refunds','POST',{invoiceId:invoice.id,supportCaseId,amountPaise:500,method:'MANUAL',reason:'Refund approved for the documented shortage.',idempotencyKey:'CI-REFUND-001'},financeToken);
  expect(refund.status).toBe(201);
  const refundId=(await refund.json() as {id:string;status:string}).id;
  expect((await request('/v1/finance/refunds','POST',{invoiceId:invoice.id,supportCaseId,amountPaise:500,method:'MANUAL',reason:'Refund approved for the documented shortage.',idempotencyKey:'CI-REFUND-001'},financeToken)).status).toBe(200);
  expect((await request('/v1/finance/refunds/'+refundId,'PATCH',{status:'REFUNDED',externalReference:'BANK-REFUND-001'},financeToken)).status).toBe(409);
  expect((await request('/v1/finance/refunds/'+refundId,'PATCH',{status:'APPROVED'},financeToken)).status).toBe(200);
  expect((await request('/v1/finance/refunds/'+refundId,'PATCH',{status:'PROCESSING'},financeToken)).status).toBe(200);
  expect((await request('/v1/finance/refunds/'+refundId,'PATCH',{status:'REFUNDED'},financeToken)).status).toBe(422);
  expect((await request('/v1/finance/refunds/'+refundId,'PATCH',{status:'REFUNDED',externalReference:'BANK-REFUND-001'},financeToken)).status).toBe(200);
  const customerRefunds=await request('/v1/finance/refunds/me','GET',undefined,customerToken);
  expect((await customerRefunds.json() as {id:string;status:string}[]).some(x=>x.id===refundId&&x.status==='REFUNDED')).toBe(true);
  const customerStatement=await request('/v1/finance/statements/me','GET',undefined,customerToken);
  expect(customerStatement.status).toBe(200);
  const statementBody=await customerStatement.json() as {entries:{entry_type:string;debit_paise:number;credit_paise:number;balance_paise:number}[];closingBalancePaise:number};
  expect(statementBody.entries.some(row=>row.entry_type==='INVOICE'&&row.debit_paise===Number(invoice.total_paise))).toBe(true);
  expect(statementBody.entries.some(row=>row.entry_type==='PAYMENT'&&row.credit_paise===1000)).toBe(true);
  expect(statementBody.entries.some(row=>row.entry_type==='CREDIT_NOTE'&&row.credit_paise===100)).toBe(true);
  expect(statementBody.entries.some(row=>row.entry_type==='REFUND'&&row.credit_paise===500)).toBe(true);
  expect(statementBody.closingBalancePaise).toBe(statementBody.entries.reduce((balance,row)=>balance+row.debit_paise-row.credit_paise,0));
  const customerCannotReadSupplierStatement=await request('/v1/finance/statements/'+customerOrg,'GET',undefined,customerToken);
  expect(customerCannotReadSupplierStatement.status).toBe(403);
  const refundInbox=await request('/v1/notifications','GET',undefined,customerToken);
  expect((await refundInbox.json() as {items:{category:string;title:string}[]}).items.some(x=>x.category==='FINANCE'&&x.title==='Refund status updated')).toBe(true);
  const issued=await request('/v1/finance/invoices/from-order/'+orderId,'POST',{},financeToken);
  expect(issued.status).toBe(200);
  const summary=await request('/v1/finance/summary','GET',undefined,financeToken);
  expect(summary.status).toBe(200);
  const financeAudit=await pool.query('SELECT event_type FROM security_audit_events WHERE organization_id=$1 AND event_type LIKE \'FINANCE_%\'',[producerOrg]);
  const financeEvents=new Set(financeAudit.rows.map(row=>row.event_type));
  for(const eventType of ['FINANCE_INVOICE_PROVISIONAL_CREATED','FINANCE_RECEIPT_RECORDED','FINANCE_CREDIT_NOTE_DRAFTED','FINANCE_CREDIT_NOTE_APPROVED','FINANCE_REFUND_REQUESTED','FINANCE_REFUND_STATUS_CHANGED'])expect(financeEvents.has(eventType)).toBe(true);
 });
 it('exposes permission-scoped action selectors and keeps driver data assigned-only',async()=>{
  const adminOptions=await request('/v1/ops/action-options');
  expect(adminOptions.status).toBe(200);
  const adminData=await adminOptions.json() as {suppliers:unknown[];purchases:unknown[];vegetables:unknown[];variants:unknown[];rawLots:unknown[];orders:{id:string}[];batches:unknown[];drivers:unknown[];runs:unknown[];stops:{id:string}[]};
  expect(adminData.suppliers.length).toBeGreaterThan(0);
  expect(adminData.purchases.length).toBeGreaterThan(0);
  expect(adminData.vegetables.length).toBeGreaterThan(0);
  expect(adminData.variants.length).toBeGreaterThanOrEqual(100);
  expect(adminData.rawLots.length).toBeGreaterThan(0);
  expect(adminData.orders.some(o=>o.id===orderId)).toBe(true);
  expect(adminData.batches.length).toBeGreaterThan(0);
  expect(adminData.drivers.length).toBeGreaterThan(0);
  expect(adminData.runs.length).toBeGreaterThan(0);
  expect(adminData.stops.length).toBeGreaterThan(0);
  const customerOptions=await request('/v1/ops/action-options','GET',undefined,customerToken);
  expect(customerOptions.status).toBe(200);
  const customerData=await customerOptions.json() as {suppliers:unknown[];purchases:unknown[];vegetables:unknown[];variants:unknown[];rawLots:unknown[];orders:unknown[];batches:unknown[];drivers:unknown[];runs:unknown[];stops:unknown[]};
  expect(Object.values(customerData).every(rows=>rows.length===0)).toBe(true);
 });


 it('publishes scheduled marketing slides and announcements through authenticated admin APIs',async()=>{
  const now=Date.now();
  const startsAt=new Date(now-60_000).toISOString(),endsAt=new Date(now+86_400_000).toISOString();
  const slide={
   eyebrow:'READY FOR KITCHENS',headline:'Fresh cuts for every kitchen',
   description:'Precision prepared vegetables for professional kitchens.',
   imageUrl:'https://example.invalid/freshprep-hero.jpg',
   mobileImageUrl:'https://example.invalid/freshprep-hero-mobile.jpg',
   altText:'Freshly prepared vegetables in a kitchen',
   targetUrl:'https://example.invalid/catalogue',ctaLabel:'Browse catalogue',
   sortOrder:1,startsAt,endsAt,active:true,audience:'ALL'
  };
  expect((await request('/v1/admin/marketing/slides','POST',{...slide,imageUrl:'http://insecure.example/hero.jpg'})).status).toBe(400);
  expect((await request('/v1/admin/marketing/slides','POST',{...slide,endsAt:startsAt})).status).toBe(400);
  const created=await request('/v1/admin/marketing/slides','POST',slide);
  expect(created.status).toBe(201);
  const slideId=(await created.json() as {id:string}).id;
  const adminSlides=await request('/v1/admin/marketing/slides');
  expect(adminSlides.status).toBe(200);
  expect((await adminSlides.json() as {id:string;headline:string}[]).some(x=>x.id===slideId&&x.headline===slide.headline)).toBe(true);
  const publicSlides=await app.request('/home/slides');
  expect(publicSlides.status).toBe(200);
  expect((await publicSlides.json() as {id:string}[]).some(x=>x.id===slideId)).toBe(true);
  const denied=await request('/v1/admin/marketing/slides','POST',slide,customerToken);
  expect(denied.status).toBe(403);
  const archived=await request('/v1/admin/marketing/slides/'+slideId,'DELETE');
  expect(archived.status).toBe(200);
  expect((await (await app.request('/home/slides')).json() as {id:string}[]).some(x=>x.id===slideId)).toBe(false);

  const announcement={title:'Holiday delivery notice',body:'Please place orders before the published cutoff.',startsAt,endsAt,active:true,audience:'ALL',priority:10,urgency:'INFO'};
  const notice=await request('/v1/admin/marketing/announcements','POST',announcement);
  expect(notice.status).toBe(201);
  const noticeId=(await notice.json() as {id:string}).id;
  const publicNotices=await app.request('/home/announcements');
  expect((await publicNotices.json() as {id:string;title:string}[]).some(x=>x.id===noticeId&&x.title===announcement.title)).toBe(true);
  expect((await request('/v1/admin/marketing/announcements/'+noticeId,'DELETE')).status).toBe(200);
 });

 it('shows only scoped live admin insights and never grants a customer report access',async()=>{
  const staff=await request('/v1/admin/insights');
  expect(staff.status).toBe(200);
  const report=await staff.json() as {
   metrics:{upcomingOrders:number;bookedValuePaise:number;exceptionOrders:number};
   daily:{date:string;orders:number}[];
   topCuts:{name:string;grams:number}[];
   slots:{date:string;orders:number}[];
   recentEvents:{event_type:string}[];
  };
  expect(report.metrics.bookedValuePaise).toBeGreaterThan(0);
  expect(report.daily.some(r=>r.date===deliveryDate&&r.orders>=2)).toBe(true);
  expect(report.topCuts.length).toBeGreaterThan(0);
  expect(report.slots.length).toBeGreaterThan(0);
  // POD persistence is asserted directly against event_log in the lifecycle test;
  // the dashboard feed is intentionally limited to the latest 12 events.
  expect(report.recentEvents.length).toBeGreaterThan(0);
  expect((await request('/v1/admin/insights','GET',undefined,customerToken)).status).toBe(403);
 });

 it('records security events and prevents audit history mutation',async()=>{
  const events=await pool.query<{event_type:string;outcome:string;source_ip_hash:string|null;details:Record<string,unknown>}>(
   `SELECT event_type,outcome,source_ip_hash,details FROM security_audit_events
    WHERE actor_user_id=(SELECT id FROM users WHERE lower(email)=lower($1))
    ORDER BY created_at DESC`,[adminEmail]
  );
  expect(events.rows.some(row=>row.event_type==='LOGIN_SUCCEEDED'&&row.outcome==='SUCCESS')).toBe(true);
  expect(events.rows.some(row=>row.event_type==='SESSION_CREATED')).toBe(true);
  expect(events.rows.some(row=>row.event_type==='SESSIONS_REVOKED_OTHERS')).toBe(true);
  const id=await pool.query<{id:string}>('SELECT id FROM security_audit_events ORDER BY created_at DESC LIMIT 1');
  await expect(pool.query('UPDATE security_audit_events SET outcome=\'FAILURE\' WHERE id=$1',[id.rows[0].id])).rejects.toThrow(/append-only/);
  await expect(pool.query('DELETE FROM security_audit_events WHERE id=$1',[id.rows[0].id])).rejects.toThrow(/append-only/);
 });
 it('exposes paginated organisation-scoped audit events only to Super Admin',async()=>{
  const first=await request('/v1/admin/security-events?limit=1');
  expect(first.status).toBe(200);
  const page=await first.json() as {events:{event_type:string}[];hasMore:boolean;nextCursor:string|null};
  expect(page.events).toHaveLength(1);expect(page.hasMore).toBe(true);expect(page.nextCursor).toBeTruthy();
  expect((await request('/v1/admin/security-events?limit=101')).status).toBe(400);
  expect((await request('/v1/admin/security-events?eventType=NOT_A_REAL_EVENT')).status).toBe(400);
  expect((await request('/v1/admin/security-events?cursor=not-base64-json')).status).toBe(400);
  const next=await request('/v1/admin/security-events?limit=1&cursor='+encodeURIComponent(page.nextCursor!));
  expect(next.status).toBe(200);
  expect((await request('/v1/admin/security-events?limit=5','GET',undefined,customerToken)).status).toBe(403);
 });
 it('changes passwords only after re-authentication and revokes all other sessions',async()=>{
  expect((await request('/v1/me/password','POST',{currentPassword:'wrong-password',newPassword:'FreshPrep-new-password-2026!'})).status).toBe(401);
  expect((await request('/v1/me/password','POST',{currentPassword:adminPassword,newPassword:adminPassword})).status).toBe(400);
  const changed=await request('/v1/me/password','POST',{currentPassword:adminPassword,newPassword:'FreshPrep-new-password-2026!'});
  expect(changed.status).toBe(200);
  expect((await changed.json() as {ok:boolean;revokedOtherSessions:number}).ok).toBe(true);
  expect((await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'')).status).toBe(401);
  const newLogin=await request('/auth/login','POST',{email:adminEmail,password:'FreshPrep-new-password-2026!',organizationId:producerOrg},'');
  expect(newLogin.status).toBe(200);
  const newToken=(await newLogin.json() as Login).accessToken;
  expect((await request('/v1/me','GET',undefined,newToken)).status).toBe(200);
  const restored=await request('/v1/me/password','POST',{currentPassword:'FreshPrep-new-password-2026!',newPassword:adminPassword},newToken);
  expect(restored.status).toBe(200);
  const restoredLogin=await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'');
  expect(restoredLogin.status).toBe(200);
  adminToken=(await restoredLogin.json() as Login).accessToken;
 });
 it('password reset requests are generic, single-use and revoke every session',async()=>{
  const oldEnv={RESEND_API_KEY:process.env.RESEND_API_KEY,EMAIL_FROM:process.env.EMAIL_FROM,PUBLIC_APP_URL:process.env.PUBLIC_APP_URL,NODE_ENV:process.env.NODE_ENV};
  let mail:any;
  process.env.RESEND_API_KEY='ci-resend-key';process.env.EMAIL_FROM='FreshPrep CI <no-reply@example.invalid>';process.env.PUBLIC_APP_URL='https://freshprep.example.invalid';process.env.NODE_ENV='test';
  vi.stubGlobal('fetch',async(_url:unknown,init:RequestInit)=>{mail=JSON.parse(String(init.body));return new Response('{}',{status:200});});
  try{
   const requested=await request('/auth/password-reset/request','POST',{email:adminEmail},'');
   expect(requested.status).toBe(202);expect(mail.to).toEqual([adminEmail]);
   const link=String(mail.text).match(/https:\/\/\S+/)?.[0];expect(link).toBeTruthy();
   const token=new URL(link!).searchParams.get('token');expect(token).toBeTruthy();
   const completed=await request('/auth/password-reset/complete','POST',{token,newPassword:'FreshPrep-reset-password-2026!'},'');
   expect(completed.status).toBe(200);
   expect((await request('/auth/password-reset/complete','POST',{token,newPassword:'FreshPrep-replay-password-2026!'},'')).status).toBe(400);
   expect((await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'')).status).toBe(401);
   const login=await request('/auth/login','POST',{email:adminEmail,password:'FreshPrep-reset-password-2026!',organizationId:producerOrg},'');
   expect(login.status).toBe(200);adminToken=(await login.json() as Login).accessToken;
   const restored=await request('/v1/me/password','POST',{currentPassword:'FreshPrep-reset-password-2026!',newPassword:adminPassword});
   expect(restored.status).toBe(200);
   const restoreLogin=await request('/auth/login','POST',{email:adminEmail,password:adminPassword,organizationId:producerOrg},'');
   expect(restoreLogin.status).toBe(200);adminToken=(await restoreLogin.json() as Login).accessToken;
  }finally{
   vi.unstubAllGlobals();
   for(const [key,value] of Object.entries(oldEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
 });
 it('creates tenant-scoped invitations, accepts once and prevents role escalation',async()=>{
  const oldEnv={RESEND_API_KEY:process.env.RESEND_API_KEY,EMAIL_FROM:process.env.EMAIL_FROM,PUBLIC_APP_URL:process.env.PUBLIC_APP_URL,NODE_ENV:process.env.NODE_ENV};
  let mail:any;
  process.env.RESEND_API_KEY='ci-resend-key';process.env.EMAIL_FROM='FreshPrep CI <no-reply@example.invalid>';process.env.PUBLIC_APP_URL='https://freshprep.example.invalid';process.env.NODE_ENV='test';
  vi.stubGlobal('fetch',async(_url:unknown,init:RequestInit)=>{mail=JSON.parse(String(init.body));return new Response('{}',{status:200});});
  const invitedEmail='freshprep-ci-invite-'+Date.now()+'@example.invalid';
  try{
   const denied=await request('/v1/invitations','POST',{email:invitedEmail,role:'SUPERADMIN'});
   expect(denied.status).toBe(403);
   const created=await request('/v1/invitations','POST',{email:invitedEmail,role:'CUSTOMER_BUYER'});
   expect(created.status).toBe(201);expect(mail.to).toEqual([invitedEmail]);
   const link=String(mail.text).match(/https:\/\/\S+/)?.[0];expect(link).toBeTruthy();
   const token=new URL(link!).searchParams.get('token');expect(token).toBeTruthy();
   const accepted=await request('/auth/invitations/accept','POST',{token,password:'FreshPrep-invited-user-2026!'},'');
   expect(accepted.status).toBe(200);
   expect((await request('/auth/invitations/accept','POST',{token,password:'FreshPrep-invited-user-2026!'},'')).status).toBe(400);
   const membership=await pool.query('SELECT m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE lower(u.email)=lower($1) AND m.organization_id=$2',[invitedEmail,producerOrg]);
   expect(membership.rows).toEqual([{role:'CUSTOMER_BUYER'}]);
   expect((await request('/v1/invitations','GET',undefined,customerToken)).status).toBe(403);
  }finally{
   vi.unstubAllGlobals();
   for(const [key,value] of Object.entries(oldEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
 });
 it('audits staff creation and enforces organisation-scoped role changes without Super Admin escalation',async()=>{
  const email='freshprep-ci-staff-'+Date.now()+'@example.invalid';
  const created=await request('/v1/admin/staff','POST',{email,password:'FreshPrep-staff-password-2026!',roles:['OPERATOR']});
  expect(created.status).toBe(201);
  const staff=await created.json() as {id:string;roles:string[]};
  expect(staff.roles).toEqual(['OPERATOR']);
  const escalation=await request('/v1/admin/staff/'+staff.id+'/roles','PATCH',{roles:['SUPERADMIN']});
  expect(escalation.status).toBe(403);
  const changed=await request('/v1/admin/staff/'+staff.id+'/roles','PATCH',{roles:['QC']});
  expect(changed.status).toBe(200);
  const membership=await pool.query('SELECT role FROM memberships WHERE user_id=$1 AND organization_id=$2',[staff.id,producerOrg]);
  expect(membership.rows).toEqual([{role:'QC'}]);
  const audit=await pool.query("SELECT event_type FROM security_audit_events WHERE target_user_id=$1 AND event_type IN ('STAFF_ACCOUNT_CREATED','USER_ROLE_CHANGED') ORDER BY created_at",[staff.id]);
  expect(audit.rows.map(row=>row.event_type)).toEqual(['STAFF_ACCOUNT_CREATED','USER_ROLE_CHANGED']);
  expect((await request('/v1/admin/staff/'+staff.id+'/roles','PATCH',{roles:['OPERATOR']},customerToken)).status).toBe(403);
 });
 it('allows only Super Admin to revoke every active session in its organisation',async()=>{
  const customerDenied=await request('/v1/admin/sessions/revoke-all','POST',{},customerToken);
  expect(customerDenied.status).toBe(403);
  const adminResult=await request('/v1/admin/sessions/revoke-all','POST',{});
  expect(adminResult.status).toBe(200);
  expect((await adminResult.json() as {revokedCount:number}).revokedCount).toBeGreaterThan(0);
  expect((await request('/v1/me')).status).toBe(401);
 });
});
