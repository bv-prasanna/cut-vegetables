import {describe,it,expect} from 'vitest';
import {actionEmailHtml,actionUrl,emailDeliveryConfigured} from './transactional-email.js';
describe('transactional email security',()=>{
 it('fails closed when provider configuration is missing',()=>{expect(emailDeliveryConfigured({} as NodeJS.ProcessEnv)).toBe(false);expect(emailDeliveryConfigured({RESEND_API_KEY:'test',EMAIL_FROM:'FreshPrep <no-reply@example.com>',PUBLIC_APP_URL:'https://app.example.com'} as NodeJS.ProcessEnv)).toBe(true);});
 it('requires HTTPS in production and rejects URL credentials',()=>{expect(()=>actionUrl('/reset-password','abc',{PUBLIC_APP_URL:'http://app.example.com',NODE_ENV:'production'} as NodeJS.ProcessEnv)).toThrow('HTTPS');expect(()=>actionUrl('/reset-password','abc',{PUBLIC_APP_URL:'https://user:pass@app.example.com',NODE_ENV:'production'} as NodeJS.ProcessEnv)).toThrow('credentials');});
 it('escapes HTML and encodes one-time tokens',()=>{expect(actionUrl('/reset-password','a_b-c',{PUBLIC_APP_URL:'https://app.example.com',NODE_ENV:'test'} as NodeJS.ProcessEnv)).toBe('https://app.example.com/reset-password?token=a_b-c');expect(actionEmailHtml('<script>','a & b','https://app.example.com')).toContain('&lt;script&gt;');});
});
