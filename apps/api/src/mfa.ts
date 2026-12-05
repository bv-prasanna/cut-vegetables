import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const base32Encode=(input:Buffer):string=>{
 let bits=0,value=0,out='';
 for(const byte of input){value=(value<<8)|byte;bits+=8;while(bits>=5){out+=alphabet[(value>>>(bits-5))&31];bits-=5;}}
 if(bits>0)out+=alphabet[(value<<(5-bits))&31];
 return out;
};
const base32Decode=(input:string):Buffer=>{
 let bits=0,value=0;const bytes:number[]=[];
 for(const char of input.toUpperCase().replace(/=+$/,'')){
  const index=alphabet.indexOf(char);if(index<0)throw new Error('Invalid base32 secret');
  value=(value<<5)|index;bits+=5;
  if(bits>=8){bytes.push((value>>>(bits-8))&255);bits-=8;}
 }
 return Buffer.from(bytes);
};
function encryptionKey(value:string|undefined):Buffer{
 if(!value||Buffer.byteLength(value,'utf8')<32)throw new Error('MFA_ENCRYPTION_KEY must contain at least 32 bytes');
 return createHash('sha256').update(value,'utf8').digest();
}
export function generateTotpSecret():string{return base32Encode(randomBytes(20));}
export function encryptTotpSecret(secret:string,key:string|undefined):string{
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',encryptionKey(key),iv);
 const encrypted=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
 return ['v1',iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join('.');
}
export function decryptTotpSecret(value:string,key:string|undefined,previousKey:string|undefined=process.env.MFA_ENCRYPTION_KEY_PREVIOUS):string{
 const [version,iv,tag,data]=value.split('.');
 if(version!=='v1'||!iv||!tag||!data)throw new Error('Invalid encrypted MFA secret');
 const ivBytes=Buffer.from(iv,'base64url'),tagBytes=Buffer.from(tag,'base64url'),ciphertext=Buffer.from(data,'base64url');
 if(ivBytes.length!==12||tagBytes.length!==16||ciphertext.length===0)throw new Error('Invalid encrypted MFA secret');
 const decryptWith=(candidate:string|undefined)=> {
  const decipher=createDecipheriv('aes-256-gcm',encryptionKey(candidate),ivBytes,{authTagLength:16});
  decipher.setAuthTag(tagBytes);
  return Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8');
 };
 try{return decryptWith(key);}
 catch(error){
  if(!previousKey||previousKey===key)throw error;
  return decryptWith(previousKey);
 }
}
export function totpAt(secret:string,at:Date=new Date()):{code:string;counter:number}{
 const counter=Math.floor(at.getTime()/30000);
 const moving=Buffer.alloc(8);moving.writeBigUInt64BE(BigInt(counter));
 const digest=createHmac('sha1',base32Decode(secret)).update(moving).digest();
 const offset=digest[digest.length-1]&15;
 const binary=((digest[offset]&127)<<24)|((digest[offset+1]&255)<<16)|((digest[offset+2]&255)<<8)|(digest[offset+3]&255);
 return {code:String(binary%1_000_000).padStart(6,'0'),counter};
}
export function verifyTotp(secret:string,code:string,at:Date=new Date(),lastCounter=-1):number|null{
 if(!/^\d{6}$/.test(code))return null;
 for(const offset of [0,-1,1]){
  const candidate=totpAt(secret,new Date(at.getTime()+offset*30000));
  const expected=Buffer.from(candidate.code),actual=Buffer.from(code);
  if(candidate.counter>lastCounter&&timingSafeEqual(expected,actual))return candidate.counter;
 }
 return null;
}
export function generateBackupCodes(count=10):{codes:string[];hashes:string[]}{
 const codes=Array.from({length:count},()=>randomBytes(8).toString('hex').toUpperCase());
 return {codes,hashes:codes.map(hashBackupCode)};
}
export function hashBackupCode(code:string):string{return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');}
export function consumeBackupCode(code:string,hashes:string[]):string[]|null{
 const candidate=Buffer.from(hashBackupCode(code));
 let index=-1;
 for(let i=0;i<hashes.length;i++){
  const expected=Buffer.from(hashes[i]);
  const equal=expected.length===candidate.length&&timingSafeEqual(expected,candidate);
  if(equal)index=i;
 }
 return index<0?null:hashes.filter((_,i)=>i!==index);
}
export function totpUri(secret:string,email:string,issuer='FreshPrep'):string{
 return 'otpauth://totp/'+encodeURIComponent(issuer+':'+email)+'?secret='+secret+'&issuer='+encodeURIComponent(issuer)+'&algorithm=SHA1&digits=6&period=30';
}
