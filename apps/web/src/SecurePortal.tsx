import React,{useEffect,useState} from 'react';
import './secure-portal.css';
import CustomerOrderPortal from './CustomerOrderPortal';
import CatalogAdmin from './CatalogAdmin';
import AdminInsights from './AdminInsights';
import SecureOperations from './SecureOperations';
import SecureMarketingAdmin from './SecureMarketingAdmin';
import ContractAdmin from './ContractAdmin';
import SupportAdmin from './SupportAdmin';
import FinanceAdmin from './FinanceAdmin';
import OfferAdmin from './OfferAdmin';
import NotificationCenter from './NotificationCenter';
import SecuritySettings from './SecuritySettings';
import AccountLifecycle from './AccountLifecycle';
import {apiRequest,FriendlyApiError} from './api-errors';
type Session={accessToken:string;tokenType:string;expiresInSeconds:number};
type Profile={userId:string;organizationId:string;roles:string[]};
type Overview={staff:number;activeKitchens:number;ordersByState:{state:string;count:number}[]};
type Staff={id:string;email:string;roles:string[];active:boolean};
type Invitation={id:string;email:string;role:string;expires_at:string;accepted_at:string|null;revoked_at:string|null};
type Kitchen={kitchen_id:string;kitchen_name:string;organization_name:string;address:string;zone_code:string};
type Task={delivery_date?:string;deliveryDate?:string;slot_label?:string;slotLabel?:string;vegetable?:string;preparation?:string;size?:string;required_grams?:number;order_count?:number;state?:string;order_id?:string;
 id?:string;received_grams?:number;usable_grams?:number;rejected_grams?:number;input_grams?:number;output_grams?:number;waste_grams?:number;supplier_lot?:string;};
const BASE=(import.meta.env.VITE_API_BASE_URL||'/api').replace(/\/$/,'');
async function request<T>(path:string,token?:string,method='GET',payload?:unknown):Promise<T>{
 return apiRequest<T>(BASE,path,{token,method,payload});
}
const allowedRoles=['SALES','PROCUREMENT','STORE','OPERATOR','PRODUCTION_SUPERVISOR','QC','PACKER','DISPATCH','DRIVER','FINANCE','MARKETING','AUDITOR'];
export default function SecurePortal({onHome}:{onHome:()=>void}){
 const[email,setEmail]=useState(''),[password,setPassword]=useState(''),[organizationId,setOrganizationId]=useState('');
 const[actionToken]=useState(()=>typeof window==='undefined'?'':new URLSearchParams(window.location.search).get('token')||'');
 const[accountMode,setAccountMode]=useState<'login'|'reset-request'|'reset-complete'|'invitation-accept'>(()=>typeof window!=='undefined'&&window.location.pathname.endsWith('/reset-password')?'reset-complete':typeof window!=='undefined'&&window.location.pathname.endsWith('/accept-invitation')?'invitation-accept':'login');
 const[session,setSession]=useState<Session|null>(null),[profile,setProfile]=useState<Profile|null>(null);
 const[invitations,setInvitations]=useState<Invitation[]>([]),[roleDrafts,setRoleDrafts]=useState<Record<string,string[]>>({});
 const[overview,setOverview]=useState<Overview|null>(null),[staff,setStaff]=useState<Staff[]>([]),[kitchens,setKitchens]=useState<Kitchen[]>([]);
 const[tasks,setTasks]=useState<Task[]>([]),[boardDate,setBoardDate]=useState(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})),[boardBusy,setBoardBusy]=useState(false),[boardRefresh,setBoardRefresh]=useState(0);
 const[tab,setTab]=useState<'Overview'|'Supply'|'Staff'|'Customers'|'Catalogue'|'Slots'|'Procurement'|'Cutting'|'Quality'|'Packing'|'Delivery'|'Marketing'|'Contracts'|'Support'|'Finance'|'Notifications'|'Security'>('Overview');
 const[generationDate,setGenerationDate]=useState(new Date(Date.now()+86_400_000).toISOString().slice(0,10));
 const[generationSummary,setGenerationSummary]=useState<Record<string,number>|null>(null);
 const[staffEmail,setStaffEmail]=useState(''),[staffRole,setStaffRole]=useState('OPERATOR');
 const[orgName,setOrgName]=useState(''),[contactEmail,setContactEmail]=useState(''),[contactPassword,setContactPassword]=useState(''),[kitchenName,setKitchenName]=useState(''),[address,setAddress]=useState(''),[zoneCode,setZoneCode]=useState('BENGALURU_DEMO');
 const[message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[showPassword,setShowPassword]=useState(false);
 const[mfaChallenge,setMfaChallenge]=useState(''),[mfaCode,setMfaCode]=useState('');
 const canAdmin=profile?.roles.some(r=>r==='SUPERADMIN'||r==='ADMIN')??false;
 const canSales=profile?.roles.includes('SALES')??false;
 const canCustomer=profile?.roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r))??false;
 const canProcure=profile?.roles.some(r=>['SUPERADMIN','PROCUREMENT','STORE'].includes(r))??false;
 const canQC=profile?.roles.some(r=>['SUPERADMIN','QC','PRODUCTION_SUPERVISOR'].includes(r))??false;
 const canCut=profile?.roles.some(r=>['SUPERADMIN','OPERATOR','PRODUCTION_SUPERVISOR','STORE'].includes(r))??false;
 const canPack=profile?.roles.some(r=>['SUPERADMIN','PACKER'].includes(r))??false;
 const canDeliver=profile?.roles.some(r=>['SUPERADMIN','DISPATCH','DRIVER'].includes(r))??false;
 const canMarketing=profile?.roles.some(r=>['SUPERADMIN','ADMIN','MARKETING'].includes(r))??false;
 const canSupport=profile?.roles.some(r=>['SUPERADMIN','ADMIN','SALES'].includes(r))??false;
 const canFinance=profile?.roles.some(r=>r==='SUPERADMIN'||r==='FINANCE')??false;
 async function establishSession(result:Session){
  const me=await request<Profile>('/v1/me',result.accessToken);
  setSession(result);setProfile(me);setPassword('');setMfaChallenge('');setMfaCode('');
  const preferred=me.roles.some(r=>['CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].includes(r))?'Supply':
   me.roles.includes('PROCUREMENT')||me.roles.includes('STORE')?'Procurement':
   me.roles.includes('QC')?'Quality':me.roles.includes('OPERATOR')||me.roles.includes('PRODUCTION_SUPERVISOR')?'Cutting':
   me.roles.includes('PACKER')?'Packing':me.roles.includes('DRIVER')||me.roles.includes('DISPATCH')?'Delivery':me.roles.includes('MARKETING')?'Marketing':me.roles.includes('FINANCE')?'Finance':me.roles.includes('SALES')?'Contracts':'Overview';
  setTab(preferred);
  setMessage('Signed in. JWT expires after '+Math.round(result.expiresInSeconds/60)+' minutes.');
  if(me.roles.includes('SUPERADMIN')||me.roles.includes('ADMIN')){
   try{await reloadAdmin(result.accessToken);}
   catch{setError('Signed in successfully, but dashboard data could not be loaded. Refresh the workspace to retry.');}
  }
 }
 async function login(e:React.FormEvent){
  e.preventDefault();setBusy(true);setError('');
  try{
   const result=await request<Session&{mfaRequired?:boolean;challengeToken?:string}>('/auth/login',undefined,'POST',{email:email.trim(),password,organizationId:organizationId.trim()});
   if(result.mfaRequired&&result.challengeToken){setMfaChallenge(result.challengeToken);setPassword('');setMessage('Enter your authenticator code or an unused recovery code.');return;}
   await establishSession(result);
  }catch(e){setError(e instanceof Error?e.message:'Unable to sign in');setSession(null);setProfile(null);}
  finally{setBusy(false);}
 }
 async function verifyMfa(e:React.FormEvent){
  e.preventDefault();if(!mfaChallenge)return;setBusy(true);setError('');
  try{
   const result=await request<Session>('/auth/mfa/verify',undefined,'POST',{challengeToken:mfaChallenge,code:mfaCode.trim()});
   await establishSession(result);
  }catch(e){setError(e instanceof Error?e.message:'MFA verification failed');}
  finally{setBusy(false);}
 }
 async function logout(){
  const token=session?.accessToken;setSession(null);setProfile(null);setOverview(null);setStaff([]);setKitchens([]);setTasks([]);
  setMessage('Signed out.');setError('');
  if(token)await request('/v1/logout',token,'POST').catch(()=>{});
 }
 async function reloadAdmin(token:string){
  const[o,s,k,i]=await Promise.all([
   request<Overview>('/v1/admin/overview',token),
   request<Staff[]>('/v1/admin/staff',token),
   request<Kitchen[]>('/v1/admin/customers',token),
   request<{invitations:Invitation[]}>('/v1/invitations',token)
  ]);
  setOverview(o);setStaff(s);setKitchens(k);setInvitations(i.invitations);
 }
 async function run(task:()=>Promise<unknown>,success:string){
  setBusy(true);setError('');setMessage('');
  try{
   await task();
   setMessage(success);
   if(session&&canAdmin){
    try{await reloadAdmin(session.accessToken);}
    catch{setError('The operation succeeded, but the dashboard could not be refreshed. Open Overview to retry.');}
   }
  }
  catch(e){
   if(e instanceof FriendlyApiError&&e.status===401){setSession(null);setProfile(null);setMessage('');}
   setError(e instanceof Error?e.message:'Request failed');
  }
  finally{setBusy(false);}
 }
 const currentBoard=['Procurement','Cutting','Quality','Packing','Delivery'].includes(tab);
 useEffect(()=>{
  const token=session?.accessToken;
  if(!token||!currentBoard)return;
  let active=true;
  setBoardBusy(true);setError('');setTasks([]);
  const path=tab==='Cutting'?'/v1/ops/production-plan':
   tab==='Packing'?'/v1/ops/packing-board':
   tab==='Delivery'?'/v1/ops/delivery-board':
   tab==='Quality'?'/v1/ops/batches':'/v1/ops/raw-lots';
  const suffix=tab==='Quality'||tab==='Procurement'?'':'?date='+encodeURIComponent(boardDate);
  void request<Task[]>(path+suffix,token)
   .then(rows=>{if(active)setTasks(rows);})
   .catch(error=>{
    if(!active)return;
    if(error instanceof FriendlyApiError&&error.status===401){
     setSession(null);setProfile(null);setMessage('');
    }
    setError(error instanceof Error?error.message:'Unable to update this work queue');
   })
   .finally(()=>{if(active)setBoardBusy(false);});
  return()=>{active=false;};
 },[session?.accessToken,tab,boardDate,boardRefresh,currentBoard]);
 async function openTab(name:typeof tab){
  setError('');
  if(name===tab)setBoardRefresh(n=>n+1);
  else {setTasks([]);setTab(name);}
 }
 async function generateOrders(){
  if(!session)return;
  await run(async()=>{
   const result=await request<{summary:Record<string,number>}>('/v1/admin/recurrences/generate',session.accessToken,'POST',{deliveryDate:generationDate});
   setGenerationSummary(result.summary);
  },'Recurring schedules processed. Review the breakdown and any blocked deliveries.');
 }
 async function createStaff(e:React.FormEvent){
  e.preventDefault();if(!session)return;
  await run(async()=>{
   await request('/v1/invitations',session.accessToken,'POST',{email:staffEmail,role:staffRole});
   setStaffEmail('');
  },'Invitation email sent. The link expires in 48 hours.');
 }
 async function revokeInvitation(id:string){
  if(!session)return;
  await run(()=>request('/v1/invitations/'+id,session.accessToken,'DELETE'),'Invitation revoked.');
 }
 async function saveStaffRoles(id:string){
  if(!session)return;
  const roles=roleDrafts[id]??staff.find(row=>row.id===id)?.roles??[];
  await run(async()=>{await request('/v1/admin/staff/'+id+'/roles',session.accessToken,'PATCH',{roles});setRoleDrafts(current=>{const next={...current};delete next[id];return next;});},'Staff roles updated. New permissions apply on the next request.');
 }
 async function createCustomer(e:React.FormEvent){
  e.preventDefault();if(!session)return;
  await run(async()=>{
   await request('/v1/admin/customers',session.accessToken,'POST',{
    organizationName:orgName,contactEmail,contactPassword,kitchenName,address,zoneCode
   });
   setOrgName('');setContactEmail('');setContactPassword('');setKitchenName('');setAddress('');
  },'Customer organisation and first kitchen created.');
 }
 const hasWorkspaces=canCustomer||canAdmin||canSales||canProcure||canCut||canQC||canPack||canDeliver||canMarketing||canFinance;
 const availableTabs=[...(session?['Security' as const]:[]),...(canCustomer?['Supply']:[]),...(canAdmin?['Overview','Staff','Customers','Catalogue','Slots']:!hasWorkspaces?['Overview']:[]),...(canAdmin||canSales?['Contracts']:[]),...(canSupport?['Support']:[]),...(canFinance?['Finance']:[]),...(canProcure?['Procurement']:[]),...(canCut?['Cutting']:[]),...(canQC?['Quality']:[]),...(canPack?['Packing']:[]),...(canDeliver?['Delivery']:[]),...(canMarketing?['Marketing']:[]),'Notifications'] as (typeof tab)[];
 return <div className="fp-secure">
 <header className="fp-secure-header"><button type="button" onClick={onHome} className="fp-secure-brand" aria-label="FreshPrep home">❧ FreshPrep <small>Veggies</small></button><div><span>SECURE BUSINESS PORTAL</span>{session&&<span className="fp-secure-account">{email}</span>}</div></header>
 {!session?<div className="fp-login-layout"><div className="fp-login-story"><span>FRESHPREP OPERATIONS</span><h1>One platform.<br/>Every kitchen.<br/>Every role.</h1><p>Sign in to manage staff, customer kitchens and operational workboards.</p><div>Signed JWTs · Database-verified permissions · Organisation-scoped access</div></div>
 {accountMode!=='login'?<AccountLifecycle base={BASE} mode={accountMode} token={actionToken} onBack={()=>setAccountMode('login')}/>:!mfaChallenge?<form className="fp-login-form" onSubmit={e=>void login(e)}><h2>Welcome back</h2><p>Use the account created through the Super Admin bootstrap or the Admin portal.</p>
 <label>Email address<input type="email" required value={email} onChange={e=>setEmail(e.target.value)} autoComplete="username"/></label>
 <label>Password<div className="fp-password-field"><input aria-label="Password" type={showPassword?'text':'password'} required value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password"/><button type="button" aria-label={showPassword?'Hide password':'Show password'} aria-pressed={showPassword} onClick={()=>setShowPassword(v=>!v)}>{showPassword?'Hide':'Show'}</button></div></label>
 <label>Organisation ID <span className="fp-label-hint">provided by your administrator</span><input type="text" required pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" title="Enter the 36-character organisation UUID supplied by your administrator" value={organizationId} onChange={e=>setOrganizationId(e.target.value.trim())} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autoCapitalize="off" autoCorrect="off" spellCheck={false}/></label>
 {error&&<p role="alert" className="fp-error">{error}</p>}
 <button type="submit" disabled={busy}>{busy?'Signing in…':'Sign in securely →'}</button>
 <small>Need access? Ask your organisation administrator. <button type="button" className="fp-inline-link" onClick={()=>setAccountMode('reset-request')}>Forgot your password?</button></small></form>:<form className="fp-login-form" onSubmit={e=>void verifyMfa(e)}><h2>Verify your identity</h2><p>Your password was accepted. Complete the second factor to finish signing in.</p><label>Authenticator or recovery code<input autoFocus value={mfaCode} onChange={e=>setMfaCode(e.target.value.replace(/[^a-zA-Z0-9]/g,'').slice(0,32))} autoComplete="one-time-code" required maxLength={32}/></label>{error&&<p role="alert" className="fp-error">{error}</p>}<button type="submit" disabled={busy}>{busy?'Verifying…':'Verify and sign in →'}</button><button type="button" disabled={busy} onClick={()=>{setMfaChallenge('');setMfaCode('');setError('');}}>Back to sign in</button></form>}</div>:
 <div className="fp-secure-workspace">
 <div className="fp-secure-intro"><div><span>FRESHPREP  /  TEAM WORKSPACE  /  {profile?.organizationId.slice(0,8)}</span><h1>{tab==='Supply'?'Your kitchen, always prepared':tab==='Overview'?'Business overview':tab==='Procurement'?'Procurement & inventory':tab==='Cutting'?'Production planning':tab==='Quality'?'Quality assurance':tab==='Packing'?'Packing operations':tab==='Delivery'?'Delivery control':tab==='Marketing'?'Marketing & announcements':tab==='Contracts'?'Buyer contracts & price books':tab==='Support'?'Complaints, shortages & returns':tab==='Finance'?'Finance & collections':tab==='Notifications'?'Notification inbox':tab==='Security'?'Security & sessions':tab==='Staff'?'Team management':tab==='Customers'?'Customer network':tab==='Catalogue'?'Product catalogue':'Delivery configuration'}</h1><p>Your authorised workspace · {profile?.roles.join(' · ')}</p></div><div className="fp-secure-intro-actions"><span className="fp-secure-session-note">Protected session · signed-in organisation</span><button type="button" onClick={()=>void logout()}>Sign out</button></div></div>
 {error&&<p role="alert" className="fp-error">{error}</p>}{message&&<p role="status" className="fp-notice">{message}</p>}
 <div className="fp-secure-layout"><nav className="fp-secure-tabs" aria-label="Workspace navigation"><p className="fp-secure-nav-caption">WORKSPACES</p>{availableTabs.map(t=><button type="button" key={t} aria-current={tab===t?'page':undefined} className={tab===t?'active':''} onClick={()=>void openTab(t)}><span className="fp-secure-nav-icon" aria-hidden="true">{({Overview:'▦',Supply:'▤',Staff:'♧',Customers:'▣',Catalogue:'◈',Slots:'◷',Procurement:'▧',Cutting:'▥',Quality:'◆',Packing:'▨',Delivery:'↗',Marketing:'✦',Contracts:'◫',Support:'♡',Finance:'₹',Notifications:'♢',Security:'⛨'} as Record<string,string>)[t]}</span>{t}</button>)}<div className="fp-secure-nav-footer"><strong>FreshPrep operations</strong><span>Roles are verified with every request.</span></div></nav><main className="fp-secure-main" id="workspace-content">
 {tab==='Security'&&session&&profile&&<SecuritySettings base={BASE} token={session.accessToken} isSuperAdmin={profile.roles.includes('SUPERADMIN')} onSessionExpired={()=>void logout()}/>}
 {tab==='Contracts'&&session&&<ContractAdmin base={BASE} token={session.accessToken} canManage={canAdmin} onSessionExpired={()=>void logout()}/>}
 {tab==='Support'&&session&&<SupportAdmin base={BASE} token={session.accessToken} canResolve={canAdmin} onSessionExpired={()=>void logout()}/>}
 {tab==='Finance'&&session&&<FinanceAdmin base={BASE} token={session.accessToken} onSessionExpired={()=>void logout()}/>}
 {tab==='Notifications'&&session&&<NotificationCenter base={BASE} token={session.accessToken} onSessionExpired={()=>void logout()}/>}
 {tab==='Marketing'&&session&&<SecureMarketingAdmin base={BASE} token={session.accessToken} onSessionExpired={()=>void logout()}/>}
 {tab==='Marketing'&&session&&<OfferAdmin base={BASE} token={session.accessToken} canApprove={canAdmin} onSessionExpired={()=>void logout()}/>}
 {tab==='Supply'&&session&&profile&&<CustomerOrderPortal token={session.accessToken} base={BASE} roles={profile.roles} onLogout={()=>void logout()}/>}
 {(tab==='Catalogue'||tab==='Slots')&&session&&<CatalogAdmin base={BASE} token={session.accessToken} superadmin={profile?.roles.includes('SUPERADMIN')??false} mode={tab}/>}
 {tab==='Overview'&&<section className="fp-secure-panels" aria-label="Business key metrics">
  {canAdmin?<><article><h3>Active customer kitchens</h3><strong>{overview?.activeKitchens??'—'}</strong><p>Registered for your producer account</p></article>
  <article><h3>Team members</h3><strong>{overview?.staff??'—'}</strong><p>Operational accounts in your organisation</p></article>
  <article><h3>Order stages</h3>{overview?.ordersByState.length?
  <div className="fp-stage-counts">{overview.ordersByState.map(r=><div key={r.state}><span>{r.state.replaceAll('_',' ').toLowerCase()}</span><strong>{r.count}</strong></div>)}</div>:
  <div className="fp-stage-empty">No orders reported yet. Stages appear when customers begin ordering.</div>}</article></>:
  <article><h3>Read-only workspace</h3><strong className="fp-readonly-role">{profile?.roles.join(', ')}</strong><p>Your role currently has no interactive workspaces. Contact your administrator for access to operational tasks.</p></article>}
  </section>}
 {tab==='Overview'&&canAdmin&&session&&<AdminInsights base={BASE} token={session.accessToken}/>}
 {tab==='Overview'&&canAdmin&&<section className="fp-secure-card" style={{marginTop:16}}>
 <h3>Prepare upcoming deliveries</h3><p>Convert eligible customer schedules into PostgreSQL orders before slot cutoffs. Run this explicitly for the target delivery date; the free service does not guarantee background scheduling.</p>
 <div style={{display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
 <label style={{margin:0}}>Delivery date<input type="date" value={generationDate} onChange={e=>setGenerationDate(e.target.value)}/></label>
 <button disabled={busy} onClick={()=>void generateOrders()} style={{background:'#165b38',color:'white',border:0,borderRadius:8,padding:'12px 15px',cursor:'pointer'}}>Generate due orders</button></div>
 {generationSummary&&<div role="status" className="fp-secure-line">{Object.entries(generationSummary).map(([status,count])=><span key={status}>{status}: {count}　</span>)}</div>}
 </section>}
 {tab==='Staff'&&canAdmin&&<div className="fp-secure-split"><section className="fp-secure-card"><h3>Invite staff member</h3><p>Send a secure, single-use invitation. New members set their own password; the link expires after 48 hours.</p><form onSubmit={e=>void createStaff(e)}>
 <label>Email<input type="email" required maxLength={254} value={staffEmail} onChange={e=>setStaffEmail(e.target.value)}/></label>
 <label>Role<select value={staffRole} onChange={e=>setStaffRole(e.target.value)}>{[...(profile?.roles.includes('SUPERADMIN')?['ADMIN']:[]),...allowedRoles].map(r=><option key={r} value={r}>{r.replaceAll('_',' ')}</option>)}</select></label>
 <button disabled={busy}>Send invitation →</button></form><h3 style={{marginTop:24}}>Recent invitations</h3>{invitations.length===0?<p>No invitations yet.</p>:invitations.map(i=><div className="fp-secure-line" key={i.id}><div><strong>{i.email}</strong><small>{i.role.replaceAll('_',' ')} · {i.accepted_at?'Accepted':i.revoked_at?'Revoked':new Date(i.expires_at).getTime()<Date.now()?'Expired':'Pending'}</small></div>{!i.accepted_at&&!i.revoked_at&&new Date(i.expires_at).getTime()>Date.now()&&<button type="button" disabled={busy} onClick={()=>void revokeInvitation(i.id)}>Revoke</button>}</div>)}</section><section className="fp-secure-card"><h3>Registered staff</h3>{staff.map(s=>{const selected=roleDrafts[s.id]??s.roles;const protectedAccount=s.id===profile?.userId||s.roles.includes('SUPERADMIN')||(!profile?.roles.includes('SUPERADMIN')&&s.roles.includes('ADMIN'));return <div className="fp-secure-line fp-staff-role-row" key={s.id}><div><strong>{s.email}</strong><small>{s.active?'Active':'Inactive'} · Current: {s.roles.join(', ')}</small><label>Assigned roles<select multiple size={3} disabled={protectedAccount||!s.active} value={selected} onChange={e=>setRoleDrafts(current=>({...current,[s.id]:Array.from(e.currentTarget.selectedOptions).map(option=>option.value)}))}>{[...(profile?.roles.includes('SUPERADMIN')?['ADMIN']:[]),...allowedRoles,'CUSTOMER_ADMIN','CUSTOMER_BUYER','CUSTOMER_VIEWER'].map(role=><option key={role} value={role}>{role.replaceAll('_',' ')}</option>)}</select></label></div><button type="button" disabled={busy||protectedAccount||!s.active||selected.length===0||selected.join('|')===s.roles.join('|')} onClick={()=>void saveStaffRoles(s.id)}>Save roles</button></div>})}</section></div>}
 {tab==='Customers'&&canAdmin&&<div className="fp-secure-split"><section className="fp-secure-card"><h3>Onboard a customer kitchen</h3><form onSubmit={e=>void createCustomer(e)}>
 <label>Business name<input required value={orgName} onChange={e=>setOrgName(e.target.value)}/></label>
 <label>Primary email<input type="email" required value={contactEmail} onChange={e=>setContactEmail(e.target.value)}/></label>
 <label>Initial password<input type="password" minLength={12} required value={contactPassword} onChange={e=>setContactPassword(e.target.value)}/></label>
 <label>Kitchen name<input required value={kitchenName} onChange={e=>setKitchenName(e.target.value)}/></label>
 <label>Delivery address<input required value={address} onChange={e=>setAddress(e.target.value)}/></label>
 <label>Service zone<input required value={zoneCode} onChange={e=>setZoneCode(e.target.value)}/></label>
 <button disabled={busy}>Create customer</button></form></section><section className="fp-secure-card"><h3>Customer kitchens</h3>{kitchens.map(k=><div className="fp-secure-line" key={k.kitchen_id}><strong>{k.organization_name} — {k.kitchen_name}</strong><span>{k.address} · {k.zone_code}</span></div>)}</section></div>}
 {(['Procurement','Cutting','Quality','Packing','Delivery'] as string[]).includes(tab)&&<section className="fp-secure-card"><div className="fp-secure-boardhead"><div><h3>{tab==='Procurement'?'Received raw inventory':tab==='Quality'?'Quality inspection queue':tab+' workboard'}</h3>
 <p>PostgreSQL records scoped to your verified organisation and role, with no local demo data.</p></div>{!['Procurement','Quality'].includes(tab)&&<label>Delivery date<input type="date" value={boardDate} onChange={e=>setBoardDate(e.target.value)}/></label>}<button type="button" disabled={boardBusy} onClick={()=>void openTab(tab)}>{boardBusy?'Refreshing…':'Refresh board'}</button></div>
 <div className="fp-secure-table" role="region" aria-label="Operational work queue" tabIndex={0}><table>
 <thead><tr>{(tab==='Procurement'?['Raw lot','Vegetable','Received','Usable','Rejected']:
 tab==='Quality'?['Batch','Status','Raw input','Output','Waste']:
 ['Date','Slot','Vegetable / Customer','Cut / Status','Required weight / Order']).map(x=><th key={x}>{x}</th>)}</tr></thead>
 <tbody>{tasks.map((r,i)=>tab==='Procurement'?<tr key={r.id||i}>
 <td>{r.supplier_lot||r.id?.slice(0,8)||'—'}</td><td>{r.vegetable||'—'}</td>
 <td>{(Number(r.received_grams||0)/1000).toFixed(2)} kg</td>
 <td>{(Number(r.usable_grams||0)/1000).toFixed(2)} kg</td>
 <td>{(Number(r.rejected_grams||0)/1000).toFixed(2)} kg</td></tr>:
 tab==='Quality'?<tr key={r.id||i}>
 <td>{r.id?.slice(0,8)||'—'}</td><td>{r.state||'—'}</td>
 <td>{(Number(r.input_grams||0)/1000).toFixed(2)} kg</td>
 <td>{(Number(r.output_grams||0)/1000).toFixed(2)} kg</td>
 <td>{(Number(r.waste_grams||0)/1000).toFixed(2)} kg</td></tr>:
 <tr key={i}><td>{r.delivery_date||r.deliveryDate||'—'}</td><td>{r.slot_label||r.slotLabel||'—'}</td>
 <td>{r.vegetable||'Order '+(r.order_id||'').slice(0,8)}</td>
 <td>{r.preparation||r.state||'—'} {r.size||''}</td>
 <td>{r.required_grams==null?'—':(Number(r.required_grams)/1000).toFixed(2)+' kg'}
 {r.order_count!=null?' · '+r.order_count+' orders':''}</td></tr>)}</tbody></table></div>{tasks.length===0&&<div className="fp-emptystate"><span aria-hidden="true">◷</span><strong>{boardBusy?'Loading current work queue…':'No records for this role and delivery date'}</strong><p>{boardBusy?'Fetching the latest records.':'Choose another date or use Refresh board. Access is limited to your organisation.'}</p></div>}</section>}

 {session&&profile&&currentBoard&&<SecureOperations base={BASE} token={session.accessToken} tab={tab as "Procurement"|"Cutting"|"Quality"|"Packing"|"Delivery"} roles={profile.roles} date={boardDate} onChanged={()=>setBoardRefresh(n=>n+1)} onSessionExpired={()=>void logout()}/>}
 </main></div></div>}
 </div>;
}
