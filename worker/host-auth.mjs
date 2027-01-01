// Creation is fail-closed. The host key is a Worker secret, never room state.
export async function validHostKey(candidate,secret){
  if(typeof candidate!=='string'||typeof secret!=='string'||secret.length<20||candidate.length!==secret.length||candidate.length>128)return false;
  const enc=new TextEncoder(),[a,b]=await Promise.all([candidate,secret].map(x=>crypto.subtle.digest('SHA-256',enc.encode(x))));
  const x=new Uint8Array(a),y=new Uint8Array(b);let diff=0;
  for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
  return diff===0;
}
