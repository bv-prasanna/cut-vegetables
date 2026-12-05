/** Validate CORS origins as origins, not arbitrary URLs. Production browser origins must be exact HTTPS origins. */
export function configuredOrigins(raw:string,production:boolean):string[]{
 const configured=raw.split(',').map(value=>value.trim()).filter(Boolean);
 if(configured.includes('*'))throw new Error('CORS wildcard origins are not permitted');
 if(production&&!configured.length)throw new Error('ALLOWED_ORIGINS must list exact HTTPS frontend origins in production');
 for(const value of configured){
  let parsed:URL;
  try{parsed=new URL(value);}catch{throw new Error('ALLOWED_ORIGINS entries must be valid exact origins');}
  if(parsed.origin!==value||parsed.username||parsed.password||parsed.pathname!=='/'||parsed.search||parsed.hash)
   throw new Error('ALLOWED_ORIGINS entries must be exact origins without paths, credentials, query or fragments');
  if(production&&parsed.protocol!=='https:')throw new Error('Production ALLOWED_ORIGINS entries must use HTTPS');
 }
 const origins=new Set(configured);
 if(!production){origins.add('http://127.0.0.1:5173');origins.add('http://localhost:5173');}
 return [...origins];
}
