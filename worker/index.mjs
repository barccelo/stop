import { DurableObject } from 'cloudflare:workers';
import {normalizeRoom,validateAnswers,reduceRoom,joinRoom} from './room-logic.mjs';
import {verifyHostToken,issueDeviceToken} from './host-auth.mjs';

const TTL=12*60*60*1000;
const codePattern=/^[A-HJ-NP-Z2-9]{8}$/;
const tokenPattern=/^[a-f0-9]{32}$/;
const clean=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const fail=m=>{throw new Error(m)};
function categories(v){
  if(!Array.isArray(v)||!v.length||v.length>20)fail('Elige de 1 a 20 categorías.');
  const cats=v.map(x=>clean(x,35));
  if(cats.some(x=>!x)||new Set(cats.map(x=>x.toLowerCase())).size!==cats.length)fail('Las categorías deben ser distintas y no estar vacías.');
  return cats;
}
function publicState(s){
  normalizeRoom(s);
  return {protocol:6,rev:s.rev,host:s.host,cats:s.cats,phase:s.phase,players:s.players.map(({id,name})=>({id,name})),round:s.round,letter:s.letter,nextLetter:s.nextLetter,stoppedBy:s.stoppedBy,scores:s.scores,scoreDetails:s.scoreDetails,reviewLocked:s.reviewLocked,reviewIndex:s.reviewIndex,ready:s.ready,links:s.links,history:s.history,expires:s.expires};
}
const answerKey=(round,id)=>'answer:'+round+':'+id;
function nextLetter(s){
  const used=new Set(s.history.map(r=>r.letter)),all='ABCDEFGHIJLMNOPRSTUV';
  const remaining=[...all].filter(l=>!used.has(l)),pool=remaining.length?remaining:[...all];
  return pool[crypto.getRandomValues(new Uint32Array(1))[0]%pool.length];
}
export class StopRoom extends DurableObject {
  constructor(ctx,env){super(ctx,env);this.room=undefined}
  async getRoom(){if(this.room===undefined){this.room=await this.ctx.storage.get('room')||null;if(this.room)normalizeRoom(this.room)}return this.room}
  async persist(s,extra={}){s.rev++;await this.ctx.storage.put({room:s,...extra});this.room=s}
  send(ws,o){try{ws.send(JSON.stringify(o))}catch{}}
  broadcastMessage(o){const msg=JSON.stringify(o);for(const ws of this.ctx.getWebSockets())if(ws.deserializeAttachment()?.id)try{ws.send(msg)}catch{}}
  broadcast(s){this.broadcastMessage({type:'state',state:publicState(s)})}
  async sendAnswers(ws,s){
    if(s.phase!=='review'||!s.ready.length)return;
    const entries=await this.ctx.storage.list({prefix:'answer:'+s.round+':'});
    for(const [key,data] of entries)this.send(ws,{type:'answers',round:s.round,id:key.split(':')[2],data});
  }
  async clearAnswers(round){
    const entries=await this.ctx.storage.list({prefix:'answer:'+round+':'});
    if(entries.size)await this.ctx.storage.delete([...entries.keys()]);
  }
  async activateHost(req){
    let body;try{body=await req.json()}catch{return Response.json({error:'Enlace inválido.'},{status:400})}
    const claim=await verifyHostToken(body?.token,this.env.HOST_ACCESS_SECRET,'enroll');
    if(!claim)return Response.json({error:'El enlace de activación no es válido o caducó.'},{status:403});
    const marker='used:'+claim.nonce;
    // The enrollment object is separate from all rooms. Consume once atomically.
    const accepted=await this.ctx.storage.transaction(async txn=>{
      if(await txn.get(marker))return false;
      await txn.put(marker,claim.exp);return true;
    });
    if(!accepted)return Response.json({error:'Este enlace ya se utilizó. Solicita otro.'},{status:409});
    return Response.json({deviceToken:await issueDeviceToken(this.env.HOST_ACCESS_SECRET)});
  }
  async fetch(req){
    if(new URL(req.url).pathname==='/host/activate')return this.activateHost(req);
    if(req.headers.get('Upgrade')?.toLowerCase()!=='websocket')return new Response('WebSocket requerido',{status:426});
    if(this.ctx.getWebSockets().length>=40)return new Response('Sala llena',{status:429});
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);server.serializeAttachment({id:null,last:0,protocol:1});return new Response(null,{status:101,webSocket:client});
  }
  async webSocketMessage(ws,raw){
    let a=ws.deserializeAttachment()||{};
    if(typeof raw!=='string'||raw.length>65536){ws.close(1009,'Mensaje demasiado grande');return}
    let m;try{m=JSON.parse(raw)}catch{ws.close(1003,'Mensaje inválido');return}
    if(!m||typeof m!=='object'||(!['answers','stop'].includes(m.type)&&raw.length>4096))return;
    const now=Date.now();
    // A small token bucket permits quick taps without dropping score updates.
    const tokens=Math.min(48,(a.tokens??48)+Math.max(0,now-(a.last||now))*0.024);
    if(tokens<1){this.send(ws,{type:'error',message:'Espera un momento.'});return}
    a.tokens=tokens-1;a.last=now;ws.serializeAttachment(a);
    try{
      // Check the private creation key before reading or writing room storage.
      if(!a.id&&m.type==='create'&&!await verifyHostToken(m.deviceToken,this.env.HOST_ACCESS_SECRET,'host'))fail('Este dispositivo no está activado como anfitrión.');
      let s=await this.getRoom();
      if(s&&s.expires<=now){await this.expire();s=null}
      if(!a.id){
        if(!['create','join','resumeConnection'].includes(m.type)||!tokenPattern.test(m.token||''))fail('Conexión inválida.');
        let p=s?.players.find(p=>p.token===m.token);
        if(m.type==='create'&&!s){
          const name=clean(m.name,24);if(!name)fail('Escribe tu nombre.');
          p={id:crypto.randomUUID(),token:m.token,name};
          s=normalizeRoom({rev:0,host:p.id,cats:categories(m.cats),players:[p],phase:'lobby',round:0,letter:'',nextLetter:'A',stoppedBy:'',scores:{},history:[],expires:now+TTL});
          await this.ctx.storage.setAlarm(s.expires);await this.persist(s);
        }else if(!s)fail('La sala no existe o caducó.');
        else if(!p&&m.type==='create')fail('Ese código ya está ocupado.');
        else if(!p&&m.type==='resumeConnection')fail('Tu sesión ya no está disponible.');
        else if(!p){
          const name=clean(m.name,24);if(!name)fail('Escribe tu nombre.');
          p={id:crypto.randomUUID(),name,token:m.token};s=joinRoom(s,p);await this.persist(s);
        }
        for(const other of this.ctx.getWebSockets())if(other!==ws&&other.deserializeAttachment()?.id===p.id){this.send(other,{type:'replaced'});other.close(1000,'Sesión reemplazada')}
        a.id=p.id;a.protocol=Number.isInteger(m.protocol)&&m.protocol>=2&&m.protocol<=6?m.protocol:1;ws.serializeAttachment(a);
        this.send(ws,{type:'welcome',id:p.id,state:publicState(s)});await this.sendAnswers(ws,s);this.broadcast(s);return;
      }
      if(!s||!s.players.some(p=>p.id===a.id))fail('La sala está cerrada.');
      const id=a.id,host=s.host===id;
      if(m.type==='close'){if(!host)fail('Solo el anfitrión puede cerrar.');await this.expire();return}
      if(m.type==='leave'){
        if(host){await this.expire();return}
        s=structuredClone(s);s.players=s.players.filter(p=>p.id!==id);delete s.scores[id];delete s.scoreDetails[id];
        s.ready=s.ready.filter(x=>x!==id);s.links=s.links.filter(l=>l.a!==id&&l.b!==id);
        await this.persist(s);await this.ctx.storage.delete(answerKey(s.round,id));this.send(ws,{type:'left'});ws.close(1000,'Saliste');this.broadcast(s);return;
      }
      if(m.round!==s.round)fail('La ronda ha cambiado.');
      let extra={};
      if(m.type==='stop'&&!host){
        if(m.emptyCount!==0)fail('Solo el anfitrión puede hacer STOP con casillas vacías.');
        // Verify the submitted sheet at STOP time; do not store or broadcast it here.
        const data=validateAnswers(m.answers,s.cats.length);
        if(data.some(a=>!a.t&&!a.ink))fail('Solo el anfitrión puede hacer STOP con casillas vacías.');
      }
      if(m.type==='answers'){
        if(s.phase!=='review')fail('Aún no se pueden compartir respuestas.');
        const data=validateAnswers(m.data,s.cats.length),key=answerKey(s.round,id);
        const previous=await this.ctx.storage.get(key);
        if(previous&&JSON.stringify(previous)!==JSON.stringify(data))fail('Tus respuestas ya están compartidas. El anfitrión puede reanudar para editarlas.');
        if(previous){this.send(ws,{type:'answers',round:s.round,id,data:previous});this.broadcast(s);return}
        extra[key]=data;
      }
      if(m.type==='scoreDraft'){
        if(a.protocol<3||!Number.isSafeInteger(m.seq)||m.seq<1)fail('Puntuación parcial inválida.');
      }
      if((m.type==='score'&&a.protocol>=2)||m.type==='scoreDraft'){
        const data=await this.ctx.storage.get(answerKey(s.round,id));
        if(!data)fail('Primero comparte tus respuestas.');
        if(Array.isArray(m.scores)&&m.scores.some((v,i)=>v!==null&&v!==0&&!data[i]?.t&&!data[i]?.ink))fail('Las casillas vacías valen 0.');
      }
      if(m.type==='link'){
        if(!host)fail('Solo el anfitrión puede hacerlo.');
        const [x,y]=await Promise.all([this.ctx.storage.get(answerKey(s.round,m.a)),this.ctx.storage.get(answerKey(s.round,m.b))]);
        if(!x?.[m.c]||!y?.[m.c]||(!x[m.c].t&&!x[m.c].ink)||(!y[m.c].t&&!y[m.c].ink))fail('Solo puedes vincular respuestas no vacías.');
      }
      const previousPhase=s.phase;s=reduceRoom(s,id,m,a.protocol||1);
      if(m.type==='finish')s.nextLetter=nextLetter(s);
      await this.persist(s,extra);
      if(m.type==='scoreDraft')this.send(ws,{type:'scoreAck',round:s.round,seq:m.seq});
      if(m.type==='reviewNavigate')this.send(ws,{type:'reviewNavAck',round:s.round,seq:m.seq,index:s.reviewIndex});
      if(m.type==='answers')this.broadcastMessage({type:'answers',round:s.round,id,data:extra[answerKey(s.round,id)]});
      if((m.type==='resume'&&previousPhase==='review')||m.type==='finish')await this.clearAnswers(s.round);
      this.broadcast(s);
    }catch(e){
      this.send(ws,{type:m.type==='scoreDraft'?'scoreError':m.type==='reviewNavigate'?'reviewNavError':'error',seq:m.seq,round:m.round,message:e.message||'No se pudo completar la acción.'});
      if(!a.id)ws.close(1008,'No se pudo entrar')
    }
  }
  async expire(){
    for(const ws of this.ctx.getWebSockets()){this.send(ws,{type:'closed'});try{ws.close(1000,'Sala cerrada')}catch{}}
    await this.ctx.storage.deleteAll();await this.ctx.storage.deleteAlarm();this.room=null;
  }
  async alarm(){await this.expire()}
  webSocketClose(ws,code,reason){try{ws.close(code===1006?1000:code,reason)}catch{}}
  webSocketError(ws){try{ws.close(1011,'Error de conexión')}catch{}}
}
export default {async fetch(req,env){
  const url=new URL(req.url);
  if(url.pathname==='/health')return Response.json({ok:true,protocol:6});
  if(url.pathname==='/host/activate'){
    const origin=req.headers.get('Origin');
    if(origin!=='https://barccelo.github.io')return new Response('Origen no permitido',{status:403});
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Cache-Control':'no-store','Vary':'Origin'};
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
    if(req.method!=='POST'||!req.headers.get('Content-Type')?.toLowerCase().startsWith('application/json'))return new Response('Solicitud inválida',{status:400,headers});
    if(Number(req.headers.get('Content-Length')||0)>2048)return new Response('Solicitud demasiado grande',{status:413,headers});
    const raw=await req.text();if(raw.length>2048)return new Response('Solicitud demasiado grande',{status:413,headers});
    let body;try{body=JSON.parse(raw)}catch{return new Response('Solicitud inválida',{status:400,headers})}
    // Reject invalid signatures before touching persistent storage.
    if(!await verifyHostToken(body?.token,env.HOST_ACCESS_SECRET,'enroll'))return Response.json({error:'El enlace de activación no es válido o caducó.'},{status:403,headers});
    const result=await env.ROOMS.get(env.ROOMS.idFromName('host-enrollment-v1')).fetch(new Request(req.url,{method:'POST',headers:{'Content-Type':'application/json'},body:raw}));
    return new Response(result.body,{status:result.status,headers:{...headers,'Content-Type':'application/json'}});
  }
  const code=url.pathname.match(/^\/room\/([A-Z2-9]{8})$/)?.[1];
  if(!code||!codePattern.test(code)||req.headers.get('Upgrade')?.toLowerCase()!=='websocket')return new Response('STOP · Salas',{status:404});
  if(req.headers.get('Origin')!=='https://barccelo.github.io')return new Response('Origen no permitido',{status:403});
  return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(req);
}};
