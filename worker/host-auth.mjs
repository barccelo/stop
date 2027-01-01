// Signed, single-use enrollment links issue a persistent browser/app capability.
// Neither the Worker secret nor a host capability is placed in room invitations.
const enc=new TextEncoder(),dec=new TextDecoder();
const b64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
async function key(secret){
  if(typeof secret!=='string'||secret.length<32)throw Error('Host access is not configured');
  return crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
export async function signHostToken(payload,secret){
  const body=b64(enc.encode(JSON.stringify(payload))),message='stop-host-v1.'+body;
  return body+'.'+b64(await crypto.subtle.sign('HMAC',await key(secret),enc.encode(message)));
}
export async function verifyHostToken(token,secret,purpose,now=Date.now()){
  try{
    if(typeof token!=='string'||token.length>1024||!/^[-A-Za-z0-9_]+\.[-A-Za-z0-9_]+$/.test(token))return null;
    const [body,sig]=token.split('.'),bytes=unb64(sig);if(bytes.length!==32)return null;
    if(!await crypto.subtle.verify('HMAC',await key(secret),bytes,enc.encode('stop-host-v1.'+body)))return null;
    const p=JSON.parse(dec.decode(unb64(body)));
    if(p.v!==1||p.p!==purpose)return null;
    if(purpose==='enroll'&&(!/^[a-f0-9]{32}$/.test(p.nonce||'')||!Number.isSafeInteger(p.exp)||p.exp<=now||!['web','games','test'].includes(p.target)))return null;
    if(purpose==='host'&&(!/^[0-9a-f-]{36}$/.test(p.id||'')||!Number.isSafeInteger(p.iat)||p.iat>now+60000))return null;
    return p;
  }catch{return null}
}
export async function issueDeviceToken(secret){
  return signHostToken({v:1,p:'host',id:crypto.randomUUID(),iat:Date.now()},secret);
}
