import {Hono} from 'hono';
import {z} from 'zod';
import type {Pool} from 'pg';
import {canAny,type Role} from './authorization.js';
import {BusinessFailure,inTransaction,recordEvent,systemEvent,respondError,logInternalError} from './ops-db.js';
import {notifyOrganization} from './notification-service.js';
import {writeSecurityAudit} from './security-audit.js';
import {localDate} from './scheduling.js';
type Env={Variables:{userId:string;organizationId:string;roles:Role[];requestId?:string}};
const uuid=z.string().uuid();
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{try{localDate(v);return true;}catch{return false;}});
const receiptInput=z.object({
 buyerOrganizationId:uuid,amountPaise:z.number().int().positive().max(100_000_000_000),
 paymentMethod:z.enum(['UPI','BANK_TRANSFER','CASH','CHEQUE','CARD','OTHER']),
 reference:z.string().trim().min(4).max(120),receivedOn:date,note:z.string().trim().max(500).optional(),
 allocations:z.array(z.object({invoiceId:uuid,amountPaise:z.number().int().positive()})).max(100).default([])
});
const creditInput=z.object({amountPaise:z.number().int().positive(),reason:z.string().trim().min(5).max(500)});
function requirePermission(roles:Role[],permission:string){if(!canAny(roles,permission))throw new BusinessFailure(403,'You do not have permission to perform this finance action');}
function parse<T extends z.ZodTypeAny>(value:unknown,schema:T):z.infer<T>{const r=schema.safeParse(value);if(!r.success)throw new BusinessFailure(400,'Invalid request: '+r.error.issues.map(i=>i.path.join('.')).join(', '));return r.data;}
function idParam(c:{req:{param:(key:string)=>string}},key:string){const r=uuid.safeParse(c.req.param(key));if(!r.success)throw new BusinessFailure(400,'Invalid resource ID');return r.data;}
export function createFinanceRoutes(pool:Pool){
 const app=new Hono<Env>();
 app.onError((err,c)=>{const e=respondError(err);if(e.status===500)logInternalError('finance-routes',err,c.get('requestId'));return c.json(e.status===500?{error:e.message,requestId:c.get('requestId')}:{error:e.message},e.status);});
 app.get('/finance/statements/me',async c=>{
  requirePermission(c.get('roles'),'invoices:read');
  return statement(c,c.get('organizationId'));
 });
 app.get('/finance/statements/:buyerOrganizationId',async c=>{
  requirePermission(c.get('roles'),'finance:read');
  const buyerId=idParam(c,'buyerOrganizationId');
  return statement(c,buyerId);
 });
 async function statement(c:any,buyerId:string){
  const roles=c.get('roles'),customer=roles.some((r:Role)=>r==='CUSTOMER_ADMIN'||r==='CUSTOMER_BUYER'||r==='CUSTOMER_VIEWER');
  if(customer&&buyerId!==c.get('organizationId'))throw new BusinessFailure(404,'Customer account not found');
  const from=c.req.query('from'),to=c.req.query('to');
  if((from&&!date.safeParse(from).success)||(to&&!date.safeParse(to).success)||(from&&to&&from>to))throw new BusinessFailure(400,'Use a valid date range (YYYY-MM-DD)');
  const org=c.get('organizationId');
  const q=await pool.query(`
   SELECT entry_date,entry_type,reference,description,debit_paise::bigint,credit_paise::bigint
   FROM (
    SELECT i.created_at::date AS entry_date,'INVOICE'::text AS entry_type,i.invoice_number::text AS reference,
     'Invoice for order '||left(i.order_id::text,8) AS description,i.total_paise::bigint AS debit_paise,0::bigint AS credit_paise
    FROM finance_invoices i WHERE i.buyer_organization_id=$1 AND ($2::uuid IS NULL OR i.producer_organization_id=$2)
    UNION ALL
    SELECT r.received_on,'PAYMENT',r.receipt_number::text,r.payment_method||' payment · '||r.reference,0::bigint,r.amount_paise::bigint
    FROM finance_receipts r WHERE r.buyer_organization_id=$1 AND ($2::uuid IS NULL OR r.producer_organization_id=$2)
    UNION ALL
    SELECT COALESCE(cn.approved_at,cn.created_at)::date,'CREDIT_NOTE',cn.credit_number::text,cn.reason,0::bigint,cn.amount_paise::bigint
    FROM finance_credit_notes cn JOIN finance_invoices i ON i.id=cn.invoice_id
    WHERE i.buyer_organization_id=$1 AND cn.status='APPROVED' AND ($2::uuid IS NULL OR i.producer_organization_id=$2)
    UNION ALL
    SELECT r.refunded_at::date,'REFUND',r.refund_number::text,r.reason,0::bigint,r.amount_paise::bigint
    FROM refund_requests r WHERE r.buyer_organization_id=$1 AND r.status='REFUNDED' AND ($2::uuid IS NULL OR r.producer_organization_id=$2)
   ) ledger
   WHERE ($3::date IS NULL OR entry_date >= $3::date) AND ($4::date IS NULL OR entry_date <= $4::date)
   ORDER BY entry_date,entry_type,reference
  `,[buyerId,customer?null:org,from??null,to??null]);
  let running=0;
  const entries=q.rows.map((row:any)=>{const debit=Number(row.debit_paise||0),credit=Number(row.credit_paise||0);running+=debit-credit;return {...row,debit_paise:debit,credit_paise:credit,balance_paise:running};});
  return c.json({buyerOrganizationId:buyerId,producerOrganizationId:customer?null:org,from:from??null,to:to??null,entries,closingBalancePaise:running,currency:'INR'});
 }
 app.get('/finance/summary',async c=>{
  requirePermission(c.get('roles'),'finance:read');const org=c.get('organizationId');
  const [invoices,receipts,credits]=await Promise.all([
   pool.query('SELECT count(*)::int AS invoice_count,COALESCE(sum(total_paise),0)::bigint AS invoiced_paise,COALESCE(sum(total_paise-COALESCE(paid.paid_paise,0)),0)::bigint AS outstanding_paise FROM finance_invoices i LEFT JOIN LATERAL(SELECT sum(a.amount_paise) AS paid_paise FROM finance_allocations a WHERE a.invoice_id=i.id) paid ON true WHERE i.producer_organization_id=$1 AND i.status<>\'VOID\'',[org]),
   pool.query('SELECT COALESCE(sum(amount_paise),0)::bigint AS received_paise,count(*)::int AS receipt_count FROM finance_receipts WHERE producer_organization_id=$1',[org]),
   pool.query('SELECT COALESCE(sum(cn.amount_paise),0)::bigint AS approved_credit_paise FROM finance_credit_notes cn JOIN finance_invoices i ON i.id=cn.invoice_id WHERE i.producer_organization_id=$1 AND cn.status=\'APPROVED\'',[org])
  ]);
  return c.json({invoices:invoices.rows[0],receipts:receipts.rows[0],credits:credits.rows[0],currency:'INR',taxInvoiceIssuingEnabled:false});
 });
 app.get('/finance/receivables/aging',async c=>{
  requirePermission(c.get('roles'),'finance:read');
  const q=await pool.query(`
   WITH invoice_balances AS (
    SELECT i.id,i.invoice_number,i.buyer_organization_id,b.name AS buyer_name,i.created_at::date AS invoice_date,
     (i.created_at::date+COALESCE(cc.payment_terms_days,0)) AS due_date,
     GREATEST(i.total_paise-COALESCE(p.paid_paise,0)-COALESCE(cr.credited_paise,0),0)::bigint AS outstanding_paise,
     (CURRENT_DATE-(i.created_at::date+COALESCE(cc.payment_terms_days,0)))::int AS days_past_due
    FROM finance_invoices i
    JOIN orders o ON o.id=i.order_id
    LEFT JOIN customer_contracts cc ON cc.id=o.contract_id
    JOIN organizations b ON b.id=i.buyer_organization_id
    LEFT JOIN LATERAL(SELECT sum(a.amount_paise) AS paid_paise FROM finance_allocations a WHERE a.invoice_id=i.id) p ON true
    LEFT JOIN LATERAL(SELECT sum(cn.amount_paise) AS credited_paise FROM finance_credit_notes cn WHERE cn.invoice_id=i.id AND cn.status='APPROVED') cr ON true
    WHERE i.producer_organization_id=$1 AND i.status<>'VOID'
   ), aged AS (
    SELECT *,CASE WHEN days_past_due<=0 THEN 'Not due' WHEN days_past_due<=30 THEN '1-30 days' WHEN days_past_due<=60 THEN '31-60 days' WHEN days_past_due<=90 THEN '61-90 days' ELSE 'Over 90 days' END AS age_bucket,
     CASE WHEN days_past_due<=0 THEN 0 WHEN days_past_due<=30 THEN 1 WHEN days_past_due<=60 THEN 2 WHEN days_past_due<=90 THEN 3 ELSE 4 END AS bucket_order
    FROM invoice_balances WHERE outstanding_paise>0
   )
   SELECT buyer_organization_id,buyer_name,age_bucket,count(*)::int AS invoice_count,
    sum(outstanding_paise)::bigint AS outstanding_paise,min(bucket_order)::int AS bucket_order
   FROM aged GROUP BY buyer_organization_id,buyer_name,age_bucket,bucket_order
   ORDER BY bucket_order,buyer_name
  `,[c.get('organizationId')]);
  const rows=q.rows.map((row:any)=>({...row,outstanding_paise:Number(row.outstanding_paise)}));
  return c.json({asOf:new Date().toISOString().slice(0,10),basis:'Due-date ageing uses each order contract payment term (0 days when no contract applies); outstanding excludes allocated receipts and approved credit notes',rows,
   totalOutstandingPaise:rows.reduce((sum:any,row:any)=>sum+row.outstanding_paise,0),currency:'INR'});
 });
 app.get('/finance/ready-orders',async c=>{
  requirePermission(c.get('roles'),'finance:read');
  const q=await pool.query('SELECT o.id,o.delivery_date::text AS delivery_date,o.total_paise,b.name AS buyer_name,k.name AS kitchen_name FROM orders o JOIN organizations b ON b.id=o.organization_id JOIN kitchens k ON k.id=o.kitchen_id LEFT JOIN finance_invoices i ON i.order_id=o.id WHERE o.producer_organization_id=$1 AND o.state=\'DELIVERED\' AND i.id IS NULL ORDER BY o.delivery_date DESC LIMIT 200',[c.get('organizationId')]);
  return c.json(q.rows);
 });
 app.get('/finance/invoices',async c=>{
  const roles=c.get('roles'),org=c.get('organizationId'),producer=canAny(roles,'finance:read');
  if(!producer&&!canAny(roles,'invoices:read'))throw new BusinessFailure(403,'Permission denied');
  const q=producer?
   await pool.query('SELECT i.id,i.invoice_number,i.order_id,i.buyer_organization_id,b.name AS buyer_name,i.status,i.currency,i.subtotal_paise,i.delivery_fee_paise,i.discount_paise,i.tax_paise,i.total_paise,i.tax_policy_status,i.created_at,COALESCE(p.paid_paise,0)::bigint AS paid_paise,(SELECT COALESCE(sum(cn.amount_paise),0)::bigint FROM finance_credit_notes cn WHERE cn.invoice_id=i.id AND cn.status=\'APPROVED\') AS credited_paise FROM finance_invoices i JOIN organizations b ON b.id=i.buyer_organization_id LEFT JOIN LATERAL(SELECT sum(a.amount_paise) AS paid_paise FROM finance_allocations a WHERE a.invoice_id=i.id) p ON true WHERE i.producer_organization_id=$1 ORDER BY i.created_at DESC LIMIT 500',[org]):
   await pool.query('SELECT i.id,i.invoice_number,i.order_id,i.status,i.currency,i.subtotal_paise,i.delivery_fee_paise,i.discount_paise,i.tax_paise,i.total_paise,i.tax_policy_status,i.created_at,COALESCE(p.paid_paise,0)::bigint AS paid_paise,(SELECT COALESCE(sum(cn.amount_paise),0)::bigint FROM finance_credit_notes cn WHERE cn.invoice_id=i.id AND cn.status=\'APPROVED\') AS credited_paise FROM finance_invoices i LEFT JOIN LATERAL(SELECT sum(a.amount_paise) AS paid_paise FROM finance_allocations a WHERE a.invoice_id=i.id) p ON true WHERE i.buyer_organization_id=$1 ORDER BY i.created_at DESC LIMIT 200',[org]);
  return c.json(q.rows);
 });
 app.post('/finance/invoices/from-order/:orderId',async c=>{
  requirePermission(c.get('roles'),'finance:write');const orderId=idParam(c,'orderId');
  const result=await inTransaction(pool,async tx=>{
   const order=await tx.query('SELECT id,organization_id,producer_organization_id,state,subtotal_paise,delivery_fee_paise,discount_paise,total_paise,pricing_snapshot FROM orders WHERE id=$1 AND producer_organization_id=$2 FOR UPDATE',[orderId,c.get('organizationId')]);
   if(!order.rowCount)throw new BusinessFailure(404,'Order not found for this supplier account');
   const o=order.rows[0];if(o.state!=='DELIVERED')throw new BusinessFailure(409,'An invoice can only be prepared after the order is marked delivered');
   const existing=await tx.query('SELECT id,invoice_number,status FROM finance_invoices WHERE order_id=$1',[orderId]);
   if(existing.rowCount)return {...existing.rows[0],replayed:true};
   const inserted=await tx.query('INSERT INTO finance_invoices(producer_organization_id,buyer_organization_id,order_id,status,subtotal_paise,delivery_fee_paise,discount_paise,tax_paise,total_paise,tax_policy_status,snapshot,created_by) VALUES($1,$2,$3,\'PROVISIONAL\',$4,$5,$6,0,$7,\'PENDING_APPROVAL\',$8::jsonb,$9) RETURNING id,invoice_number,status,total_paise,tax_policy_status',
    [c.get('organizationId'),o.organization_id,orderId,o.subtotal_paise,o.delivery_fee_paise,o.discount_paise??0,o.total_paise,JSON.stringify({source:'DELIVERED_ORDER',pricing:o.pricing_snapshot,documentNotice:'PROVISIONAL — NOT A GST TAX INVOICE; tax policy approval required'}),c.get('userId')]);
   const invoice=inserted.rows[0];
   await recordEvent(tx,c.get('organizationId'),c.get('userId'),systemEvent('PROVISIONAL_INVOICE_CREATED','INVOICE',invoice.id),'PROVISIONAL_INVOICE_CREATED','INVOICE',invoice.id);
   await writeSecurityAudit(tx,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'FINANCE_INVOICE_PROVISIONAL_CREATED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{invoiceId:invoice.id,invoiceNumber:String(invoice.invoice_number),totalPaise:Number(invoice.total_paise)}});
   await notifyOrganization(tx,o.organization_id,['CUSTOMER_ADMIN','CUSTOMER_BUYER'],'FINANCE','Invoice prepared','A provisional invoice is available for your delivered order.','INVOICE',invoice.id,'PROVISIONAL_INVOICE:'+invoice.id,{invoiceNumber:invoice.invoice_number});
   return {...invoice,replayed:false};
  });
  return c.json(result,result.replayed?200:201);
 });
 app.post('/finance/receipts',async c=>{
  requirePermission(c.get('roles'),'finance:write');const d=parse(await c.req.json().catch(()=>null),receiptInput);
  if(d.allocations.reduce((s,a)=>s+a.amountPaise,0)>d.amountPaise)throw new BusinessFailure(422,'Allocations cannot exceed the receipt amount');
  if(new Set(d.allocations.map(a=>a.invoiceId)).size!==d.allocations.length)throw new BusinessFailure(422,'An invoice may appear only once per receipt');
  const result=await inTransaction(pool,async tx=>{
   const buyer=await tx.query('SELECT id FROM organizations WHERE id=$1 AND kind=\'CUSTOMER\'',[d.buyerOrganizationId]);
   if(!buyer.rowCount)throw new BusinessFailure(422,'Select a valid customer organisation');
   const duplicate=await tx.query('SELECT id FROM finance_receipts WHERE producer_organization_id=$1 AND reference=$2',[c.get('organizationId'),d.reference]);if(duplicate.rowCount)throw new BusinessFailure(409,'This payment reference has already been recorded');
   const receipt=await tx.query('INSERT INTO finance_receipts(producer_organization_id,buyer_organization_id,amount_paise,payment_method,reference,received_on,note,created_by) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8) RETURNING id,receipt_number,amount_paise',[c.get('organizationId'),d.buyerOrganizationId,d.amountPaise,d.paymentMethod,d.reference??null,d.receivedOn,d.note??null,c.get('userId')]);
   let allocated=0;
   for(const a of d.allocations){
    const invoice=await tx.query('SELECT id,total_paise,buyer_organization_id FROM finance_invoices WHERE id=$1 AND producer_organization_id=$2 AND status IN (\'PROVISIONAL\',\'ISSUED\') FOR UPDATE',[a.invoiceId,c.get('organizationId')]);
    if(!invoice.rowCount||invoice.rows[0].buyer_organization_id!==d.buyerOrganizationId)throw new BusinessFailure(422,'Every allocated invoice must belong to the selected customer and supplier');
    const paid=await tx.query('SELECT COALESCE(sum(amount_paise),0)::bigint AS n FROM finance_allocations WHERE invoice_id=$1',[a.invoiceId]);
    const credits=await tx.query('SELECT COALESCE(sum(amount_paise),0)::bigint AS n FROM finance_credit_notes WHERE invoice_id=$1 AND status<>\'VOID\'',[a.invoiceId]);
    const outstanding=Number(invoice.rows[0].total_paise)-Number(paid.rows[0].n)-Number(credits.rows[0].n);
    if(a.amountPaise>outstanding)throw new BusinessFailure(409,'Allocation exceeds the invoice outstanding balance');
    await tx.query('INSERT INTO finance_allocations(receipt_id,invoice_id,amount_paise,created_by) VALUES($1,$2,$3,$4)',[receipt.rows[0].id,a.invoiceId,a.amountPaise,c.get('userId')]);allocated+=a.amountPaise;
   }
   await recordEvent(tx,c.get('organizationId'),c.get('userId'),systemEvent('PAYMENT_RECEIPT_RECORDED','RECEIPT',receipt.rows[0].id),'PAYMENT_RECEIPT_RECORDED','RECEIPT',receipt.rows[0].id);
   await writeSecurityAudit(tx,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'FINANCE_RECEIPT_RECORDED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{receiptId:receipt.rows[0].id,amountPaise:d.amountPaise,paymentMethod:d.paymentMethod,allocationCount:d.allocations.length}});
   await notifyOrganization(tx,d.buyerOrganizationId,['CUSTOMER_ADMIN','CUSTOMER_BUYER'],'FINANCE','Payment received','A payment receipt has been recorded against your supplier account.','RECEIPT',receipt.rows[0].id,'PAYMENT_RECEIPT:'+receipt.rows[0].id,{receiptNumber:receipt.rows[0].receipt_number});
   return {...receipt.rows[0],allocatedPaise:allocated,unallocatedPaise:d.amountPaise-allocated};
  });
  return c.json(result,201);
 });
 app.post('/finance/invoices/:invoiceId/credit-notes',async c=>{
  requirePermission(c.get('roles'),'finance:write');const invoiceId=idParam(c,'invoiceId'),d=parse(await c.req.json().catch(()=>null),creditInput);
  const result=await inTransaction(pool,async tx=>{
   const invoice=await tx.query('SELECT id,total_paise FROM finance_invoices WHERE id=$1 AND producer_organization_id=$2 FOR UPDATE',[invoiceId,c.get('organizationId')]);
   if(!invoice.rowCount)throw new BusinessFailure(404,'Invoice not found');
   const paid=await tx.query('SELECT COALESCE(sum(amount_paise),0)::bigint AS n FROM finance_allocations WHERE invoice_id=$1',[invoiceId]);
   const credits=await tx.query('SELECT COALESCE(sum(amount_paise),0)::bigint AS n FROM finance_credit_notes WHERE invoice_id=$1 AND status<>\'VOID\'',[invoiceId]);
   if(d.amountPaise>Number(invoice.rows[0].total_paise)-Number(paid.rows[0].n)-Number(credits.rows[0].n))throw new BusinessFailure(409,'Credit note exceeds the remaining invoice balance');
   const row=await tx.query('INSERT INTO finance_credit_notes(invoice_id,amount_paise,reason,created_by) VALUES($1,$2,$3,$4) RETURNING id,credit_number,status,amount_paise',[invoiceId,d.amountPaise,d.reason,c.get('userId')]);
   await recordEvent(tx,c.get('organizationId'),c.get('userId'),systemEvent('CREDIT_NOTE_DRAFTED','CREDIT_NOTE',row.rows[0].id),'CREDIT_NOTE_DRAFTED','CREDIT_NOTE',row.rows[0].id);
   await writeSecurityAudit(tx,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'FINANCE_CREDIT_NOTE_DRAFTED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{creditNoteId:row.rows[0].id,invoiceId,amountPaise:d.amountPaise}});return row.rows[0];
  });return c.json(result,201);
 });
 app.patch('/finance/credit-notes/:creditId/approve',async c=>{
  requirePermission(c.get('roles'),'finance:write');const creditId=idParam(c,'creditId');
  const result=await inTransaction(pool,async tx=>{
   const lookup=await tx.query('SELECT cn.invoice_id FROM finance_credit_notes cn JOIN finance_invoices i ON i.id=cn.invoice_id WHERE cn.id=$1 AND i.producer_organization_id=$2',[creditId,c.get('organizationId')]);
   if(!lookup.rowCount)throw new BusinessFailure(404,'Credit note not found');
   const invoice=await tx.query('SELECT id,total_paise FROM finance_invoices WHERE id=$1 FOR UPDATE',[lookup.rows[0].invoice_id]);
   const note=await tx.query('SELECT cn.id,cn.invoice_id,cn.amount_paise,cn.status FROM finance_credit_notes cn WHERE cn.id=$1 AND cn.invoice_id=$2 FOR UPDATE',[creditId,lookup.rows[0].invoice_id]);
   if(!note.rowCount)throw new BusinessFailure(404,'Credit note not found');
   if(note.rows[0].status!=='DRAFT')throw new BusinessFailure(409,'Only draft credit notes can be approved');
   const paid=await tx.query('SELECT COALESCE(sum(amount_paise),0)::bigint AS n FROM finance_allocations WHERE invoice_id=$1',[note.rows[0].invoice_id]);
   const credits=await tx.query('SELECT COALESCE(sum(amount_paise),0)::bigint AS n FROM finance_credit_notes WHERE invoice_id=$1 AND status<>\'VOID\'',[note.rows[0].invoice_id]);
   if(Number(paid.rows[0].n)+Number(credits.rows[0].n)>Number(invoice.rows[0].total_paise))throw new BusinessFailure(409,'Credit note reservations exceed the remaining invoice balance');
   await tx.query('UPDATE finance_credit_notes SET status=\'APPROVED\',approved_by=$2,approved_at=now() WHERE id=$1',[creditId,c.get('userId')]);
   await recordEvent(tx,c.get('organizationId'),c.get('userId'),systemEvent('CREDIT_NOTE_APPROVED','CREDIT_NOTE',creditId),'CREDIT_NOTE_APPROVED','CREDIT_NOTE',creditId);
   await writeSecurityAudit(tx,{organizationId:c.get('organizationId'),actorUserId:c.get('userId'),eventType:'FINANCE_CREDIT_NOTE_APPROVED',outcome:'SUCCESS',requestId:c.get('requestId'),details:{creditNoteId:creditId,invoiceId:note.rows[0].invoice_id,amountPaise:Number(note.rows[0].amount_paise)}});
   const buyer=await tx.query('SELECT buyer_organization_id FROM finance_invoices WHERE id=$1',[note.rows[0].invoice_id]);
   await notifyOrganization(tx,buyer.rows[0].buyer_organization_id,['CUSTOMER_ADMIN','CUSTOMER_BUYER'],'FINANCE','Credit note approved','A credit note has been approved for your invoice.','CREDIT_NOTE',creditId,'CREDIT_NOTE_APPROVED:'+creditId);return {id:creditId,status:'APPROVED'};
  });return c.json(result);
 });
 return app;
}
