type EmailMessage={to:string;subject:string;text:string;html:string};
export function emailDeliveryConfigured(env:NodeJS.ProcessEnv=process.env):boolean{return Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM&&env.PUBLIC_APP_URL);}
export function actionUrl(path:string,token:string,env:NodeJS.ProcessEnv=process.env):string{
 if(!env.PUBLIC_APP_URL)throw new Error('PUBLIC_APP_URL is required');
 const base=new URL(env.PUBLIC_APP_URL);
 if(env.NODE_ENV==='production'&&base.protocol!=='https:')throw new Error('PUBLIC_APP_URL must use HTTPS in production');
 if(base.username||base.password||base.search||base.hash)throw new Error('PUBLIC_APP_URL must not contain credentials, query, or fragment');
 const url=new URL(path,base.toString().replace(/\/+$/,'')+'/');url.searchParams.set('token',token);return url.toString();
}
const escapeHtml=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]??c));
export async function sendTransactionalEmail(message:EmailMessage,env:NodeJS.ProcessEnv=process.env):Promise<boolean>{
 if(!emailDeliveryConfigured(env))return false;
 if(/[\r\n]/.test(env.EMAIL_FROM!)||env.EMAIL_FROM!.length>254)throw new Error('EMAIL_FROM is invalid');
 const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:env.EMAIL_FROM,to:[message.to],subject:message.subject,text:message.text,html:message.html}),signal:AbortSignal.timeout(10_000)});
 return response.ok;
}
export function actionEmailHtml(title:string,body:string,url:string):string{return '<!doctype html><html><body><main style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px"><h1>'+escapeHtml(title)+'</h1><p>'+escapeHtml(body)+'</p><p><a href="'+escapeHtml(url)+'">Continue securely</a></p><p>If you did not request this, ignore this email.</p></main></body></html>';}
