import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {apiRequest,FriendlyApiError} from './api-errors';

type Tab='Procurement'|'Cutting'|'Quality'|'Packing'|'Delivery';
type OrderItem={variantId:string;vegetableId:string;description:string;grams:number|string};
type OrderOption={id:string;delivery_date:string;slot_id:string;slot_label:string;state:string;kitchen:string;customer:string;items:OrderItem[]};
type BatchOption={id:string;order_id:string;variant_id:string;state:string;input_grams:number|string;output_grams:number|string|null;waste_grams:number|string|null;delivery_date:string;slot_label:string;vegetable:string;preparation:string;size:string};
type ProductionSummarySlot={slotId:string;slot:string;requiredGrams:number|string;orderCount:number;inputGrams:number|string;qcApprovedGrams:number|string;packedGrams:number|string};
type ProductionSummary={variant_id:string;sku:string;vegetable:string;preparation:string;size:string;daily_required_grams:number|string;order_count:number;input_grams:number|string;qc_approved_grams:number|string;packed_grams:number|string;slot_breakdown:ProductionSummarySlot[]};
type ActionOptions={
 suppliers:{id:string;name:string;active:boolean}[];
 purchases:{id:string;status:string;supplier_id:string;supplier:string}[];
 vegetables:{id:string;name:string}[];
 variants:{id:string;vegetable_id:string;sku:string;vegetable:string;preparation:string;size:string}[];
 rawLots:{id:string;vegetable_id:string;vegetable:string;supplier_lot:string|null;usable_grams:number|string}[];
 orders:OrderOption[];
 batches:BatchOption[];
 drivers:{id:string;email:string}[];
 slots:{id:string;label:string;zone_code:string}[];
 runs:{id:string;driver_id:string;driver_email:string;slot_id:string;slot_label:string;delivery_date:string;status:string}[];
 stops:{id:string;run_id:string;order_id:string;stop_number:number;status:string;driver_id:string;delivery_date:string;slot_label:string;kitchen:string;customer:string}[];
};
type Props={base:string;token:string;tab:Tab;roles:string[];date:string;onChanged:()=>void;onSessionExpired:()=>void};
const empty:ActionOptions={suppliers:[],purchases:[],vegetables:[],variants:[],rawLots:[],orders:[],batches:[],drivers:[],slots:[],runs:[],stops:[]};
const roleCan=(roles:string[],permission:string)=>{
 if(roles.includes('SUPERADMIN'))return true;
 const matrix:Record<string,string[]>={
  'procurement:write':['PROCUREMENT'],'inventory:write':['STORE'],
  'production:read':['STORE','OPERATOR','PRODUCTION_SUPERVISOR','QC'],
  'production:write':['OPERATOR','PRODUCTION_SUPERVISOR'],
  'qc:approve':['QC'],'packing:write':['PACKER'],
  'delivery:assign':['DISPATCH'],'delivery:pod':['DRIVER']
 };
 return (matrix[permission]||[]).some(role=>roles.includes(role));
};
const localInput=(date:Date)=>new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
async function captureEvent(eventType:string,subjectType:string){
 const base={eventType,subjectType,subjectId:'pending',details:{client:'freshprep-secure-web',recordedAt:new Date().toISOString()}};
 if(typeof navigator==='undefined'||!navigator.geolocation)
  return {...base,location:{source:'UNAVAILABLE',unavailableReason:'Browser location is unavailable',consentStatus:'NOT_REQUESTED'}};
 return new Promise<any>(resolve=>navigator.geolocation.getCurrentPosition(
  position=>resolve({...base,location:{source:'DEVICE_GPS',latitude:position.coords.latitude,longitude:position.coords.longitude,
   accuracyMeters:Math.max(0,position.coords.accuracy??0),capturedAt:new Date(position.timestamp).toISOString(),consentStatus:'GRANTED'}}),
  error=>resolve({...base,location:{source:'UNAVAILABLE',unavailableReason:error.code===1?'Browser location permission denied':'Browser location unavailable',
   consentStatus:error.code===1?'DENIED':'NOT_REQUESTED'}}),
  {enableHighAccuracy:false,timeout:6000,maximumAge:0}
 ));
}
function Field({label,value,onChange,type='text',required=true,full=false,step}:{label:string;value:string;onChange:(v:string)=>void;type?:string;required?:boolean;full?:boolean;step?:string}){
 return <label className={'fp-ops-field'+(full?' full':'')}><span>{label}</span><input type={type} value={value} onChange={e=>onChange(e.target.value)} required={required} min={type==='number'?'0':undefined} step={step}/></label>;
}
function Choice({label,value,onChange,options,placeholder='Select an option',full=false,disabled=false}:{label:string;value:string;onChange:(v:string)=>void;options:{value:string;label:string}[];placeholder?:string;full?:boolean;disabled?:boolean}){
 return <label className={'fp-ops-field'+(full?' full':'')}><span>{label}</span><select value={value} onChange={e=>onChange(e.target.value)} required disabled={disabled||!options.length}><option value="">{options.length?placeholder:'No eligible records available'}</option>{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
}
function ActionCard({title,description,children}:{title:string;description:string;children:React.ReactNode}){
 return <article className="fp-ops-action"><h4>{title}</h4><p>{description}</p>{children}</article>;
}
export default function SecureOperations({base,token,tab,roles,date,onChanged,onSessionExpired}:Props){
 const [options,setOptions]=useState<ActionOptions>(empty);
 const [productionSummary,setProductionSummary]=useState<ProductionSummary[]>([]);
 const [summaryLoading,setSummaryLoading]=useState(false),[summaryError,setSummaryError]=useState('');
 const sessionExpired=useRef(onSessionExpired);
 useEffect(()=>{sessionExpired.current=onSessionExpired;},[onSessionExpired]);
 const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [supplierName,setSupplierName]=useState(''),[supplierId,setSupplierId]=useState('');
 const [purchaseId,setPurchaseId]=useState(''),[vegetableId,setVegetableId]=useState('');
 const [receivedGrams,setReceivedGrams]=useState(''),[usableGrams,setUsableGrams]=useState(''),[rejectedGrams,setRejectedGrams]=useState('0'),[supplierLot,setSupplierLot]=useState('');
 const [orderId,setOrderId]=useState(''),[variantId,setVariantId]=useState(''),[rawLotId,setRawLotId]=useState(''),[inputGrams,setInputGrams]=useState('');
 const [reworkBatchId,setReworkBatchId]=useState(''),[reworkNote,setReworkNote]=useState('');
 const [traceLotId,setTraceLotId]=useState(''),[traceRows,setTraceRows]=useState<Record<string,unknown>[]>([]),[traceBusy,setTraceBusy]=useState(false),[traceError,setTraceError]=useState('');
 const [batchId,setBatchId]=useState(''),[outputGrams,setOutputGrams]=useState(''),[wasteGrams,setWasteGrams]=useState('0');
 const [qcPassed,setQcPassed]=useState('true'),[findings,setFindings]=useState('Visual inspection completed'),[temperatureC,setTemperatureC]=useState('');
 const [netGrams,setNetGrams]=useState(''),[labelCode,setLabelCode]=useState('FP-'+Date.now().toString(36).toUpperCase()),[useBy,setUseBy]=useState(localInput(new Date(Date.now()+3*86400000)));
 const [driverId,setDriverId]=useState(''),[slotId,setSlotId]=useState(''),[runId,setRunId]=useState(''),[stopNumber,setStopNumber]=useState('1'),[arrivalStopId,setArrivalStopId]=useState(''),[podStopId,setPodStopId]=useState(''),[receivedBy,setReceivedBy]=useState(''),[podNotes,setPodNotes]=useState('');
 const [failedStopId,setFailedStopId]=useState(''),[failureReason,setFailureReason]=useState('CUSTOMER_UNAVAILABLE'),[failureNotes,setFailureNotes]=useState('');
 const [partialStopId,setPartialStopId]=useState(''),[partialDeliveredGrams,setPartialDeliveredGrams]=useState(''),[partialNotes,setPartialNotes]=useState('');
 const [retryStopId,setRetryStopId]=useState(''),[retryNotes,setRetryNotes]=useState('');
 const load=useCallback(async()=>{
  setLoading(true);setError('');
  try{
   const result=await apiRequest<ActionOptions>(base,'/v1/ops/action-options',{token});
   setOptions({...empty,...result});
  }catch(e){
   if(e instanceof FriendlyApiError&&e.status===401)sessionExpired.current();
   setError(e instanceof Error?e.message:'Unable to load operational action choices');
  }finally{setLoading(false);}
 },[base,token]);
 useEffect(()=>{void load();},[load,tab,date]);
 useEffect(()=>{
  if(tab!=='Cutting'||!roleCan(roles,'production:read')){
   setProductionSummary([]);setSummaryError('');setSummaryLoading(false);return;
  }
  if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(date)){
   setProductionSummary([]);setSummaryError('Choose a valid delivery date to view consolidated production demand.');return;
  }
  let active=true;setSummaryLoading(true);setSummaryError('');
  apiRequest<ProductionSummary[]>(base,'/v1/ops/production-summary?date='+encodeURIComponent(date),{token})
   .then(rows=>{if(active)setProductionSummary(rows);})
   .catch(e=>{
    if(!active)return;
    if(e instanceof FriendlyApiError&&e.status===401)sessionExpired.current();
    setSummaryError(e instanceof Error?e.message:'Unable to load consolidated production demand');
   })
   .finally(()=>{if(active)setSummaryLoading(false);});
  return ()=>{active=false;};
 },[base,token,tab,date,roles.join('|')]);
 const selectedOrder=options.orders.find(o=>o.id===orderId);
 const selectedVariant=selectedOrder?.items.find(i=>i.variantId===variantId);
 const matchingLots=selectedVariant?options.rawLots.filter(l=>l.vegetable_id===selectedVariant.vegetableId&&Number(l.usable_grams)>0):[];
 const eligibleOrders=options.orders.filter(o=>['CONFIRMED','IN_PRODUCTION'].includes(o.state));
 const processingBatches=options.batches.filter(b=>b.state==='PROCESSING');
 const qcBatches=options.batches.filter(b=>b.state==='AWAITING_QC');
 const packableBatches=options.batches.filter(b=>['QC_PASSED','PACKED'].includes(b.state));
 const packedOrders=options.orders.filter(o=>o.state==='PACKED');
 const selectedRun=options.runs.find(r=>r.id===runId);
 const assignableOrders=packedOrders.filter(o=>!selectedRun||(o.slot_id===selectedRun.slot_id&&o.delivery_date===selectedRun.delivery_date));
 const openStops=options.stops.filter(s=>['PENDING','ARRIVED'].includes(s.status));
 const failedStops=options.stops.filter(s=>s.status==='FAILED');
 async function lookupTraceability(){
  if(!traceLotId)return;
  setTraceBusy(true);setTraceError('');
  try{
   const rows=await apiRequest<Record<string,unknown>[]>(base,'/v1/ops/raw-lots/'+encodeURIComponent(traceLotId)+'/traceability',{token});
   setTraceRows(rows);
  }catch(e){
   if(e instanceof FriendlyApiError&&e.status===401)sessionExpired.current();
   setTraceError(e instanceof Error?e.message:'Unable to load raw-lot traceability');
  }finally{setTraceBusy(false);}
 }
 async function perform(path:string,payload:Record<string,unknown>,eventType:string,subjectType:string,success:string){
  setBusy(true);setError('');setNotice('');
  try{
   const event=await captureEvent(eventType,subjectType);
   await apiRequest(base,path,{token,method:'POST',payload:{...payload,event}});
   setNotice(success);onChanged();
   try{await load();}catch{/* load owns its own safe error state */}
  }catch(e){
   if(e instanceof FriendlyApiError&&e.status===401)onSessionExpired();
   setError(e instanceof Error?e.message:'The operation could not be completed');
  }finally{setBusy(false);}
 }
 const eventAction=(title:string,description:string,children:React.ReactNode)=><ActionCard title={title} description={description}>{children}</ActionCard>;
 const submit=(fn:()=>Promise<void>)=>(e:React.FormEvent)=>{e.preventDefault();void fn();};
 const header=<div className="fp-ops-heading"><div><h3>Secure operational actions</h3><p>These actions write to the authenticated PostgreSQL workflow. Choices are loaded from records your role is allowed to access.</p></div><button className="fp-ops-refresh" type="button" onClick={()=>void load()} disabled={loading||busy}>{loading?'Loading…':'Refresh choices'}</button></div>;
 return <section className="fp-ops-workspace" aria-label="Secure operational actions">
  {header}
  {error&&<p className="fp-ops-message error" role="alert">{error}</p>}
  {notice&&<p className="fp-ops-message success" role="status">{notice}</p>}
  {loading&&<p className="fp-ops-empty">Loading eligible records…</p>}
  {tab==='Cutting'&&roleCan(roles,'production:read')&&<ActionCard title="Daily all-slot cutting demand" description={'Consolidated by exact SKU for '+date+'. Each row shows total grams and the allocation for every delivery slot.'}>
   {summaryLoading&&<p className="fp-ops-empty" role="status" aria-live="polite">Loading daily production demand…</p>}
   {summaryError&&<p className="fp-ops-message error" role="alert">{summaryError}</p>}
   {!summaryLoading&&!summaryError&&productionSummary.length===0&&<p className="fp-ops-empty" role="status">No confirmed production demand for this date.</p>}
   {!summaryLoading&&!summaryError&&productionSummary.length>0&&<div className="fp-ops-table-wrap"><table><thead><tr><th>SKU / exact cut</th><th>Daily required</th><th>Orders</th><th>Input</th><th>QC approved</th><th>Packed</th><th>Slot allocation</th></tr></thead><tbody>
    {productionSummary.map(row=><tr key={row.variant_id}><td><strong>{row.sku}</strong><br/><span>{row.vegetable} · {row.preparation} · {row.size}</span></td>
     <td>{(Number(row.daily_required_grams)/1000).toLocaleString('en-IN',{maximumFractionDigits:2})} kg</td><td>{row.order_count}</td>
     <td>{(Number(row.input_grams)/1000).toLocaleString('en-IN',{maximumFractionDigits:2})} kg</td>
     <td>{(Number(row.qc_approved_grams)/1000).toLocaleString('en-IN',{maximumFractionDigits:2})} kg</td>
     <td>{(Number(row.packed_grams)/1000).toLocaleString('en-IN',{maximumFractionDigits:2})} kg</td>
     <td>{row.slot_breakdown.map(slot=><div key={slot.slotId}><strong>{slot.slot}:</strong> {(Number(slot.requiredGrams)/1000).toLocaleString('en-IN',{maximumFractionDigits:2})} kg <span>({slot.orderCount} orders)</span></div>)}</td></tr>)}
   </tbody></table></div>}
  </ActionCard>}
  <div className="fp-ops-grid">
   {tab==='Procurement'&&roleCan(roles,'procurement:write')&&eventAction('Create supplier','Add an approved supplier to this producer organisation.',<form className="fp-ops-form" onSubmit={submit(async()=>{await perform('/v1/ops/suppliers',{name:supplierName},'SUPPLIER_CREATED','SUPPLIER','Supplier created.');setSupplierName('');})}>
    <Field label="Supplier business name" value={supplierName} onChange={setSupplierName} full/>
    <button className="fp-ops-submit" disabled={busy}>Create supplier</button></form>)}
   {tab==='Procurement'&&roleCan(roles,'procurement:write')&&eventAction('Create purchase order','Create a purchase order for a registered supplier.',<form className="fp-ops-form" onSubmit={submit(async()=>{await perform('/v1/ops/purchases',{supplierId},'PURCHASE_ORDER_CREATED','PURCHASE','Purchase order created.');setSupplierId('');})}>
    <Choice label="Supplier" value={supplierId} onChange={setSupplierId} options={options.suppliers.filter(s=>s.active).map(s=>({value:s.id,label:s.name}))} full/>
    <button className="fp-ops-submit" disabled={busy||!options.suppliers.some(s=>s.id===supplierId)}>Create purchase order</button></form>)}
   {tab==='Procurement'&&(roleCan(roles,'procurement:write')||roleCan(roles,'inventory:write'))&&eventAction('Receive raw vegetable lot','Record received, usable and rejected weights. The service validates the lot balance and writes inventory movements.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    const received=Number(receivedGrams),usable=Number(usableGrams),rejected=Number(rejectedGrams);
    if(!Number.isSafeInteger(received)||!Number.isSafeInteger(usable)||!Number.isSafeInteger(rejected)||received<=0||usable<0||rejected<0||usable+rejected>received){setError('Enter whole-gram weights. Usable plus rejected weight cannot exceed received weight.');return;}
    await perform('/v1/ops/purchases/'+encodeURIComponent(purchaseId)+'/receive',{vegetableId,receivedGrams:received,usableGrams:usable,rejectedGrams:rejected,supplierLot:supplierLot||undefined},'RAW_LOT_RECEIVED','RAW_LOT','Raw lot received and inventory updated.');
    setReceivedGrams('');setUsableGrams('');setRejectedGrams('0');setSupplierLot('');
   })}>
    <Choice label="Purchase order" value={purchaseId} onChange={setPurchaseId} options={options.purchases.filter(p=>['APPROVED','RECEIVED'].includes(p.status)).map(p=>({value:p.id,label:p.supplier+' · '+p.id.slice(0,8)}))} full/>
    <Choice label="Vegetable" value={vegetableId} onChange={setVegetableId} options={options.vegetables.map(v=>({value:v.id,label:v.name}))}/>
    <Field label="Received (grams)" type="number" value={receivedGrams} onChange={setReceivedGrams}/>
    <Field label="Usable (grams)" type="number" value={usableGrams} onChange={setUsableGrams}/>
    <Field label="Rejected (grams)" type="number" value={rejectedGrams} onChange={setRejectedGrams}/>
    <Field label="Supplier lot reference" value={supplierLot} onChange={setSupplierLot} required={false}/>
    <button className="fp-ops-submit" disabled={busy||!purchaseId||!vegetableId}>Receive lot</button></form>)}
   {tab==='Cutting'&&roleCan(roles,'production:write')&&eventAction('Start production batch','Choose a confirmed order, one of its ordered cuts and a matching raw-material lot.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    const grams=Number(inputGrams);
    if(!Number.isSafeInteger(grams)||grams<=0){setError('Input weight must be a positive whole number of grams.');return;}
    await perform('/v1/ops/batches',{orderId,variantId,rawLotId,inputGrams:grams},'PRODUCTION_BATCH_STARTED','BATCH','Production batch started and raw inventory consumed.');
    setInputGrams('');
   })}>
    <Choice label="Confirmed order" value={orderId} onChange={v=>{setOrderId(v);setVariantId('');setRawLotId('');}} options={eligibleOrders.map(o=>({value:o.id,label:o.customer+' · '+o.kitchen+' · '+o.delivery_date+' · '+o.state+' · '+o.id.slice(0,8)}))} full/>
    <Choice label="Ordered cut / size" value={variantId} onChange={v=>{setVariantId(v);setRawLotId('');}} options={(selectedOrder?.items||[]).map(i=>({value:i.variantId,label:i.description+' · '+(Number(i.grams)/1000).toFixed(2)+' kg'}))}/>
    <Choice label="Matching raw lot" value={rawLotId} onChange={setRawLotId} options={matchingLots.map(l=>({value:l.id,label:l.vegetable+' · '+(l.supplier_lot||l.id.slice(0,8))+' · '+(Number(l.usable_grams)/1000).toFixed(2)+' kg'}))}/>
    <Field label="Input weight (grams)" type="number" value={inputGrams} onChange={setInputGrams}/>
    <button className="fp-ops-submit" disabled={busy||!orderId||!variantId||!rawLotId}>Start batch</button></form>)}
   {tab==='Cutting'&&roleCan(roles,'production:rework')&&eventAction('Return QC-failed batch for rework','A production supervisor can reopen a failed batch after recording the corrective action. The original QC result remains in the audit history.',<form className="fp-ops-form" onSubmit={submit(async()=>{
     if(reworkNote.trim().length<5){setError('Describe the corrective action before returning this batch to production.');return;}
     await perform('/v1/ops/batches/'+encodeURIComponent(reworkBatchId)+'/rework',{note:reworkNote.trim()},'PRODUCTION_BATCH_REWORK_REQUESTED','BATCH','Batch returned to production for controlled rework.');
     setReworkNote('');setReworkBatchId('');
    })}>
     <Choice label="QC-failed batch" value={reworkBatchId} onChange={setReworkBatchId} options={options.batches.filter(b=>b.state==='QC_FAILED').map(b=>({value:b.id,label:b.vegetable+' · '+b.preparation+' · '+b.size+' · '+b.id.slice(0,8)}))} full/>
     <Field label="Corrective action / rework note" value={reworkNote} onChange={setReworkNote} full/>
     <button className="fp-ops-submit" disabled={busy||!reworkBatchId||reworkNote.trim().length<5}>Return batch to production</button></form>)}
 {tab==='Cutting'&&roleCan(roles,'production:write')&&eventAction('Complete production batch','Record actual finished output and trim waste. Output plus waste must reconcile with input.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    const batch=processingBatches.find(b=>b.id===batchId),output=Number(outputGrams),waste=Number(wasteGrams);
    if(!batch||!Number.isSafeInteger(output)||!Number.isSafeInteger(waste)||output<0||waste<0||output+waste!==Number(batch.input_grams)){setError('Finished output plus waste must exactly match the selected batch input.');return;}
    await perform('/v1/ops/batches/'+encodeURIComponent(batchId)+'/complete',{outputGrams:output,wasteGrams:waste},'PRODUCTION_BATCH_COMPLETED','BATCH','Batch output recorded and sent to QC.');
    setOutputGrams('');setWasteGrams('0');
   })}>
    <Choice label="Processing batch" value={batchId} onChange={setBatchId} options={processingBatches.map(b=>({value:b.id,label:b.vegetable+' · '+b.preparation+' · '+b.size+' · '+b.id.slice(0,8)}))} full/>
    <Field label="Finished output (grams)" type="number" value={outputGrams} onChange={setOutputGrams}/>
    <Field label="Trim waste (grams)" type="number" value={wasteGrams} onChange={setWasteGrams}/>
    <button className="fp-ops-submit" disabled={busy||!batchId}>Record batch output</button></form>)}
   {tab==='Quality'&&(roleCan(roles,'qc:approve')||roles.includes('PRODUCTION_SUPERVISOR'))&&eventAction('Trace raw material to customer delivery','Follow a received supplier lot through production batches, QC, pack labels and proof of delivery. Results are restricted to this organisation.',<>
     <div className="fp-ops-form">
      <Choice label="Raw material lot" value={traceLotId} onChange={v=>{setTraceLotId(v);setTraceRows([]);}} options={options.rawLots.map(l=>({value:l.id,label:l.vegetable+' · '+(l.supplier_lot||l.id.slice(0,8))+' · '+(Number(l.usable_grams)/1000).toFixed(2)+' kg usable'}))} full/>
      <button type="button" className="fp-ops-submit" disabled={traceBusy||!traceLotId} onClick={()=>void lookupTraceability()}>{traceBusy?'Tracing…':'Trace lot history'}</button>
      {traceError&&<p className="fp-ops-message error" role="alert">{traceError}</p>}
     </div>
     {traceRows.map((r,i)=><div className="fp-ops-action" key={String(r.batch_id||r.raw_lot_id)+i}>
      <strong>{String(r.vegetable||'Raw lot')} · {String(r.supplier_lot||String(r.raw_lot_id||'').slice(0,8))}</strong>
      <p>Supplier: {String(r.supplier||'—')} · Batch: {String(r.batch_id||'Not yet processed')} · Batch state: {String(r.batch_state||'—')}</p>
      <p>Input {((Number(r.input_grams)||0)/1000).toFixed(2)} kg · Output {((Number(r.output_grams)||0)/1000).toFixed(2)} kg · Waste {((Number(r.waste_grams)||0)/1000).toFixed(2)} kg</p>
      <p>Customer: {String(r.customer||'Not allocated')} · Kitchen: {String(r.kitchen||'—')} · Order: {String(r.order_id||'—')}</p>
      <p>Pack: {String(r.label_code||'Not packed')} · Net {((Number(r.net_grams)||0)/1000).toFixed(2)} kg · Use by: {String(r.use_by||'—')}</p>
      <p>Delivery: {String(r.delivery_status||'Not dispatched')} · Received by: {String(r.received_by||'—')} · Delivered: {String(r.delivered_at||'—')}</p>
     </div>)}
    </>)}
 {tab==='Quality'&&roleCan(roles,'qc:approve')&&eventAction('Record QC inspection','Approve or reject only a batch that has completed production. A failed inspection moves the order to exception.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    await perform('/v1/ops/batches/'+encodeURIComponent(batchId)+'/qc',{passed:qcPassed==='true',findings,temperatureC:temperatureC===''?undefined:Number(temperatureC)},'QC_CHECK_RECORDED','QC_CHECK',qcPassed==='true'?'QC passed.':'QC failed and order flagged for exception.');
    setFindings('Visual inspection completed');setTemperatureC('');
   })}>
    <Choice label="Batch awaiting QC" value={batchId} onChange={setBatchId} options={qcBatches.map(b=>({value:b.id,label:b.vegetable+' · '+b.preparation+' · '+b.size+' · '+b.id.slice(0,8)}))} full/>
    <Choice label="Inspection result" value={qcPassed} onChange={setQcPassed} options={[{value:'true',label:'Pass'},{value:'false',label:'Reject / fail'}]}/>
    <Field label="Measured temperature °C" type="number" value={temperatureC} onChange={setTemperatureC} required={false} step="0.1"/>
    <Field label="Findings / inspection notes" value={findings} onChange={setFindings} full/>
    <button className="fp-ops-submit" disabled={busy||!batchId||findings.trim().length<3}>Save QC result</button></form>)}
   {tab==='Packing'&&roleCan(roles,'packing:write')&&eventAction('Create labelled pack','Only QC-approved batch output can be packed. Net packed weight cannot exceed approved output.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    const grams=Number(netGrams),expiry=new Date(useBy);
    if(!Number.isSafeInteger(grams)||grams<=0||!Number.isFinite(expiry.getTime())||expiry.getTime()<=Date.now()){setError('Enter a positive whole-gram net weight and a future use-by time.');return;}
    await perform('/v1/ops/batches/'+encodeURIComponent(batchId)+'/pack',{netGrams:grams,labelCode,useBy:expiry.toISOString()},'PACK_UNIT_CREATED','PACK_UNIT','Pack label recorded.');
    setNetGrams('');setLabelCode('FP-'+Date.now().toString(36).toUpperCase());
   })}>
    <Choice label="QC-approved batch" value={batchId} onChange={setBatchId} options={packableBatches.map(b=>({value:b.id,label:b.vegetable+' · '+b.preparation+' · '+b.size+' · '+b.id.slice(0,8)}))} full/>
    <Field label="Net packed weight (grams)" type="number" value={netGrams} onChange={setNetGrams}/>
    <Field label="Unique pack label code" value={labelCode} onChange={setLabelCode}/>
    <Field label="Use by" type="datetime-local" value={useBy} onChange={setUseBy}/>
    <button className="fp-ops-submit" disabled={busy||!batchId}>Create pack label</button></form>)}
   {tab==='Delivery'&&roleCan(roles,'delivery:assign')&&eventAction('Create delivery run','Assign an active driver to a delivery slot and date.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    await perform('/v1/ops/runs',{slotId,deliveryDate:date,driverId},'DELIVERY_RUN_CREATED','DELIVERY_RUN','Delivery run created.');
    setDriverId('');setSlotId('');
   })}>
    <Choice label="Delivery slot" value={slotId} onChange={setSlotId} options={options.slots.map(s=>({value:s.id,label:s.label+' · '+s.zone_code}))}/>
    <Choice label="Assigned driver" value={driverId} onChange={setDriverId} options={options.drivers.map(d=>({value:d.id,label:d.email}))}/>
    <button className="fp-ops-submit" disabled={busy||!slotId||!driverId}>Create delivery run</button></form>)}
   {tab==='Delivery'&&roleCan(roles,'delivery:assign')&&eventAction('Assign packed order to run','Only packed orders matching the run date and slot can be assigned.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    await perform('/v1/ops/runs/'+encodeURIComponent(runId)+'/stops',{orderId,stopNumber:Number(stopNumber)},'DELIVERY_STOP_ASSIGNED','DELIVERY_STOP','Order assigned to delivery run.');
    setOrderId('');setStopNumber(String(Number(stopNumber)+1));
   })}>
    <Choice label="Delivery run" value={runId} onChange={v=>{setRunId(v);setOrderId('');}} options={options.runs.filter(r=>['PLANNED','LOADING'].includes(r.status)).map(r=>({value:r.id,label:r.delivery_date+' · '+r.slot_label+' · '+r.driver_email+' · '+r.id.slice(0,8)}))} full/>
    <Choice label="Packed order" value={orderId} onChange={setOrderId} options={assignableOrders.filter(o=>!selectedRun||(o.slot_id===selectedRun.slot_id&&o.delivery_date===selectedRun.delivery_date)).map(o=>({value:o.id,label:o.customer+' · '+o.kitchen+' · '+o.delivery_date+' · '+o.id.slice(0,8)}))}/>
    <Field label="Stop number" type="number" value={stopNumber} onChange={setStopNumber}/>
    <button className="fp-ops-submit" disabled={busy||!runId||!orderId}>Assign delivery stop</button></form>)}
   {tab==='Delivery'&&roleCan(roles,'delivery:pod')&&eventAction('Mark arrival at customer','Only the assigned driver can mark a pending stop as arrived. This records the arrival time and an audit event before proof of delivery.',<form className="fp-ops-form" onSubmit={submit(async()=>{
     await perform('/v1/ops/stops/'+encodeURIComponent(arrivalStopId)+'/arrive',{notes:podNotes||undefined},'DELIVERY_STOP_ARRIVED','DELIVERY_STOP','Arrival recorded for the assigned delivery stop.');
     setArrivalStopId('');setPodNotes('');
    })}>
     <Choice label="Pending assigned stop" value={arrivalStopId} onChange={setArrivalStopId} options={options.stops.filter(s=>s.status==='PENDING').map(s=>({value:s.id,label:s.delivery_date+' · '+s.slot_label+' · '+s.customer+' / '+s.kitchen+' · stop '+s.stop_number}))} full/>
     <Field label="Arrival note" value={podNotes} onChange={setPodNotes} required={false} full/>
     <button className="fp-ops-submit" disabled={busy||!arrivalStopId}>Mark arrived</button></form>)}
 {tab==='Delivery'&&roleCan(roles,'delivery:pod')&&eventAction('Record partial delivery','Record the actual quantity handed over and the reason for the shortage. The order enters exception for an explicit support/resupply decision; it is not automatically retried.',<form className="fp-ops-form" onSubmit={submit(async()=>{
     const delivered=Number(partialDeliveredGrams);
     if(!Number.isSafeInteger(delivered)||delivered<=0){setError('Delivered quantity must be a positive whole number of grams.');return;}
     if(partialNotes.trim().length<5){setError('Describe the partial handover in at least 5 characters.');return;}
     await perform('/v1/ops/stops/'+encodeURIComponent(partialStopId)+'/exception',{outcome:'PARTIAL',reasonCode:failureReason,deliveredGrams:delivered,notes:partialNotes.trim()},'DELIVERY_ATTEMPT_PARTIAL','DELIVERY_STOP','Partial delivery recorded. Supplier support must review the outstanding quantity.');
     setPartialStopId('');setPartialDeliveredGrams('');setPartialNotes('');
    })}>
     <Choice label="Assigned open stop" value={partialStopId} onChange={setPartialStopId} options={openStops.map(s=>({value:s.id,label:s.delivery_date+' · '+s.slot_label+' · '+s.customer+' / '+s.kitchen+' · stop '+s.stop_number}))} full/>
     <Choice label="Delivery exception reason" value={failureReason} onChange={setFailureReason} options={[
      {value:'CUSTOMER_UNAVAILABLE',label:'Customer unavailable'},{value:'ADDRESS_NOT_FOUND',label:'Address not found'},
      {value:'ACCESS_BLOCKED',label:'Access blocked'},{value:'VEHICLE_ISSUE',label:'Vehicle issue'},
      {value:'ITEM_SHORTAGE',label:'Item shortage'},{value:'CUSTOMER_REFUSED',label:'Customer refused'},{value:'OTHER',label:'Other'}
     ]}/>
     <Field label="Delivered quantity (grams)" type="number" value={partialDeliveredGrams} onChange={setPartialDeliveredGrams}/>
     <Field label="Partial handover notes" value={partialNotes} onChange={setPartialNotes} full/>
     <button className="fp-ops-submit" disabled={busy||!partialStopId||!Number.isSafeInteger(Number(partialDeliveredGrams))||Number(partialDeliveredGrams)<=0||partialNotes.trim().length<5}>Record partial delivery</button></form>)}
 {tab==='Delivery'&&roleCan(roles,'delivery:pod')&&eventAction('Record failed delivery','Only the assigned driver can record a failed handover. The order is flagged for supplier follow-up and the attempt is retained.',<form className="fp-ops-form" onSubmit={submit(async()=>{
     if(failureNotes.trim().length<5){setError('Describe what happened in at least 5 characters.');return;}
     await perform('/v1/ops/stops/'+encodeURIComponent(failedStopId)+'/exception',{outcome:'FAILED',reasonCode:failureReason,notes:failureNotes.trim()},'DELIVERY_ATTEMPT_FAILED','DELIVERY_STOP','Failed delivery recorded. Dispatch can now arrange a retry.');
     setFailedStopId('');setFailureNotes('');
    })}>
     <Choice label="Assigned open stop" value={failedStopId} onChange={setFailedStopId} options={openStops.map(s=>({value:s.id,label:s.delivery_date+' · '+s.slot_label+' · '+s.customer+' / '+s.kitchen+' · stop '+s.stop_number}))} full/>
     <Choice label="Failure reason" value={failureReason} onChange={setFailureReason} options={[
      {value:'CUSTOMER_UNAVAILABLE',label:'Customer unavailable'},{value:'ADDRESS_NOT_FOUND',label:'Address not found'},
      {value:'ACCESS_BLOCKED',label:'Access blocked'},{value:'VEHICLE_ISSUE',label:'Vehicle issue'},
      {value:'ITEM_SHORTAGE',label:'Item shortage'},{value:'CUSTOMER_REFUSED',label:'Customer refused'},{value:'OTHER',label:'Other'}
     ]}/>
     <Field label="What happened?" value={failureNotes} onChange={setFailureNotes} full/>
     <button className="fp-ops-submit" disabled={busy||!failedStopId||failureNotes.trim().length<5}>Record failed delivery</button></form>)}
 {tab==='Delivery'&&roleCan(roles,'delivery:assign')&&eventAction('Schedule a failed-stop retry','Dispatch can retry only a fully failed stop. Partially delivered orders remain in exception for a support/resupply decision.',<form className="fp-ops-form" onSubmit={submit(async()=>{
     if(retryNotes.trim().length<5){setError('Add a redelivery note in at least 5 characters.');return;}
     await perform('/v1/ops/stops/'+encodeURIComponent(retryStopId)+'/retry',{notes:retryNotes.trim()},'DELIVERY_RETRY_SCHEDULED','DELIVERY_STOP','Redelivery retry scheduled. The assigned driver can record a new arrival and proof.');
     setRetryStopId('');setRetryNotes('');
    })}>
     <Choice label="Failed delivery stop" value={retryStopId} onChange={setRetryStopId} options={failedStops.map(s=>({value:s.id,label:s.delivery_date+' · '+s.slot_label+' · '+s.customer+' / '+s.kitchen+' · stop '+s.stop_number}))} full/>
     <Field label="Redelivery note" value={retryNotes} onChange={setRetryNotes} full/>
     <button className="fp-ops-submit" disabled={busy||!retryStopId||retryNotes.trim().length<5}>Schedule retry</button></form>)}
 {tab==='Delivery'&&roleCan(roles,'delivery:pod')&&eventAction('Confirm proof of delivery','Only the driver assigned to the selected open stop can complete handover.',<form className="fp-ops-form" onSubmit={submit(async()=>{
    await perform('/v1/ops/stops/'+encodeURIComponent(podStopId)+'/complete',{receivedBy,notes:podNotes||undefined},'DELIVERY_POD_CAPTURED','DELIVERY_STOP','Delivery handover recorded with an auditable proof record.');
    setReceivedBy('');setPodNotes('');setPodStopId('');
   })}>
    <Choice label="Assigned open stop" value={podStopId} onChange={setPodStopId} options={openStops.map(s=>({value:s.id,label:s.delivery_date+' · '+s.slot_label+' · '+s.customer+' / '+s.kitchen+' · stop '+s.stop_number}))} full/>
    <Field label="Received by" value={receivedBy} onChange={setReceivedBy}/>
    <Field label="Handover notes" value={podNotes} onChange={setPodNotes} required={false} full/>
    <button className="fp-ops-submit" disabled={busy||!podStopId}>Confirm delivery</button></form>)}
  </div>
  {!loading&&options.suppliers.length===0&&options.orders.length===0&&options.batches.length===0&&options.rawLots.length===0&&options.stops.length===0&&<p className="fp-ops-empty">No selectable records are available for this role yet. Create or receive the upstream record first, then refresh this workspace.</p>}
  {!['Procurement','Cutting','Quality','Packing','Delivery'].includes(tab)&&<p className="fp-ops-empty">No operational actions are available in this workspace.</p>}
  {tab==='Quality'&&!roleCan(roles,'qc:approve')&&<p className="fp-ops-empty">This role can review batch progress but cannot approve or reject QC. Only the authorised QC role can record the inspection decision.</p>}
  {tab==='Cutting'&&!roleCan(roles,'production:write')&&<p className="fp-ops-empty">This role has read-only production visibility. A production operator or supervisor must record batch actions.</p>}
 </section>;
}
