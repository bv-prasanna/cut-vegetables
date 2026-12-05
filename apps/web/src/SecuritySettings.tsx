import React,{useCallback,useEffect,useRef,useState} from 'react';
import './security-settings.css';
import {apiRequest,FriendlyApiError} from './api-errors';

type MfaStatus={enabled:boolean;remainingBackupCodes:number};
type SessionRow={id:string;current:boolean;active:boolean;createdAt:string;lastSeenAt:string|null;expiresAt:string;revokedAt:string|null};
type Props={base:string;token:string;isSuperAdmin:boolean;onSessionExpired:()=>void};
async function call<T>(base:string,path:string,token:string,method='GET',payload?:unknown):Promise<T>{
 return apiRequest<T>(base,path,{token,method,payload});
}
export default function SecuritySettings({base,token,isSuperAdmin,onSessionExpired}:Props){
 const onSessionExpiredRef=useRef(onSessionExpired);
 useEffect(()=>{onSessionExpiredRef.current=onSessionExpired;},[onSessionExpired]);
 const [status,setStatus]=useState<MfaStatus>({enabled:false,remainingBackupCodes:0});
 const [sessions,setSessions]=useState<SessionRow[]>([]);
 const [password,setPassword]=useState(''),[newPassword,setNewPassword]=useState(''),[secret,setSecret]=useState(''),[uri,setUri]=useState('');
 const [code,setCode]=useState(''),[backupCodes,setBackupCodes]=useState<string[]>([]);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const refresh=useCallback(async()=>{
  try{
   const [mfa,rows]=await Promise.all([
    call<MfaStatus>(base,'/v1/mfa/status',token),
    call<SessionRow[]>(base,'/v1/sessions',token)
   ]);
   setStatus(mfa);setSessions(rows);
  }catch(e){
   if(e instanceof FriendlyApiError&&e.status===401)onSessionExpiredRef.current();
   setError(e instanceof Error?e.message:'Unable to load security settings');
  }
 },[base,token]);
 useEffect(()=>{void refresh();},[refresh]);
 async function run(action:()=>Promise<void>,success:string){
  setBusy(true);setError('');setNotice('');
  try{await action();setNotice(success);await refresh();}
  catch(e){if(e instanceof FriendlyApiError&&e.status===401)onSessionExpiredRef.current();setError(e instanceof Error?e.message:'Security action failed');}
  finally{setBusy(false);}
 }
 async function beginEnrollment(){
  await run(async()=>{
   const result=await call<{secret:string;otpauthUri:string}>(base,'/v1/mfa/enrol',token,'POST',{password});
   setSecret(result.secret);setUri(result.otpauthUri);setPassword('');setCode('');
  },'Enrollment started. Add the secret to your authenticator app, then verify a code.');
 }
 async function confirmEnrollment(){
  await run(async()=>{
   const result=await call<{enabled:boolean;backupCodes:string[]}>(base,'/v1/mfa/confirm',token,'POST',{code});
   setBackupCodes(result.backupCodes);setSecret('');setUri('');setCode('');
  },'Multi-factor authentication is enabled. Save your recovery codes now.');
 }
 async function disableMfa(){
  await run(async()=>{
   await call(base,'/v1/mfa/disable',token,'POST',{password,code});
   setPassword('');setCode('');setBackupCodes([]);
  },'MFA has been disabled. Re-enable it as soon as possible.');
 }
 async function changePassword(){
  await run(async()=>{
   await call(base,'/v1/me/password',token,'POST',{currentPassword:password,newPassword});
   setPassword('');setNewPassword('');
  },'Password changed. Other active sessions were revoked.');
 }
 async function revokeSession(id:string){
  await run(async()=>{await call(base,'/v1/sessions/'+encodeURIComponent(id),token,'DELETE');},'Selected session revoked.');
 }
 async function revokeOthers(){
  await run(async()=>{await call(base,'/v1/sessions/revoke-others',token,'POST',{});},'All other active sessions were revoked.');
 }
 async function revokeOrganisation(){
  await run(async()=>{await call(base,'/v1/admin/sessions/revoke-all',token,'POST',{});},'All active sessions in this organisation were revoked. You will need to sign in again.');
 }
 return <div className="fp-security-settings">
  <header className="fp-security-heading"><div><span>ACCOUNT PROTECTION</span><h2>Security & active sessions</h2><p>Manage authenticator-based MFA and revoke access to devices you no longer use.</p></div><button type="button" onClick={()=>void refresh()} disabled={busy}>Refresh</button></header>
  {error&&<p className="fp-security-alert" role="alert">{error}</p>}{notice&&<p className="fp-security-notice" role="status">{notice}</p>}
  <section className="fp-security-card">
   <span className="fp-security-eyebrow">PASSWORD</span><h3>Change your password</h3><p>Use a unique password with at least 12 characters. Changing it signs out your other active sessions.</p>
   <form onSubmit={e=>{e.preventDefault();void changePassword();}}>
    <label>Current password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>
    <label>New password<input type="password" autoComplete="new-password" minLength={12} maxLength={1024} value={newPassword} onChange={e=>setNewPassword(e.target.value)} required/></label>
    <button disabled={busy}>Update password</button>
   </form>
  </section>
  <section className="fp-security-card">
   <div className="fp-security-card-heading"><div><span className="fp-security-eyebrow">MULTI-FACTOR AUTHENTICATION</span><h3>Authenticator app</h3><p>Use a TOTP authenticator such as 1Password, Microsoft Authenticator, Google Authenticator or another compatible app.</p></div><span className={status.enabled?'fp-security-state on':'fp-security-state'}>{status.enabled?'Enabled':'Not enabled'}</span></div>
   {!status.enabled&&!secret&&<form onSubmit={e=>{e.preventDefault();void beginEnrollment();}}><label>Confirm your password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label><button disabled={busy}>Set up authenticator</button></form>}
   {secret&&<div className="fp-security-enrol"><p>Enter this key manually in your authenticator app. Keep it private and do not share it.</p><code>{secret}</code><details><summary>Provisioning URI</summary><code>{uri}</code></details><form onSubmit={e=>{e.preventDefault();void confirmEnrollment();}}><label>Six-digit authenticator code<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,''))} required/></label><button disabled={busy}>Verify and enable MFA</button></form></div>}
   {status.enabled&&<><p className="fp-security-meta">{status.remainingBackupCodes} unused recovery codes remaining.</p><form onSubmit={e=>{e.preventDefault();void disableMfa();}}><label>Confirm password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label><label>Authenticator or unused recovery code<input value={code} onChange={e=>setCode(e.target.value.trim())} autoComplete="one-time-code" required/></label><button className="danger" disabled={busy}>Disable MFA</button></form></>}
   {backupCodes.length>0&&<div className="fp-security-backup"><h4>Save these recovery codes now</h4><p>Each code works once. They will not be shown again.</p><div>{backupCodes.map(value=><code key={value}>{value}</code>)}</div><button type="button" onClick={()=>{void navigator.clipboard?.writeText(backupCodes.join('\n'));}}>Copy recovery codes</button><button type="button" onClick={()=>setBackupCodes([])}>I have saved them</button></div>}
  </section>
  <section className="fp-security-card">
   <div className="fp-security-card-heading"><div><span className="fp-security-eyebrow">SIGNED-IN DEVICES</span><h3>Your sessions</h3><p>Revocation takes effect on the next API request for that session.</p></div><button type="button" className="secondary" disabled={busy} onClick={()=>void revokeOthers()}>Sign out other sessions</button></div>
   <div className="fp-security-sessions">{sessions.map(session=><article key={session.id}>
    <div><strong>{session.current?'This session':'Signed-in session'}</strong><span>{session.active?'Active':session.revokedAt?'Revoked':'Expired'} · Started {new Date(session.createdAt).toLocaleString()}</span><small>Expires {new Date(session.expiresAt).toLocaleString()}</small></div>
    {!session.current&&session.active&&<button type="button" className="danger" disabled={busy} onClick={()=>void revokeSession(session.id)}>Revoke</button>}
   </article>)}</div>
   <button type="button" className="secondary" disabled={busy} onClick={()=>void revokeOthers()}>Revoke all other sessions</button>
  </section>
  {isSuperAdmin&&<section className="fp-security-card fp-security-org"><span className="fp-security-eyebrow">ORGANISATION ADMINISTRATION</span><h3>Revoke all organisation sessions</h3><p>Immediately signs out all active users in this organisation, including this account. Use only during a security incident or account compromise.</p><button type="button" className="danger" disabled={busy} onClick={()=>void revokeOrganisation()}>Revoke every organisation session</button></section>}
 </div>;
}
