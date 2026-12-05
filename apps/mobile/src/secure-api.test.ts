import {describe,it,expect,vi} from 'vitest';
import {validateApiBase,isSecureMobileRelease,screenPermissions,sizeDescription,nextQuantity,mobileStatusMessage,backend,isMfaChallenge} from './secure-api';
describe('secure mobile environment',()=>{
 it('requires an explicit API URL and HTTPS for public hosts',()=>{
  expect(()=>validateApiBase(undefined)).toThrow('EXPO_PUBLIC_API_URL');
  expect(()=>validateApiBase('http://example.com')).toThrow('HTTPS');
  expect(validateApiBase('https://freshprep-api.example.org/')).toBe('https://freshprep-api.example.org');
  expect(validateApiBase('http://10.0.2.2:3001')).toBe('http://10.0.2.2:3001');
  expect(()=>validateApiBase('https://user:pass@example.com')).toThrow();
 });
 it('does not select an unauthenticated demo by default',()=>{
  expect(isSecureMobileRelease()).toBe(process.env.EXPO_PUBLIC_ENABLE_DEMO!=='true');
 });
 it('never exposes production tasks from buyer role claims',()=>{
  const buyer=screenPermissions(['CUSTOMER_BUYER']);
  expect(buyer).toContain('Place Order');
  expect(buyer).toContain('Recurring');
  expect(buyer).not.toContain('Delivery');
  expect(buyer).not.toContain('Packing');
 });
 it('exposes support history only to customer and authorised support roles',()=>{
  expect(screenPermissions(['CUSTOMER_BUYER'])).toContain('Support');
  expect(screenPermissions(['CUSTOMER_VIEWER'])).toContain('Support');
  expect(screenPermissions(['ADMIN'])).toContain('Support');
  expect(screenPermissions(['SALES'])).toContain('Support');
  expect(screenPermissions(['DRIVER'])).not.toContain('Support');
 });
 it('exposes finance and invoice screens only to the appropriate account roles',()=>{
  expect(screenPermissions(['FINANCE'])).toContain('Finance');
  expect(screenPermissions(['FINANCE'])).not.toContain('Administration');
  expect(screenPermissions(['CUSTOMER_BUYER'])).toContain('Invoices');
  expect(screenPermissions(['CUSTOMER_VIEWER'])).toContain('Invoices');
  expect(screenPermissions(['CUSTOMER_BUYER'])).toContain('Wallet');
  expect(screenPermissions(['CUSTOMER_VIEWER'])).toContain('Wallet');
  expect(screenPermissions(['CUSTOMER_BUYER'])).toContain('Refunds');
  expect(screenPermissions(['CUSTOMER_VIEWER'])).toContain('Refunds');
  expect(screenPermissions(['DRIVER'])).not.toContain('Refunds');
  expect(screenPermissions(['DRIVER'])).not.toContain('Finance');
  expect(screenPermissions(['DRIVER'])).not.toContain('Wallet');
 });
 it('provides a notification inbox to customer, finance and delivery roles',()=>{
  expect(screenPermissions(['CUSTOMER_BUYER'])).toContain('Notifications');
  expect(screenPermissions(['FINANCE'])).toContain('Notifications');
  expect(screenPermissions(['DRIVER'])).toContain('Notifications');
 });
 it('restricts cutting, packing and driver menus to verified role claims',()=>{
  expect(screenPermissions(['OPERATOR'])).toContain('Cutting');
  expect(screenPermissions(['PACKER'])).toContain('Packing');
  expect(screenPermissions(['DRIVER'])).toContain('Delivery');
  expect(screenPermissions(['DRIVER'])).not.toContain('Place Order');
  expect(screenPermissions(['DRIVER'])).not.toContain('Recurring');
 });
 it('returns minimum-safe quantities and client-safe status messages',()=>{
  expect(nextQuantity(0,500,250,1)).toBe(500);
  expect(nextQuantity(500,500,250,-1)).toBe(0);
  expect(nextQuantity(750,500,250,-1)).toBe(500);
  expect(mobileStatusMessage(401,'/auth/login','Invalid credentials')).toContain('password');
  expect(mobileStatusMessage(401,'/v1/me','Invalid credentials')).toContain('Session expired');
  expect(mobileStatusMessage(500,'/v1/orders','relation "users" missing')).not.toContain('relation');
  expect(mobileStatusMessage(422,'/v1/orders','Slot full')).toBe('Slot full');
 });
 it('formats a product size with correct unit',()=>{
  expect(sizeDescription({id:'a',sku:'POTATO',vegetable:'Potato',preparation:'DICED',size_kind:'numeric',size_number:'10',size_unit:'mm',size_label:null,image_url:'',price_paise_per_kg:4500,minimum_grams:500,increment_grams:250})).toBe('10 mm');
 });
});


describe('mobile MFA challenge contract',()=>{
 it('accepts only well-formed short-lived MFA challenges',()=>{
  expect(isMfaChallenge({mfaRequired:true,challengeToken:'x'.repeat(43),expiresInSeconds:300})).toBe(true);
  expect(isMfaChallenge({mfaRequired:true,challengeToken:'short',expiresInSeconds:300})).toBe(false);
  expect(isMfaChallenge({mfaRequired:true,challengeToken:'x'.repeat(43),expiresInSeconds:301})).toBe(false);
  expect(isMfaChallenge({mfaRequired:false,challengeToken:'x'.repeat(43),expiresInSeconds:300})).toBe(false);
  expect(isMfaChallenge(null)).toBe(false);
 });
 it('provides a safe message for an invalid or expired MFA code',()=>{
  expect(mobileStatusMessage(401,'/auth/mfa/verify','Invalid MFA code')).toContain('Authenticator or recovery code');
 });
});

describe('secure mobile backend transport and error boundaries',()=>{
 it('returns typed JSON from a successful response',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({id:'order-1'}),{status:200,headers:{'Content-Type':'application/json'}})));
  await expect(backend<{id:string}>('https://api.example.test','/v1/orders','jwt')).resolves.toEqual({id:'order-1'});
  expect(fetch).toHaveBeenCalledWith('https://api.example.test/v1/orders',expect.objectContaining({
   method:'GET',headers:{Authorization:'Bearer jwt'},body:undefined
  }));
  vi.unstubAllGlobals();
 });
 it('sends JSON content type and serialized body only when data is supplied',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({ok:true}),{status:200})));
  await backend('https://api.example.test','/v1/orders','jwt','POST',{quantity:500});
  expect(fetch).toHaveBeenCalledWith('https://api.example.test/v1/orders',expect.objectContaining({
   method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer jwt'},body:'{"quantity":500}'
  }));
  vi.unstubAllGlobals();
 });
 it('converts network failures into safe retry guidance',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('socket ECONNREFUSED')));
  await expect(backend('https://api.example.test','/v1/orders')).rejects.toMatchObject({
   message:'Cannot reach FreshPrep. Check your network and retry.',status:0
  });
  vi.unstubAllGlobals();
 });
 it('maps server errors without exposing internal details',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:'relation users does not exist'}),{status:500})));
  await expect(backend('https://api.example.test','/v1/orders')).rejects.toMatchObject({
   message:'FreshPrep is temporarily unavailable. Please retry shortly.',status:500
  });
  vi.unstubAllGlobals();
 });
 it('handles malformed successful responses as a gateway error',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('not-json',{status:200})));
  await expect(backend('https://api.example.test','/v1/orders')).rejects.toMatchObject({
   message:'Unexpected response. Please retry.',status:502
  });
  vi.unstubAllGlobals();
 });
 it('uses generic retry guidance for malformed error payloads',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('not-json',{status:403})));
  await expect(backend('https://api.example.test','/v1/orders')).rejects.toMatchObject({
   message:'Your account does not have permission to perform this action.',status:403
  });
  vi.unstubAllGlobals();
 });
});
