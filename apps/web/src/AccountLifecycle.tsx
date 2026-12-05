import React,{useState} from 'react';
import {apiRequest} from './api-errors';
type Mode='reset-request'|'reset-complete'|'invitation-accept';
type Props={base:string;mode:Mode;token:string;onBack:()=>void};
export default function AccountLifecycle({base,mode,token,onBack}:Props){
 const[email,setEmail]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState('');
 const[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const title=mode==='reset-request'?'Reset your password':mode==='reset-complete'?'Choose a new password':'Accept your FreshPrep invitation';
 async function submit(e:React.FormEvent){
  e.preventDefault();setBusy(true);setError('');setMessage('');
  try{
   if(mode==='reset-request'){
    const result=await apiRequest<{message:string}>(base,'/auth/password-reset/request',{method:'POST',payload:{email:email.trim()}});
    setMessage(result.message);
   }else{
    if(!token){setError('This link is missing its security token. Open the complete link from your email.');return;}
    if(mode==='reset-complete'&&password.length<12){setError('Use a password with at least 12 characters.');return;}
    if(mode==='invitation-accept'&&password.length>0&&password.length<12){setError('Use at least 12 characters, or leave the password blank if you already have a FreshPrep account.');return;}
    if(password!==confirm&&(mode==='reset-complete'||password.length>0)){setError('The passwords do not match.');return;}
    if(mode==='reset-complete'){
     const result=await apiRequest<{message:string}>(base,'/auth/password-reset/complete',{method:'POST',payload:{token,newPassword:password}});
     setMessage(result.message);
    }else{
     const result=await apiRequest<{message:string}>(base,'/auth/invitations/accept',{method:'POST',payload:{token,...(password?{password}:{})}});
     setMessage(result.message);
    }
    setPassword('');setConfirm('');
   }
  }catch(e){setError(e instanceof Error?e.message:'We could not complete this request. Please try again.');}
  finally{setBusy(false);}
 }
 return <form className="fp-login-form fp-account-lifecycle" onSubmit={e=>void submit(e)}>
  <h2>{title}</h2>
  {mode==='reset-request'?<><p>Enter your account email. If an active account matches, we will send a one-time link that expires in 30 minutes.</p><label>Email address<input type="email" required maxLength={254} autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)}/></label></>:
   mode==='reset-complete'?<><p>Choose a new password. This link can be used once and expires after 30 minutes.</p><label>New password<input type="password" required minLength={12} maxLength={1024} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><label>Confirm new password<input type="password" required minLength={12} maxLength={1024} autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)}/></label></>:
   <><p>Accept the invitation to join your organisation. New accounts must create a password. Existing users can leave it blank and keep their current password.</p><label>Password (new accounts only)<input type="password" minLength={12} maxLength={1024} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><label>Confirm password<input type="password" minLength={12} maxLength={1024} required={password.length>0} autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)}/></label></>}
  {error&&<p role="alert" className="fp-error">{error}</p>}
  {message&&<p role="status" className="fp-notice">{message}</p>}
  {!message&&<button type="submit" disabled={busy||((mode!=='reset-request')&&!token)}>{busy?'Please wait…':mode==='reset-request'?'Send reset link →':mode==='reset-complete'?'Reset password →':'Accept invitation →'}</button>}
  <button type="button" className="fp-account-back" disabled={busy} onClick={onBack}>Back to sign in</button>
 </form>;
}
