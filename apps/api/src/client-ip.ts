import {isIP} from 'node:net';

type NodeRequestEnvironment={incoming?:{socket?:{remoteAddress?:string}}};

function normaliseIp(value:string|undefined):string|null {
 if(!value)return null;
 const ip=value.trim().replace(/^\[|\]$/g,'');
 if(isIP(ip)===0)return null;
 return ip.startsWith('::ffff:')&&isIP(ip.slice(7))===4?ip.slice(7):ip;
}

/**
 * Resolve the peer address without trusting client-supplied forwarding headers.
 * TRUSTED_PROXY_IPS is an exact comma-separated allow-list. Trusted proxies must
 * append the address they observed; the chain is walked right-to-left.
 */
export function resolveClientIp(environment:unknown,forwardedFor:string|undefined,trustedProxyIps:string):string|null {
 const nodeEnv=environment as NodeRequestEnvironment|undefined;
 const remote=normaliseIp(nodeEnv?.incoming?.socket?.remoteAddress);
 if(!remote)return null;
 const trusted=new Set(trustedProxyIps.split(',').map(value=>normaliseIp(value)).filter((value):value is string=>Boolean(value)));
 if(!trusted.has(remote))return remote;
 if(!forwardedFor?.trim())return remote;
 const chain=forwardedFor.split(',').map(value=>normaliseIp(value));
 if(chain.some(value=>!value))return remote;
 const addresses=[...(chain as string[]),remote];
 for(let index=addresses.length-1;index>=0;index--){
  const address=addresses[index];
  if(!trusted.has(address))return address;
 }
 return remote;
}
