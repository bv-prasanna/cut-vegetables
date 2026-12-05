import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ActivityIndicator,Alert,Image,Pressable,ScrollView,StatusBar,StyleSheet,Text,TextInput,View} from 'react-native';
import {SafeAreaView,SafeAreaProvider} from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import WorkQueueCards from './WorkQueueCards';
import {validateOperationInput} from './operation-validation';
import {searchCuts,basketTotals} from './catalog-view';
import {checkoutError,fingerprintOrder} from './checkout-validation';
import {nextQuantity} from './secure-api';
import {orderDetailTotals,canCancelCustomerOrder} from './order-detail';
import {actionChoicesForField,isActionChoiceField,emptyActionOptions,type ActionOptions,type ActionMutation} from './action-choices';
import {todayInIndia} from './work-queue';
import {backend,firstAllowedScreen,screenPermissions,sizeDescription,validateApiBase,
 type Session,type Identity,type CatalogueVariant,type Kitchen,type DeliverySlot,type Order,type StaffBoardRow,type LoginResponse,isMfaChallenge} from './secure-api';

type MobileOrderDetail={id:string;kitchen_name:string;slot_label:string;delivery_date:string;state:string;subtotal_paise:number|string;delivery_fee_paise:number|string;discount_paise:number|string;total_paise:number|string;items:{variant_id:string;grams:number|string;price_paise_per_kg:number|string;line_total_paise:number|string;sku:string;vegetable:string;preparation:string;size_kind:string;size_number:number|string|null;size_unit:string|null;size_label:string|null}[];packUnits:{id:string;label_code:string;net_grams:number|string;packed_at:string;use_by:string;batch_state:string}[];delivery:{delivery_status:string;run_status:string;received_by:string|null;proof_received_at:string|null;proof_note:string|null;completed_at:string|null}|null};
type Fields=Record<string,string>;
type Recurrence={id:string;state:string;frequency:string;start_date:string;weekdays:number[];slot_id:string};
type SupportCase={id:string;case_number:number|string;order_id:string;category:string;description:string;requested_resolution:string|null;state:string;resolution_note:string|null;created_at:string};
type SupportOrder={id:string;delivery_date:string;state:string};
type DeliveryAttempt={id:string;attempt_number:number;outcome:'FAILED'|'PARTIAL';reason_code:string;notes:string;delivered_grams:string|number;occurred_at:string};
type AccountStatement={entries:{entry_date:string;entry_type:string;reference:string;description:string;debit_paise:number;credit_paise:number;balance_paise:number}[];closingBalancePaise:number};
type MobileWallet={balancePoints:number;programActive:boolean;paisePerPoint:number|null;minimumRedeemPoints:number|null;maximumDiscountBps:number|null;entries:{entry_type:string;points_delta:number;note:string|null;created_at:string}[]};
type PromotionPreview={code:string;name:string;discountType:'FIXED_PAISE'|'PERCENT_BPS';discountValue:number;maxDiscountPaise:number|null;minimumSubtotalPaise:number};
type Mutation=ActionMutation;
type Operation={
 title:string;path:string;method:'POST';eventType:string;subjectType:string;
 fields:{key:string;title:string;type?:'number'|'text'}[];
};
const operations:Record<Mutation,Operation>={
 SUPPLIER:{title:'Create supplier',path:'/v1/ops/suppliers',method:'POST',eventType:'SUPPLIER_CREATED',subjectType:'SUPPLIER',fields:[{key:'name',title:'Supplier business name'}]},
 PURCHASE:{title:'Create purchase order',path:'/v1/ops/purchases',method:'POST',eventType:'PURCHASE_ORDER_CREATED',subjectType:'PURCHASE',fields:[{key:'supplierId',title:'Select supplier'}]},
 RECEIVE:{title:'Receive raw lot',path:'/v1/ops/purchases/{id}/receive',method:'POST',eventType:'RAW_LOT_RECEIVED',subjectType:'RAW_LOT',fields:[{key:'id',title:'Select purchase order'},{key:'vegetableId',title:'Select vegetable'},{key:'receivedGrams',title:'Received grams',type:'number'},{key:'usableGrams',title:'Usable grams',type:'number'},{key:'rejectedGrams',title:'Rejected grams',type:'number'},{key:'supplierLot',title:'Supplier lot reference'}]},
 BATCH:{title:'Start production batch',path:'/v1/ops/batches',method:'POST',eventType:'PRODUCTION_BATCH_STARTED',subjectType:'BATCH',fields:[{key:'orderId',title:'Select confirmed order'},{key:'variantId',title:'Select ordered cut and size'},{key:'rawLotId',title:'Select matching raw lot'},{key:'inputGrams',title:'Input grams',type:'number'}]},
 COMPLETE:{title:'Record batch output',path:'/v1/ops/batches/{id}/complete',method:'POST',eventType:'PRODUCTION_BATCH_COMPLETED',subjectType:'BATCH',fields:[{key:'id',title:'Select processing batch'},{key:'outputGrams',title:'Finished grams',type:'number'},{key:'wasteGrams',title:'Waste grams',type:'number'}]},
 QC:{title:'QC inspection',path:'/v1/ops/batches/{id}/qc',method:'POST',eventType:'QC_CHECK_RECORDED',subjectType:'QC_CHECK',fields:[{key:'id',title:'Batch UUID'},{key:'passed',title:'Passed? Enter true / false'},{key:'findings',title:'Inspection findings'},{key:'temperatureC',title:'Measured temperature °C',type:'number'}]},
 REWORK:{title:'Return failed batch for rework',path:'/v1/ops/batches/{id}/rework',method:'POST',eventType:'PRODUCTION_BATCH_REWORK_REQUESTED',subjectType:'BATCH',fields:[{key:'id',title:'Select QC-failed batch'},{key:'note',title:'Corrective action / rework note'}]},
 PACK:{title:'Record labelled pack',path:'/v1/ops/batches/{id}/pack',method:'POST',eventType:'PACK_UNIT_CREATED',subjectType:'PACK_UNIT',fields:[{key:'id',title:'Select QC-approved batch'},{key:'netGrams',title:'Net pack grams',type:'number'},{key:'labelCode',title:'Unique printed label code'},{key:'useBy',title:'Use by (ISO with timezone)'}]},
 RUN:{title:'Create driver run',path:'/v1/ops/runs',method:'POST',eventType:'DELIVERY_RUN_CREATED',subjectType:'DELIVERY_RUN',fields:[{key:'slotId',title:'Select delivery slot'},{key:'deliveryDate',title:'Delivery date YYYY-MM-DD'},{key:'driverId',title:'Select driver'}]},
 STOP:{title:'Assign order to driver run',path:'/v1/ops/runs/{id}/stops',method:'POST',eventType:'DELIVERY_STOP_ASSIGNED',subjectType:'DELIVERY_STOP',fields:[{key:'id',title:'Select delivery run'},{key:'orderId',title:'Select packed order'},{key:'stopNumber',title:'Stop number',type:'number'}]},
 ARRIVE:{title:'Mark arrival at customer',path:'/v1/ops/stops/{id}/arrive',method:'POST',eventType:'DELIVERY_STOP_ARRIVED',subjectType:'DELIVERY_STOP',fields:[{key:'id',title:'Select pending assigned stop'},{key:'notes',title:'Arrival note'}]},
 POD:{title:'Confirm delivery handover',path:'/v1/ops/stops/{id}/complete',method:'POST',eventType:'DELIVERY_POD_CAPTURED',subjectType:'DELIVERY_STOP',fields:[{key:'id',title:'Select assigned delivery stop'},{key:'receivedBy',title:'Receiver full name'},{key:'notes',title:'Handover notes'}]},
 FAIL:{title:'Record failed delivery',path:'/v1/ops/stops/{id}/exception',method:'POST',eventType:'DELIVERY_ATTEMPT_FAILED',subjectType:'DELIVERY_STOP',fields:[{key:'id',title:'Select pending assigned stop'},{key:'reasonCode',title:'Failure reason'},{key:'notes',title:'What happened?'}]},
 RETRY:{title:'Schedule delivery retry',path:'/v1/ops/stops/{id}/retry',method:'POST',eventType:'DELIVERY_RETRY_SCHEDULED',subjectType:'DELIVERY_STOP',fields:[{key:'id',title:'Select failed delivery stop'},{key:'notes',title:'Redelivery note'}]},
 PARTIAL:{title:'Record partial delivery',path:'/v1/ops/stops/{id}/exception',method:'POST',eventType:'DELIVERY_ATTEMPT_PARTIAL',subjectType:'DELIVERY_STOP',fields:[{key:'id',title:'Select pending assigned stop'},{key:'reasonCode',title:'Delivery exception reason'},{key:'deliveredGrams',title:'Delivered grams',type:'number'},{key:'notes',title:'What was handed over?'}]}
};
const palette={green:'#175a3a',light:'#edf5ed',muted:'#748676'};
const kg=(n:unknown)=>((Number(n)||0)/1000).toLocaleString('en-IN',{maximumFractionDigits:2})+' kg';

async function captureEvent(op:Operation,subjectId:string){
 let location:{source:string;unavailableReason?:string;consentStatus:string;latitude?:number;longitude?:number;accuracyMeters?:number;capturedAt?:string}=
  {source:'UNAVAILABLE',unavailableReason:'Device location not requested',consentStatus:'NOT_REQUESTED'};
 try{
  const granted=await Location.requestForegroundPermissionsAsync();
  if(granted.status==='granted'){
   const pos=await Promise.race([Location.getCurrentPositionAsync({accuracy:Location.Accuracy.Balanced}),
    new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('GPS timeout')),6000))]);
   location={source:'DEVICE_GPS',latitude:pos.coords.latitude,longitude:pos.coords.longitude,
    accuracyMeters:Math.max(0,pos.coords.accuracy??0),capturedAt:new Date(pos.timestamp).toISOString(),consentStatus:'GRANTED'};
  }else location={source:'UNAVAILABLE',unavailableReason:'Location permission denied',consentStatus:'DENIED'};
 }catch{location={source:'UNAVAILABLE',unavailableReason:'Device location unavailable',consentStatus:'NOT_REQUESTED'};}
 return {eventType:op.eventType,subjectType:op.subjectType,
  subjectId,location,details:{client:'freshprep-mobile',recordedAt:new Date().toISOString()}};
}

function ProductVisual({product}:{product:CatalogueVariant}){
 const [failed,setFailed]=useState(false);
 return <View style={styles.productPhoto}>
  {product.image_url&&!failed?
   <Image source={{uri:product.image_url}} style={styles.productImage} resizeMode="cover"
    accessibilityLabel={product.vegetable+' '+product.preparation.toLowerCase()+' '+sizeDescription(product)}
    onError={()=>setFailed(true)}/>:
   <View style={styles.productFallback} accessibilityLabel="Product photograph unavailable"><Text style={styles.productFallbackLetter}>{product.vegetable.slice(0,1)}</Text></View>}
  {product.image_url.includes('/prepared-cut/')&&<View style={styles.productDemoBadge}><Text style={styles.productDemoText}>AI demo photo</Text></View>}
  <View style={styles.productBadge}><Text style={styles.productBadgeText}>{product.preparation.toLowerCase()}</Text></View>
 </View>;
}
function Input({title,value,onChange,secret=false,numeric=false}:{title:string;value:string;onChange:(v:string)=>void;secret?:boolean;numeric?:boolean}){
 return <View style={styles.field}><Text style={styles.label}>{title}</Text><TextInput
  value={value} onChangeText={onChange} secureTextEntry={secret}
  keyboardType={numeric?'numeric':'default'} autoCapitalize="none" autoCorrect={false}
  style={styles.input} placeholder={title} placeholderTextColor="#87968a"/></View>;
}
function Btn({text,onPress,disabled=false,secondary=false}:{text:string;onPress:()=>void;disabled?:boolean;secondary?:boolean}){
 return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
  style={[styles.button,secondary&&styles.buttonSecondary,disabled&&styles.disabled]}>
  <Text style={[styles.buttonLabel,secondary&&styles.buttonSecondaryLabel]}>{text}</Text></Pressable>;
}
function AuthenticatedMobile(){
 const baseConfig=process.env.EXPO_PUBLIC_API_URL;
 let base='',baseError='';
 try{base=validateApiBase(baseConfig);}catch(e){baseError=e instanceof Error?e.message:'API not configured';}
 const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[organizationId,setOrganizationId]=useState('');
 const [session,setSession]=useState<Session|null>(null),[identity,setIdentity]=useState<Identity|null>(null);
 const [mfaChallengeToken,setMfaChallengeToken]=useState(''),[mfaCode,setMfaCode]=useState('');
 const [screen,setScreen]=useState('Home'),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [data,setData]=useState<unknown[]>([]),[date,setDate]=useState(todayInIndia());
 const [selectedOrderDetail,setSelectedOrderDetail]=useState<MobileOrderDetail|null>(null),[orderDetailLoading,setOrderDetailLoading]=useState(false),[orderDetailError,setOrderDetailError]=useState('');
 const [actionOptions,setActionOptions]=useState<ActionOptions>(emptyActionOptions);
 const [catalogue,setCatalogue]=useState<CatalogueVariant[]>([]),[kitchens,setKitchens]=useState<Kitchen[]>([]),[slots,setSlots]=useState<DeliverySlot[]>([]);
 const [cart,setCart]=useState<Record<string,number>>({}),[kitchenId,setKitchenId]=useState(''),[slotId,setSlotId]=useState('');
  const orderIntent=useRef<{fingerprint:string;key:string}|null>(null);
  const [catalogSearch,setCatalogSearch]=useState(''),[catalogLimit,setCatalogLimit]=useState(24);
 const [recurrences,setRecurrences]=useState<Recurrence[]>([]),[frequency,setFrequency]=useState<'DAILY'|'WEEKLY'>('WEEKLY');
 const [weekdays,setWeekdays]=useState<number[]>([1,2,3,4,5,6]);
 const [operation,setOperation]=useState<Mutation>('BATCH'),[fields,setFields]=useState<Fields>({});
 const [supportCases,setSupportCases]=useState<SupportCase[]>([]),[supportOrders,setSupportOrders]=useState<SupportOrder[]>([]);
  const [deliveryAttemptHistory,setDeliveryAttemptHistory]=useState<Record<string,DeliveryAttempt[]>>({});
  const [accountStatement,setAccountStatement]=useState<AccountStatement|null>(null);
 const [supportOrderId,setSupportOrderId]=useState(''),[supportCategory,setSupportCategory]=useState('SHORTAGE');
 const [supportDescription,setSupportDescription]=useState(''),[supportResolution,setSupportResolution]=useState('');
 const [mobileWallet,setMobileWallet]=useState<MobileWallet|null>(null),[loyaltyPointsToRedeem,setLoyaltyPointsToRedeem]=useState('');
 const [promotionCode,setPromotionCode]=useState(''),[promotionPreview,setPromotionPreview]=useState<PromotionPreview|null>(null),[promotionMessage,setPromotionMessage]=useState('');
 const screens=screenPermissions(identity?.roles||[]);
  useEffect(()=>{
   if(!kitchenId||!slots.length)return;
   const zone=kitchens.find(k=>k.id===kitchenId)?.zone_code;
   const available=slots.filter(s=>s.zone_code===zone);
   if(!available.some(s=>s.id===slotId))setSlotId(available[0]?.id||'');
  },[kitchenId,kitchens,slots,slotId]);
 const call=useCallback(async<T,>(path:string,method='GET',payload?:unknown):Promise<T>=>{
  if(!session)throw Error('Not signed in');
  try{return await backend<T>(base,path,session.accessToken,method,payload);}
  catch(e){
   if((e as {status?:number}).status===401){setSession(null);setIdentity(null);setError('Session expired. Please sign in again.');}
   throw e;
  }
 },[base,session]);
 async function loadOrderDetail(orderId:string){
  if(selectedOrderDetail?.id===orderId){setSelectedOrderDetail(null);setOrderDetailError('');return;}
  setOrderDetailLoading(true);setOrderDetailError('');
  try{const detail=await call<MobileOrderDetail>('/v1/orders/'+encodeURIComponent(orderId));orderDetailTotals(detail);setSelectedOrderDetail(detail);}
  catch(e){setOrderDetailError(e instanceof Error?e.message:'Unable to load order details.');}
  finally{setOrderDetailLoading(false);}
 }
 async function cancelCustomerOrder(order:Order){
  if(!canCancelCustomerOrder(order.state,identity?.roles||[]))return;
  Alert.alert('Cancel this order?','This releases the reserved delivery slot. Cancellation is available only before the delivery cutoff.',[
   {text:'Keep order',style:'cancel'},
   {text:'Cancel order',style:'destructive',onPress:()=>{void (async()=>{
    setLoading(true);setError('');
    try{
     const event=await captureEvent({title:'Cancel order',path:'',method:'POST',fields:[],eventType:'ORDER_CANCELLED',subjectType:'ORDER'},order.id);
     await call('/v1/orders/'+encodeURIComponent(order.id)+'/cancel','POST',{event});
     setSelectedOrderDetail(null);setOrderDetailError('');
     await refresh();
     Alert.alert('Order cancelled','The order was cancelled and its delivery slot released.');
    }catch(e){const message=e instanceof Error?e.message:'Unable to cancel order';setError(message);Alert.alert('Cancellation not completed',message);}
    finally{setLoading(false);}
   })();}}]
  );
 }
 async function completeSignIn(login:Session){
  const who=await backend<Identity>(base,'/v1/me',login.accessToken);
  setSession(login);setIdentity(who);setScreen(firstAllowedScreen(who.roles));
  setPassword('');setMfaCode('');setMfaChallengeToken('');
 }
 async function login(){
  if(!base)return;
  setLoading(true);setError('');
  try{
   const response=await backend<LoginResponse>(base,'/auth/login',undefined,'POST',{email:email.trim(),password,organizationId:organizationId.trim()});
   if(isMfaChallenge(response)){
    setMfaChallengeToken(response.challengeToken);setMfaCode('');setPassword('');
    return;
   }
   await completeSignIn(response);
  }catch(e){setError(e instanceof Error?e.message:'Unable to authenticate');}
  finally{setLoading(false);}
 }
 async function verifyMfa(){
  if(!base||!mfaChallengeToken)return;
  setLoading(true);setError('');
  try{
   const login=await backend<Session>(base,'/auth/mfa/verify',undefined,'POST',{challengeToken:mfaChallengeToken,code:mfaCode.trim()});
   await completeSignIn(login);
  }catch(e){setError(e instanceof Error?e.message:'Unable to verify MFA code');}
  finally{setLoading(false);}
 }
 function cancelMfa(){
  setMfaChallengeToken('');setMfaCode('');setPassword('');setError('');
 }
 async function logout(){
  const token=session?.accessToken;orderIntent.current=null;setSession(null);setIdentity(null);setData([]);setSelectedOrderDetail(null);setOrderDetailError('');setActionOptions(emptyActionOptions);setCart({});setPassword('');
  if(token)await backend(base,'/v1/logout',token,'POST').catch(()=>{});
 }
 const refresh=useCallback(async()=>{
  if(!session||!identity)return;
  setLoading(true);setError('');
  try{
   let path='';
   if(screen==='Catalogue'||screen==='Place Order'||screen==='Recurring')path='/v1/catalog';
   if(screen==='Orders')path='/v1/orders';
   if(screen==='Finance'||screen==='Invoices')path='/v1/finance/invoices';
   if(screen==='Cutting')path='/v1/ops/production-plan?date='+encodeURIComponent(date);
   if(screen==='Quality')path='/v1/ops/batches';
   if(screen==='Packing')path='/v1/ops/packing-board?date='+encodeURIComponent(date);
   if(screen==='Procurement')path='/v1/ops/raw-lots';
   if(screen==='Delivery')path='/v1/ops/delivery-board?date='+encodeURIComponent(date);
   if(screen==='Administration')path='/v1/admin/overview';
   if(screen==='Support'){
    const [cases,orders]=await Promise.all([call<SupportCase[]>('/v1/support/cases'),call<SupportOrder[]>('/v1/orders')]);
    setSupportCases(cases);setSupportOrders(orders);
    setSupportOrderId(old=>orders.some(order=>order.id===old)?old:(orders[0]?.id||''));
   }
   if(screen==='Wallet'){
    const kitchens=await call<Kitchen[]>('/v1/kitchens');
    if(kitchens[0]){const account=await call<Record<string,unknown>>('/v1/loyalty/me?kitchenId='+encodeURIComponent(kitchens[0].id));setData([account]);}
    else setData([]);
   }
   if(screen==='Notifications'){const inbox=await call<{items:Record<string,unknown>[]}>('/v1/notifications');setData(inbox.items);}
   if(screen==='Invoices')setAccountStatement(await call<AccountStatement>('/v1/finance/statements/me'));
   else setAccountStatement(null);
   if(screen==='Refunds')setData(await call<Record<string,unknown>[]>('/v1/finance/refunds/me'));
   if(path){
    const result=await call<unknown>(path);
    if(screen==='Catalogue'||screen==='Place Order'||screen==='Recurring')setCatalogue(result as CatalogueVariant[]);
    else setData(Array.isArray(result)?result:[result]);
   }
   if(['Procurement','Cutting','Quality','Packing','Delivery'].includes(screen)){
    const choices=await call<ActionOptions>('/v1/ops/action-options');
    setActionOptions({...emptyActionOptions,...choices});
   }else setActionOptions(emptyActionOptions);
   if(screen==='Place Order'||screen==='Recurring'){
    const [k,s]=await Promise.all([call<Kitchen[]>('/v1/kitchens'),call<DeliverySlot[]>('/v1/delivery-slots')]);
    setKitchens(k);setSlots(s);
    if(k.length)setKitchenId(old=>old||k[0].id);
    if(s.length)setSlotId(old=>old||s[0].id);
    if(screen==='Recurring')setRecurrences(await call<Recurrence[]>('/v1/recurrences'));
   }
  }catch(e){setError(e instanceof Error?e.message:'Unable to load this screen');}
  finally{setLoading(false);}
 },[call,screen,date,identity,session]);
 useEffect(()=>{
  if(screen!=='Place Order'||!kitchenId){setMobileWallet(null);return;}
  let active=true;
  void call<MobileWallet>('/v1/loyalty/me?kitchenId='+encodeURIComponent(kitchenId)).then(value=>{if(active)setMobileWallet(value);}).catch(()=>{if(active)setMobileWallet(null);});
  return()=>{active=false;};
 },[screen,kitchenId,call]);
 useEffect(()=>{void refresh();},[refresh]);
 useEffect(()=>{
   if(screen!=='Orders'||!data.length){setDeliveryAttemptHistory({});return;}
   let active=true;
   const orderIds=data.map(row=>row&&typeof row==='object'&&'id' in row?String((row as {id:unknown}).id):'').filter(Boolean);
   void Promise.all(orderIds.map(async orderId=>{
    try{return [orderId,await call<DeliveryAttempt[]>('/v1/delivery/orders/'+encodeURIComponent(orderId)+'/attempts')] as const;}
    catch{return [orderId,[]] as const;}
   })).then(entries=>{if(active)setDeliveryAttemptHistory(Object.fromEntries(entries));});
   return()=>{active=false;};
  },[screen,data,call]);
 
 const selected=Object.entries(cart).filter(([,g])=>g>0).map(([variantId,grams])=>({variantId,grams}));
 const filteredCuts=useMemo(()=>searchCuts(catalogue,catalogSearch),[catalogue,catalogSearch]);
 const cartInfo=useMemo(()=>basketTotals(cart,catalogue),[cart,catalogue]);
 const requestedLoyaltyPoints=Math.max(0,Number(loyaltyPointsToRedeem)||0);
 const loyaltyDiscountPaise=screen==='Place Order'&&mobileWallet?.programActive&&requestedLoyaltyPoints>=(mobileWallet.minimumRedeemPoints||1)&&requestedLoyaltyPoints<=mobileWallet.balancePoints?Math.min(requestedLoyaltyPoints*(mobileWallet.paisePerPoint||0),Math.floor(cartInfo.estimatedPaise*(mobileWallet.maximumDiscountBps||0)/10000),cartInfo.estimatedPaise):0;
 const promotionDiscountPaise=promotionPreview&&cartInfo.estimatedPaise>=promotionPreview.minimumSubtotalPaise?Math.min(promotionPreview.maxDiscountPaise??Number.MAX_SAFE_INTEGER,promotionPreview.discountType==='FIXED_PAISE'?promotionPreview.discountValue:Math.floor(cartInfo.estimatedPaise*promotionPreview.discountValue/10000),cartInfo.estimatedPaise):0;
 function increment(v:CatalogueVariant,sign:1|-1){
  setCart(old=>({...old,[v.id]:nextQuantity(old[v.id]||0,v.minimum_grams,v.increment_grams,sign)}));
 }
 async function applyMobilePromotion(){
  if(!kitchenId||!promotionCode.trim()){setError('Select a kitchen and enter an offer code.');return;}
  setLoading(true);setError('');setPromotionMessage('');
  try{
   const preview=await call<PromotionPreview>('/v1/promotions/validate?code='+encodeURIComponent(promotionCode.trim())+'&kitchenId='+encodeURIComponent(kitchenId));
   setPromotionPreview(preview);
   setPromotionMessage(cartInfo.estimatedPaise<preview.minimumSubtotalPaise?'Offer validated. Add more items to meet the minimum order value.':'Offer validated. Final discount is rechecked when the order is confirmed.');
  }catch(e){setPromotionPreview(null);setPromotionMessage(e instanceof Error?e.message:'Unable to validate offer code.');}
  finally{setLoading(false);}
 }
 async function placeOrder(){
  const invalid=checkoutError(kitchenId,slotId,date,selected,kitchens,slots,catalogue);
  if(invalid){setError(invalid);Alert.alert('Review your order',invalid);return;}
  setLoading(true);setError('');
  try{
   const fingerprint=JSON.stringify({order:fingerprintOrder(kitchenId,slotId,date,selected),promotionCode:promotionPreview&&cartInfo.estimatedPaise>=promotionPreview.minimumSubtotalPaise?promotionPreview.code:null,loyaltyPoints:requestedLoyaltyPoints});
   if(!orderIntent.current||orderIntent.current.fingerprint!==fingerprint){
    orderIntent.current={fingerprint,key:'mobile-'+Date.now()+'-'+Math.random().toString(36).slice(2)};
   }
   const key=orderIntent.current.key;
   const ev=await captureEvent({title:'Order',path:'',method:'POST',fields:[],eventType:'ORDER_CREATED',subjectType:'ORDER'},key);
   const result=await call<{id:string;replayed?:boolean}>('/v1/orders','POST',{
    kitchenId,slotId,deliveryDate:date,idempotencyKey:key,items:selected,promotionCode:promotionPreview&&cartInfo.estimatedPaise>=promotionPreview.minimumSubtotalPaise?promotionPreview.code:undefined,loyaltyPoints:requestedLoyaltyPoints||undefined,event:ev
   });
   orderIntent.current=null;
   setCart({});setPromotionPreview(null);setPromotionCode('');setPromotionMessage('');setLoyaltyPointsToRedeem('');Alert.alert('Order confirmed',result.replayed?'Existing order confirmed again: '+result.id:'Order reference: '+result.id);
   setScreen('Orders');
  }catch(e){setError(e instanceof Error?e.message:'Unable to submit order. Retry without changing your basket.');}
  finally{setLoading(false);}
 }
 async function placeRecurrence(){
  if(!identity?.roles.some(r=>['SUPERADMIN','CUSTOMER_BUYER','CUSTOMER_ADMIN'].includes(r))){
   Alert.alert('Read-only account','This account cannot manage delivery schedules.');return;
  }
  const invalid=checkoutError(kitchenId,slotId,date,selected,kitchens,slots,catalogue);
  if(invalid){setError(invalid);Alert.alert('Review your schedule',invalid);return;}
  if(frequency==='WEEKLY'&&!weekdays.length){Alert.alert('Choose weekdays','Select one or more delivery days.');return;}
  setLoading(true);setError('');
  try{
   const ev=await captureEvent({title:'Schedule',path:'',method:'POST',fields:[],
    eventType:'RECURRING_SCHEDULE_CREATED',subjectType:'SCHEDULE'},'pending');
   const r=await call<{id:string}>('/v1/recurrences','POST',{
    kitchenId,slotId,startDate:date,frequency,weekdays:frequency==='WEEKLY'?weekdays:[],items:selected,event:ev
   });
   Alert.alert('Schedule saved','ID: '+r.id+'. Administrator generation is required before each cutoff.');
   await refresh();
  }catch(e){setError(e instanceof Error?e.message:'Unable to save recurring schedule');}
  finally{setLoading(false);}
 }
 async function changeRecurrence(s:Recurrence,state:'ACTIVE'|'PAUSED'|'CANCELLED'){
  setLoading(true);setError('');
  try{
   await call('/v1/recurrences/'+s.id,'PATCH',{state});
   await refresh();
   Alert.alert('Schedule updated','Status: '+state);
  }catch(e){setError(e instanceof Error?e.message:'Schedule update rejected');}
  finally{setLoading(false);}
 }
 async function skipRecurrence(s:Recurrence){
  setLoading(true);setError('');
  try{
   await call('/v1/recurrences/'+s.id+'/skips','POST',{deliveryDate:date,reason:'Customer requested skipped delivery'});
   Alert.alert('Delivery skipped','Skipped '+date+'. An existing confirmed order is not cancelled by skipping.');
   await refresh();
  }catch(e){setError(e instanceof Error?e.message:'Unable to skip this delivery');}
  finally{setLoading(false);}
 }
 async function createSupportCase(){
  if(!identity?.roles.some(r=>['SUPERADMIN','CUSTOMER_ADMIN','CUSTOMER_BUYER'].includes(r))){
   Alert.alert('Read-only access','Your account can view support cases but cannot create them.');return;
  }
  if(!supportOrderId||supportDescription.trim().length<10){
   setError('Choose an order and describe the issue in at least 10 characters.');return;
  }
  setLoading(true);setError('');
  try{
   const op:Operation={title:'Support request',path:'/v1/support/cases',method:'POST',
    eventType:'SUPPORT_CASE_CREATED',subjectType:'SUPPORT_CASE',fields:[]};
   const event=await captureEvent(op,'pending');
   await call('/v1/support/cases','POST',{orderId:supportOrderId,category:supportCategory,
    description:supportDescription.trim(),requestedResolution:supportResolution.trim()||undefined,event});
   setSupportDescription('');setSupportResolution('');
   await refresh();
   Alert.alert('Support request submitted','Your case has been recorded. You can track its status in this screen.');
  }catch(e){setError(e instanceof Error?e.message:'Unable to submit support request. Please retry.');}
  finally{setLoading(false);}
 }
 async function submitAction(){
  // Validate the current screen action, not a stale previous tab selection.
  const op=operations[action];
  const invalid=validateOperationInput(action,fields);
  if(invalid){setError(invalid);Alert.alert('Review operation details',invalid);return;}
  setLoading(true);setError('');
  try{
   const {id,...body}=fields;
   const payload:Record<string,unknown>={};
   for(const input of op.fields){
    if(input.key==='id'||input.key==='outcome'||!fields[input.key]?.trim())continue;
    payload[input.key]=input.type==='number'?Number(fields[input.key]):input.key==='passed'?fields[input.key].toLowerCase()==='true':fields[input.key].trim();
   }
   if(action==='FAIL')payload.outcome='FAILED';
   if(action==='PARTIAL')payload.outcome='PARTIAL';
   const ev=await captureEvent(op,id||'pending');
   const path=op.path.replace('{id}',encodeURIComponent(id||''));
   await call(path,'POST',{...payload,event:ev});
   setFields({});Alert.alert('Saved to PostgreSQL',op.title+' was recorded.');
   await refresh();
  }catch(e){setError(e instanceof Error?e.message:'Operation rejected');}finally{setLoading(false);}
 }
 function actionsForScreen():Mutation[]{
  if(screen==='Procurement')return ['SUPPLIER','PURCHASE','RECEIVE'];
  if(screen==='Cutting')return identity?.roles.includes('PRODUCTION_SUPERVISOR')||identity?.roles.includes('SUPERADMIN')?['BATCH','COMPLETE','REWORK']:['BATCH','COMPLETE'];
  if(screen==='Quality')return ['QC'];
  if(screen==='Packing')return ['PACK'];
  if(screen==='Delivery')return identity?.roles.includes('SUPERADMIN')?['RUN','STOP','ARRIVE','FAIL','PARTIAL','RETRY','POD']:identity?.roles.includes('DRIVER')?['ARRIVE','FAIL','PARTIAL','POD']:identity?.roles.includes('DISPATCH')?['RUN','STOP','RETRY']:[];
  return [];
 }
 const ops=actionsForScreen();
 const action:Mutation=ops.includes(operation)?operation:(ops[0]??'BATCH');
 if(!base)return <SafeAreaView style={styles.safe}><View style={styles.content}><Text style={styles.heading}>FreshPrep requires secure API configuration</Text><Text style={styles.error}>{baseError}</Text><Text style={styles.muted}>Set EXPO_PUBLIC_API_URL to an HTTPS backend and rebuild the mobile app. Demo access is disabled.</Text></View></SafeAreaView>;
 if(!session||!identity)return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}>
  <Text style={styles.brand}>❧ FreshPrep Veggies</Text>
  {mfaChallengeToken?<>
   <Text style={styles.heading}>Verify your identity</Text>
   <Text style={styles.muted}>Enter the six-digit authenticator code or a one-time recovery code. This challenge expires shortly.</Text>
   <Input title="Authenticator or recovery code" value={mfaCode} onChange={setMfaCode}/>
   {Boolean(error)&&<Text style={styles.error}>{error}</Text>}
   <Btn text={loading?'Verifying…':'Verify and continue'} disabled={loading||mfaCode.trim().length<6} onPress={()=>void verifyMfa()}/>
   <Btn text="Back to sign in" secondary disabled={loading} onPress={cancelMfa}/>
  </>:<>
   <Text style={styles.heading}>Secure sign in</Text>
   <Text style={styles.muted}>One application for customers, procurement, cutters, QC, packing and delivery. Permissions come from the server.</Text>
   <Input title="Account email" value={email} onChange={setEmail}/>
   <Input title="Password" value={password} onChange={setPassword} secret/>
   <Input title="Organisation UUID" value={organizationId} onChange={setOrganizationId}/>
   {Boolean(error)&&<Text style={styles.error}>{error}</Text>}
   <Btn text={loading?'Signing in…':'Sign in with JWT'} disabled={loading} onPress={()=>void login()}/>
  </>}
  <Text style={styles.muted}>For security, the access token remains in memory. The app will require a fresh sign-in when reopened.</Text>
 </ScrollView></SafeAreaView>;
 return <SafeAreaView style={styles.safe}><StatusBar barStyle="dark-content"/>
 <View style={styles.header}><Text style={styles.brand}>❧ FreshPrep</Text><Btn text="Sign out" secondary onPress={()=>void logout()}/></View>
 <Text style={styles.role}>Verified roles: {identity.roles.join(' · ')}</Text>
 <ScrollView horizontal contentContainerStyle={styles.nav} showsHorizontalScrollIndicator={false}>
  {screens.map(s=><Pressable key={s} style={[styles.tab,screen===s&&styles.tabActive]} onPress={()=>{setScreen(s);setData([]);setError('')}}><Text style={[styles.tabText,screen===s&&styles.tabTextActive]}>{s}</Text></Pressable>)}
 </ScrollView>
 <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
  <View style={styles.row}><Text style={styles.heading}>{screen}</Text><Btn text="↻ Refresh" secondary onPress={()=>void refresh()}/></View>
  {loading&&<ActivityIndicator color={palette.green}/>}
  {Boolean(error)&&<Text style={styles.error}>{error}</Text>}
  {screen==='Home'&&<View style={styles.card}><Text style={styles.heading}>Your FreshPrep workspaces</Text>
   <Text style={styles.muted}>Your menus reflect active database memberships. No local role switching is permitted.</Text>
   {screens.filter(s=>s!=='Home').map(s=><Btn key={s} text={s+' →'} secondary onPress={()=>setScreen(s)}/>)}</View>}
  {(screen==='Catalogue'||screen==='Place Order'||screen==='Recurring')&&<>
   <View style={styles.catalogBanner}>
    <Text style={styles.catalogKicker}>FRESHPREP · KITCHEN READY</Text>
    <Text style={styles.catalogHeading}>The right cut for every recipe.</Text>
    <Text style={styles.catalogText}>Choose the vegetable, cut and exact size. Prices are estimates until your order is confirmed.</Text>
   </View>
   <Input title="Search vegetable, preparation or size" value={catalogSearch} onChange={value=>{setCatalogSearch(value);setCatalogLimit(24);}}/>
   <Text style={styles.catalogCount}>{filteredCuts.length} prepared variants available</Text>
   {filteredCuts.slice(0,catalogLimit).map(v=><View key={v.id} style={styles.productCard}>
    <ProductVisual product={v}/>
    <View style={styles.productInfo}>
     <Text style={styles.productTitle}>{v.vegetable} · {sizeDescription(v)}</Text>
     <Text style={styles.productSubtitle}>{v.preparation.toLowerCase()} · SKU {v.sku}</Text>
     <Text style={styles.productPrice}>₹{(v.price_paise_per_kg/100).toFixed(2)} / kg</Text>
     <Text style={styles.productDetail}>Minimum {kg(v.minimum_grams)} · add in {kg(v.increment_grams)} steps</Text>
    </View>
    {(screen==='Place Order'||screen==='Recurring')&&identity.roles.some(r=>['SUPERADMIN','CUSTOMER_BUYER','CUSTOMER_ADMIN'].includes(r))&&
     <View style={styles.productActions}>
      <Btn text="−" secondary onPress={()=>increment(v,-1)}/>
      <Text style={styles.productQuantity}>{kg(cart[v.id]||0)}</Text>
      <Btn text="+" secondary onPress={()=>increment(v,1)}/>
     </View>}
   </View>)}
   {filteredCuts.length===0&&<View style={styles.emptyProducts}><Text style={styles.item}>No matching preparations</Text><Text style={styles.muted}>Try a different vegetable, cut or size, or ask your account manager to publish the SKU.</Text></View>}
   {catalogLimit<filteredCuts.length&&<Btn secondary text={'Load more variants ('+(filteredCuts.length-catalogLimit)+' remaining)'} onPress={()=>setCatalogLimit(n=>n+24)}/>}

  {(screen==='Place Order'||screen==='Recurring')&&<View style={styles.card}><Text style={styles.heading}>Delivery details</Text>
   <Input title="Delivery date YYYY-MM-DD" value={date} onChange={setDate}/>
   <Text style={styles.label}>Choose kitchen</Text>{kitchens.map(k=><Btn key={k.id} secondary={kitchenId!==k.id} text={k.name+' · '+k.zone_code} onPress={()=>setKitchenId(k.id)}/>)}
   <Text style={styles.label}>Delivery time window</Text>{slots.filter(s=>!kitchens.find(k=>k.id===kitchenId)||s.zone_code===kitchens.find(k=>k.id===kitchenId)?.zone_code).map(s=><Btn key={s.id} secondary={slotId!==s.id} text={s.label} onPress={()=>setSlotId(s.id)}/>)}
   {screen==='Recurring'&&<>
    <Text style={styles.label}>Delivery frequency</Text>
    <View style={styles.row}><Btn text="Daily" secondary={frequency!=='DAILY'} onPress={()=>setFrequency('DAILY')}/><Btn text="Selected weekdays" secondary={frequency!=='WEEKLY'} onPress={()=>setFrequency('WEEKLY')}/></View>
    {frequency==='WEEKLY'&&<View style={styles.row}>{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,index)=><Btn key={day} text={day} secondary={!weekdays.includes(index)} onPress={()=>setWeekdays(old=>old.includes(index)?old.filter(x=>x!==index):[...old,index])}/>)}</View>}
   </>}
   {screen==='Place Order'&&mobileWallet?.programActive&&<View style={styles.card}>
    <Text style={styles.heading}>Redeem rewards</Text>
    <Text style={styles.muted}>{mobileWallet.balancePoints} points available · {((mobileWallet.paisePerPoint||0)/100).toFixed(2)} ₹ per point</Text>
    <Input title="Points to redeem" value={loyaltyPointsToRedeem} onChange={setLoyaltyPointsToRedeem}/>
    {loyaltyDiscountPaise>0&&<Text style={styles.value}>Estimated loyalty discount ₹{(loyaltyDiscountPaise/100).toFixed(2)}</Text>}
   </View>}
   {screen==='Place Order'&&<View style={styles.card}>
    <Text style={styles.heading}>Offer code</Text>
    <Input title="Enter coupon code" value={promotionCode} onChange={v=>{setPromotionCode(v.toUpperCase());setPromotionPreview(null);setPromotionMessage('');}}/>
    <Btn text="Apply offer" secondary disabled={loading||!promotionCode.trim()} onPress={()=>void applyMobilePromotion()}/>
    {!!promotionMessage&&<Text style={styles.muted}>{promotionMessage}</Text>}
    {promotionPreview&&promotionDiscountPaise>0&&<Text style={styles.value}>Validated: {promotionPreview.code} · estimated discount ₹{(promotionDiscountPaise/100).toFixed(2)}</Text>}
   </View>}
   <Text style={styles.item}>{cartInfo.itemCount} items · {kg(cartInfo.totalGrams)} · estimated ₹{((cartInfo.estimatedPaise-promotionDiscountPaise-loyaltyDiscountPaise)/100).toFixed(2)}{promotionDiscountPaise>0?' · offer −₹'+(promotionDiscountPaise/100).toFixed(2):''}{loyaltyDiscountPaise>0?' · rewards −₹'+(loyaltyDiscountPaise/100).toFixed(2):''}</Text>
   {identity.roles.some(r=>['SUPERADMIN','CUSTOMER_BUYER','CUSTOMER_ADMIN'].includes(r))&&
    <Btn text={screen==='Recurring'?'Create recurring schedule':'Submit confirmed order'} disabled={loading} onPress={()=>screen==='Recurring'?void placeRecurrence():void placeOrder()}/>}
   {screen==='Recurring'&&<><Text style={styles.heading}>Saved schedules</Text>
    {recurrences.map(rec=><View key={rec.id} style={styles.card}><Text style={styles.item}>{rec.frequency} · {rec.state}</Text><Text style={styles.muted}>From {rec.start_date} · {rec.id}</Text>
    {identity.roles.some(r=>['SUPERADMIN','CUSTOMER_BUYER','CUSTOMER_ADMIN'].includes(r))&&rec.state!=='CANCELLED'&&<View style={styles.row}>
     <Btn text={rec.state==='ACTIVE'?'Pause':'Resume'} secondary onPress={()=>void changeRecurrence(rec,rec.state==='ACTIVE'?'PAUSED':'ACTIVE')}/>
     <Btn text="Skip selected date" secondary onPress={()=>void skipRecurrence(rec)}/>
     <Btn text="Cancel" secondary onPress={()=>void changeRecurrence(rec,'CANCELLED')}/>
    </View>}</View>)}
   </>}
  </View>}</>}
  {['Cutting','Packing','Delivery'].includes(screen)&&<Input title="Delivery date YYYY-MM-DD" value={date} onChange={setDate}/>}

  {screen==='Support'&&<>
   <View style={styles.card}>
    <Text style={styles.heading}>Raise a support request</Text>
    <Text style={styles.muted}>Report a shortage, quality concern, wrong item, late delivery, packaging or billing issue. Your case is visible to the supplier support team.</Text>
    {identity.roles.some(r=>['SUPERADMIN','CUSTOMER_ADMIN','CUSTOMER_BUYER'].includes(r))?<>
     <Text style={styles.label}>Order</Text>
     {supportOrders.map(order=><Btn key={order.id} text={order.id.slice(0,8)+' · '+order.delivery_date+' · '+order.state}
      secondary={supportOrderId!==order.id} onPress={()=>setSupportOrderId(order.id)}/>)}
     {!supportOrders.length&&<Text style={styles.muted}>No orders are available for a support request yet.</Text>}
     <Text style={styles.label}>Issue type</Text>
     <View style={styles.choiceWrap}>{[['QUALITY','Quality'],['SHORTAGE','Short quantity'],['WRONG_ITEM','Wrong item'],['LATE_DELIVERY','Late delivery'],['PACKAGING','Packaging'],['BILLING','Billing'],['RETURN_REQUEST','Return request'],['OTHER','Other']].map(([value,label])=><Btn key={value} text={label} secondary={supportCategory!==value} onPress={()=>setSupportCategory(value)}/>)}</View>
     <Input title="Describe the issue (minimum 10 characters)" value={supportDescription} onChange={setSupportDescription}/>
     <Input title="Requested resolution (optional)" value={supportResolution} onChange={setSupportResolution}/>
     <Btn text={loading?'Submitting…':'Submit support request'} disabled={loading||!supportOrderId||supportDescription.trim().length<10} onPress={()=>void createSupportCase()}/>
    </>:<Text style={styles.muted}>This account has read-only support access. Contact your buyer administrator to open a case.</Text>}
   </View>
   <View style={styles.card}><Text style={styles.heading}>Case history</Text>
    {supportCases.map(item=><View key={item.id} style={styles.detail}>
     <View style={{flex:1}}><Text style={styles.item}>Case #{item.case_number} · {item.category.replaceAll('_',' ')}</Text>
      <Text style={styles.muted}>{item.description}</Text>
      {item.resolution_note&&<Text style={styles.muted}>Decision: {item.resolution_note}</Text>}
      <Text style={styles.value}>{item.state.replaceAll('_',' ')} · Order {item.order_id.slice(0,8)}</Text>
     </View></View>)}
    {!supportCases.length&&<Text style={styles.muted}>No support cases have been raised for this account.</Text>}
   </View>
  </>}

  {screen==='Orders'&&<View style={styles.card}>
   <Text style={styles.heading}>Order history and details</Text>
   {data.filter((row):row is Order=>!!row&&typeof row==='object'&&'id' in row).map(order=><View key={order.id} style={styles.detail}>
    <View style={{flex:1}}>
     <Text style={styles.item}>Order {order.id.slice(0,8)} · {order.state.replaceAll('_',' ')}</Text>
     <Text style={styles.muted}>Delivery date {order.delivery_date}</Text>
     <Btn text={selectedOrderDetail?.id===order.id?'Hide details':'View order details'} secondary disabled={orderDetailLoading} onPress={()=>void loadOrderDetail(order.id)}/>
     {canCancelCustomerOrder(order.state,identity.roles)&&<Btn text="Cancel order" secondary disabled={loading} onPress={()=>cancelCustomerOrder(order)}/>}
     {selectedOrderDetail?.id===order.id&&<View style={styles.card}>
      <Text style={styles.item}>{selectedOrderDetail.kitchen_name} · {selectedOrderDetail.slot_label}</Text>
      <Text style={styles.muted}>Delivery {selectedOrderDetail.delivery_date} · {selectedOrderDetail.state.replaceAll('_',' ')}</Text>
      {selectedOrderDetail.items.map((item,index)=><View key={item.variant_id+'-'+index} style={styles.detail}>
       <View style={{flex:1}}><Text style={styles.item}>{item.vegetable} · {item.preparation.replaceAll('_',' ')}</Text>
        <Text style={styles.muted}>{item.size_kind==='numeric'?(item.size_number||'')+' '+(item.size_unit||''):(item.size_label||'')} · SKU {item.sku} · {kg(item.grams)}</Text>
        <Text style={styles.value}>₹{(Number(item.line_total_paise)/100).toFixed(2)} · ₹{(Number(item.price_paise_per_kg)/100).toFixed(2)}/kg</Text>
       </View>
      </View>)}
      <Text style={styles.muted}>Subtotal ₹{(Number(selectedOrderDetail.subtotal_paise)/100).toFixed(2)} · Delivery ₹{(Number(selectedOrderDetail.delivery_fee_paise)/100).toFixed(2)} · Discount ₹{(Number(selectedOrderDetail.discount_paise)/100).toFixed(2)}</Text>
      <Text style={styles.heading}>Total ₹{(Number(selectedOrderDetail.total_paise)/100).toFixed(2)}</Text>
      {selectedOrderDetail.packUnits.map(pack=><View key={pack.id} style={styles.detail}>
       <View style={{flex:1}}><Text style={styles.item}>Pack {pack.label_code} · {kg(pack.net_grams)}</Text>
        <Text style={styles.muted}>Use by {new Date(pack.use_by).toLocaleString('en-IN')} · {pack.batch_state}</Text>
       </View>
      </View>)}
      {selectedOrderDetail.delivery&&<View style={styles.card}>
       <Text style={styles.item}>Delivery proof · {selectedOrderDetail.delivery.delivery_status.replaceAll('_',' ')}</Text>
       <Text style={styles.muted}>Run status: {selectedOrderDetail.delivery.run_status}</Text>
       {!!selectedOrderDetail.delivery.received_by&&<Text style={styles.muted}>Received by: {selectedOrderDetail.delivery.received_by}</Text>}
       {!!selectedOrderDetail.delivery.proof_note&&<Text style={styles.muted}>Note: {selectedOrderDetail.delivery.proof_note}</Text>}
       {!!selectedOrderDetail.delivery.proof_received_at&&<Text style={styles.muted}>Proof time: {new Date(selectedOrderDetail.delivery.proof_received_at).toLocaleString('en-IN')}</Text>}
      </View>}
     </View>}
    </View>
   </View>)}
   {!data.length&&<Text style={styles.muted}>No orders are available yet.</Text>}
   {orderDetailLoading&&<ActivityIndicator color={palette.green}/>}
   {!!orderDetailError&&<Text style={styles.error} accessibilityRole="alert">{orderDetailError}</Text>}
  </View>}
  {screen==='Orders'&&Object.entries(deliveryAttemptHistory).some(([,attempts])=>attempts.length>0)&&<View style={styles.card}>
    <Text style={styles.heading}>Delivery updates</Text>
    {Object.entries(deliveryAttemptHistory).filter(([,attempts])=>attempts.length>0).map(([orderId,attempts])=><View key={orderId} style={styles.detail}>
     <View style={{flex:1}}><Text style={styles.item}>Order {orderId.slice(0,8)}</Text>
      {attempts.map(attempt=><View key={attempt.id} style={{marginTop:8}}>
       <Text style={styles.value}>{attempt.outcome==='FAILED'?'Delivery attempt failed':'Partial delivery'} · {attempt.reason_code.replaceAll('_',' ')}</Text>
       <Text style={styles.muted}>{Number(attempt.delivered_grams).toLocaleString('en-IN')} g delivered · {attempt.notes}</Text>
       <Text style={styles.muted}>{new Date(attempt.occurred_at).toLocaleString('en-IN')}</Text>
      </View>)}
     </View>
    </View>)}
   </View>}
  {screen!=='Home'&&screen!=='Catalogue'&&screen!=='Place Order'&&screen!=='Recurring'&&<WorkQueueCards screen={screen} rows={data} loading={loading} statement={screen==='Invoices'?accountStatement:undefined}/>}
 
  {ops.length>0&&<View style={styles.card}><Text style={styles.heading}>Record verified operation</Text>
   <Text style={styles.muted}>These actions update PostgreSQL, require your actual server role and capture a consent-based location audit.</Text>
   <ScrollView horizontal contentContainerStyle={styles.row}>{ops.map(name=><Btn key={name} text={operations[name].title} secondary={action!==name} onPress={()=>{setOperation(name);setFields({})}}/>)}</ScrollView>
   {operations[action].fields.map(f=>{
    if(f.key==='passed')return <View key="qc-result" style={styles.field}>
     <Text style={styles.label}>Inspection decision · required</Text>
     <View style={styles.row}>
      <Btn text="✓ Pass QC" secondary={fields.passed!=='true'} onPress={()=>setFields(old=>({...old,passed:'true'}))}/>
      <Btn text="✕ Reject batch" secondary={fields.passed!=='false'} onPress={()=>setFields(old=>({...old,passed:'false'}))}/>
     </View>
    </View>;
    if(isActionChoiceField(action,f.key)){
     const choices=actionChoicesForField(action,f.key,actionOptions,fields);
     return <View key={f.key} style={styles.field}>
      <Text style={styles.label}>{f.title}</Text>
      {choices.length?<View style={styles.choiceWrap}>{choices.map(choice=><Btn key={choice.value} text={choice.label} secondary={fields[f.key]!==choice.value} onPress={()=>{
       setFields(old=>{
        const next={...old,[f.key]:choice.value};
        if(action==='BATCH'&&f.key==='orderId'){next.variantId='';next.rawLotId='';}
        if(action==='BATCH'&&f.key==='variantId')next.rawLotId='';
        if(action==='STOP'&&f.key==='id')next.orderId='';
        return next;
       });
      }}/>)}</View>:<Text style={styles.muted}>No eligible records yet. Complete the previous workflow step or refresh this screen.</Text>}
     </View>;
    }
    return <View key={f.key}><Input title={f.title} numeric={f.type==='number'} value={fields[f.key]||''}
      onChange={value=>setFields(old=>({...old,[f.key]:value}))}/></View>;
   })}
   {Boolean(error)&&<Text style={styles.error} accessibilityRole="alert">{error}</Text>}
   <Btn text={loading?'Recording…':'Confirm '+operations[action].title} disabled={loading} onPress={()=>void submitAction()}/>
  </View>}
  <Text style={styles.footer}>Live operational actions require measured physical work, correct lot/batch IDs and an active server-issued JWT. No demo or bypass role access.</Text>
 </ScrollView></SafeAreaView>;
}
export default function SecureApp(){return <SafeAreaProvider><AuthenticatedMobile/></SafeAreaProvider>;}
const styles=StyleSheet.create({
 choiceWrap:{flexDirection:'row',flexWrap:'wrap',gap:4,alignItems:'flex-start'},
 productDemoBadge:{position:'absolute',top:10,right:10,backgroundColor:'#153e30ec',borderRadius:6,paddingHorizontal:8,paddingVertical:5},
 productDemoText:{color:'#efffee',fontSize:9,fontWeight:'900'},
 catalogBanner:{backgroundColor:'#154d34',padding:23,borderRadius:18,marginBottom:12},
 catalogKicker:{color:'#cce8ad',fontSize:10,letterSpacing:1.7,fontWeight:'900'},
 catalogHeading:{color:'#fff',fontWeight:'900',fontSize:23,marginTop:9,marginBottom:7},
 catalogText:{color:'#dcecdf',fontSize:12,lineHeight:19},
 catalogCount:{fontSize:11,color:'#668572',fontWeight:'800',letterSpacing:.2,marginVertical:11},
 productCard:{backgroundColor:'#fff',borderRadius:16,overflow:'hidden',borderWidth:1,borderColor:'#e0eae1',marginBottom:14},
 productPhoto:{height:147,backgroundColor:'#e4f0de',position:'relative',overflow:'hidden'},
 productImage:{width:'100%',height:'100%'},
 productFallback:{flex:1,alignItems:'center',justifyContent:'center'},
 productFallbackLetter:{fontSize:49,color:'#89ad82',fontWeight:'900'},
 productBadge:{position:'absolute',bottom:10,left:10,backgroundColor:'#e7f5e3',paddingHorizontal:11,paddingVertical:5,borderRadius:6},
 productBadgeText:{color:'#246a42',fontSize:10,fontWeight:'900',textTransform:'capitalize'},
 productInfo:{paddingHorizontal:16,paddingTop:14,paddingBottom:11},
 productTitle:{fontSize:16,color:'#1a5034',fontWeight:'900',marginBottom:6},
 productSubtitle:{fontSize:11,color:'#839383',marginBottom:9},
 productPrice:{fontSize:17,color:'#18623f',fontWeight:'900',marginBottom:4},
 productDetail:{fontSize:10,color:'#90a192'},
 productActions:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',borderTopWidth:1,borderTopColor:'#edf1eb',padding:8},
 productQuantity:{fontSize:13,color:'#1d5d3e',fontWeight:'900'},
 emptyProducts:{backgroundColor:'#f9fcf9',padding:22,marginBottom:12,borderRadius:12,borderWidth:1,borderColor:'#e2eae1'},

 idSuggestion:{alignSelf:'flex-start',borderRadius:9,borderWidth:1,borderColor:'#bfdbc5',backgroundColor:'#eaf6ee',paddingHorizontal:12,paddingVertical:10,marginTop:6,marginBottom:4},
 idSuggestionText:{fontSize:12,color:'#17613e',fontWeight:'800'},
 safe:{flex:1,backgroundColor:'#f5f9f5'},scroll:{flex:1},content:{padding:17,paddingBottom:70},brand:{fontSize:23,fontWeight:'900',color:palette.green},
 header:{backgroundColor:'#fff',minHeight:62,paddingHorizontal:15,flexDirection:'row',justifyContent:'space-between',alignItems:'center'},
 role:{fontSize:10,color:'#536d59',backgroundColor:'#e6f2e5',padding:9},nav:{gap:8,padding:12,backgroundColor:'#fff'},
 tab:{padding:10,borderRadius:8,backgroundColor:'#e9f1e9'},tabActive:{backgroundColor:palette.green},tabText:{color:palette.green,fontSize:11,fontWeight:'800'},tabTextActive:{color:'#fff'},
 heading:{fontSize:21,color:palette.green,fontWeight:'900',marginBottom:14},muted:{fontSize:12,color:palette.muted,lineHeight:19,marginBottom:13},error:{padding:12,backgroundColor:'#fff0ee',color:'#a72e2a',borderRadius:8,marginBottom:12},
 field:{marginVertical:7},label:{fontWeight:'800',fontSize:12,color:'#416049',marginBottom:6},input:{padding:12,backgroundColor:'#fff',borderWidth:1,borderColor:'#d4e3d6',borderRadius:8,fontSize:13,color:'#223d29'},
 button:{paddingHorizontal:15,paddingVertical:11,backgroundColor:palette.green,borderRadius:8,margin:4,alignItems:'center'},
 buttonSecondary:{backgroundColor:'#e9f2e9',borderWidth:1,borderColor:'#c9e0cd'},buttonLabel:{fontSize:12,color:'#fff',fontWeight:'800'},
 buttonSecondaryLabel:{color:palette.green},disabled:{opacity:.55},card:{backgroundColor:'#fff',padding:14,borderWidth:1,borderColor:'#e4ece5',borderRadius:12,marginBottom:11},
 item:{fontSize:13,fontWeight:'800',color:'#25412c',marginBottom:8},row:{flexDirection:'row',alignItems:'center',flexWrap:'wrap',justifyContent:'space-between',gap:6},
 detail:{flexDirection:'row',justifyContent:'space-between',gap:8,padding:8,borderBottomWidth:1,borderBottomColor:'#eff3ef'},
 value:{maxWidth:'65%',fontSize:11,color:'#215a3a'},footer:{fontSize:10,color:'#879a8a',marginTop:22,textAlign:'center',lineHeight:17}
});
