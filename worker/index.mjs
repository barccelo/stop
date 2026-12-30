import { DurableObject } from 'cloudflare:workers';

const TTL=12*60*60*1000, MAX_PLAYERS=20, MAX_ROUNDS=30;
const codePattern=/^[A-HJ-NP-Z2-9]{8}$/;
const tokenPattern=/^[a-f0-9]{32}$/;
const clean=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const fail=m=>{throw new Error(m)};
const isHost=(s,id)=>s.host===id;
function categories(v){
  if(!Array.isArray(v)||!v.length||v.length>20)fail('Elige de 1 a 20 categorías.');
  const cats=v.map(x=>clean(x,35));
  if(cats.some(x=>!x)||new Set(cats.map(x=>x.toLowerCase())).size!==cats.length)fail('Las categorías deben ser distintas y no estar vacías.');
  return cats;
}
function publicState(s){
  return {rev:s.rev,host:s.host,cats:s.cats,phase:s.phase,players:s.players.map(({id,name})=>({id,name})),round:s.round,letter:s.letter,stoppedBy:s.stoppedBy,scores:s.scores,history:s.history,expires:s.expires};
}
export class StopRoom extends DurableObject {
  constructor(ctx,env){super(ctx,env);this.room=undefined}
  async getRoom(){if(this.room===undefined)this.room=await this.ctx.storage.get('room')||null;return this.room}
  async persist(s){s.rev++;await this.ctx.storage.put('room',s);this.room=s}
  send(ws,o){try{ws.send(JSON.stringify(o))}catch{}}
  broadcast(s){const msg=JSON.stringify({type:'state',state:publicState(s)});for(const ws of this.ctx.getWebSockets()){if(ws.deserializeAttachment()?.id)try{ws.send(msg)}catch{}}}
  async fetch(req){
    if(req.headers.get('Upgrade')?.toLowerCase()!=='websocket')return new Response('WebSocket requerido',{status:426});
    if(this.ctx.getWebSockets().length>=40)return new Response('Sala llena',{status:429});
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);server.serializeAttachment({id:null,last:0});return new Response(null,{status:101,webSocket:client});
  }
  async webSocketMessage(ws,raw){
    let a=ws.deserializeAttachment()||{};
    if(typeof raw!=='string'||raw.length>4096){ws.close(1009,'Mensaje demasiado grande');return}
    const now=Date.now();if(a.last&&now-a.last<100){this.send(ws,{type:'error',message:'Espera un momento.'});return}a.last=now;ws.serializeAttachment(a);
    let m;try{m=JSON.parse(raw)}catch{ws.close(1003,'Mensaje inválido');return}
    if(!m||typeof m!=='object')return;
    try {
      let s=await this.getRoom();
      if(s&&s.expires<=now){await this.expire();s=null}
      if(!a.id){
        if(!['create','join','resumeConnection'].includes(m.type)||!tokenPattern.test(m.token||''))fail('Conexión inválida.');
        let p=s?.players.find(p=>p.token===m.token);
        if(m.type==='create'&&!s){const name=clean(m.name,24);if(!name)fail('Escribe tu nombre.');p={id:crypto.randomUUID(),token:m.token,name};s={rev:0,host:p.id,cats:categories(m.cats),players:[p],phase:'lobby',round:0,letter:'',stoppedBy:'',scores:{},history:[],expires:now+TTL};await this.ctx.storage.setAlarm(s.expires);await this.persist(s)}
        else if(!s)fail('La sala no existe o caducó.');
        else if(!p&&m.type==='create')fail('Ese código ya está ocupado.');
        else if(!p&&m.type==='resumeConnection')fail('Tu sesión ya no está disponible.');
        else if(!p){if(s.phase!=='lobby'&&s.phase!=='between')fail('Espera a que termine esta ronda para entrar.');if(s.players.length>=MAX_PLAYERS)fail('La sala está llena.');const name=clean(m.name,24);if(!name)fail('Escribe tu nombre.');p={id:crypto.randomUUID(),name,token:m.token};s=structuredClone(s);s.players.push(p);await this.persist(s)}
        for(const other of this.ctx.getWebSockets()){if(other!==ws&&other.deserializeAttachment()?.id===p.id){this.send(other,{type:'replaced'});other.close(1000,'Sesión reemplazada')}}
        a.id=p.id;ws.serializeAttachment(a);this.send(ws,{type:'welcome',id:p.id,state:publicState(s)});this.broadcast(s);return;
      }
      if(!s||!s.players.some(p=>p.id===a.id))fail('La sala está cerrada.');
      const id=a.id,host=isHost(s,id);
      if(m.type==='close'){if(!host)fail('Solo el anfitrión puede cerrar.');await this.expire();return}
      if(m.type==='leave'){
        if(host){await this.expire();return}
        // Keep completed results, but remove from the current roster.
        s=structuredClone(s);s.players=s.players.filter(p=>p.id!==id);delete s.scores[id];await this.persist(s);this.send(ws,{type:'left'});ws.close(1000,'Saliste');this.broadcast(s);return;
      }
      if(m.round!==s.round)fail('La ronda ha cambiado.');
      if(!['stop','score'].includes(m.type)&&!host)fail('Solo el anfitrión puede hacerlo.');
      s=structuredClone(s);
      switch(m.type){
        case 'start':
          if(!['lobby','between'].includes(s.phase)||s.round>=MAX_ROUNDS)fail('No se puede iniciar otra ronda.');
          if(!/^[A-ZÑ]$/.test(m.letter||''))fail('Elige una letra.');
          s.letter=m.letter;s.round++;s.phase='playing';s.stoppedBy='';s.scores={};break;
        case 'pause':
        case 'stop':
          if(s.phase!=='playing')fail('La ronda no está en juego.');s.phase='paused';s.stoppedBy=m.type==='stop'?id:'';break;
        case 'resume':
          if(!['paused','review'].includes(s.phase))fail('La ronda no está pausada.');s.phase='playing';s.stoppedBy='';s.scores={};break;
        case 'review':
          if(s.phase!=='paused')fail('Primero pausa la ronda.');s.phase='review';break;
        case 'score':
          if(s.phase!=='review')fail('Aún no se puede puntuar.');
          if(!Array.isArray(m.scores)||m.scores.length!==s.cats.length||m.scores.some(x=>![0,50,100].includes(x)))fail('Puntúa todas las categorías.');
          s.scores[id]=m.scores.reduce((x,y)=>x+y,0);break;
        case 'finish':
          if(s.phase!=='review')fail('Abre primero la revisión.');
          if(!s.players.every(p=>Object.hasOwn(s.scores,p.id))&&m.force!==true)fail('Todavía faltan puntuaciones.');
          s.history.push({round:s.round,letter:s.letter,results:s.players.map(p=>({id:p.id,name:p.name,total:s.scores[p.id]??0,submitted:Object.hasOwn(s.scores,p.id)}))});s.phase='between';break;
        default: fail('Acción no reconocida.');
      }
      await this.persist(s);this.broadcast(s);
    }catch(e){this.send(ws,{type:'error',message:e.message||'No se pudo completar la acción.'});if(!a.id)ws.close(1008,'No se pudo entrar')}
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
  if(url.pathname==='/health')return Response.json({ok:true,protocol:1});
  const code=url.pathname.match(/^\/room\/([A-Z2-9]{8})$/)?.[1];
  if(!code||!codePattern.test(code)||req.headers.get('Upgrade')?.toLowerCase()!=='websocket')return new Response('STOP · Salas',{status:404});
  if(req.headers.get('Origin')!=='https://barccelo.github.io')return new Response('Origen no permitido',{status:403});
  return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(req);
}};
