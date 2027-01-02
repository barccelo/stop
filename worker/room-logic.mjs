export const MAX_PLAYERS=20,MAX_ROUNDS=30;
export const letterOK=l=>typeof l==='string'&&/^[A-ZÑ]$/.test(l);
const fail=m=>{throw new Error(m)};
export function normalizeRoom(s){
  s.nextLetter??='A';s.ready??=[];s.scoreDetails??={};s.links??=[];s.reviewLocked??=false;s.reviewIndex??=0;return s;
}
export function joinRoom(original,player){
  const s=normalizeRoom(structuredClone(original));
  if(s.phase==='review')fail('Espera a la siguiente ronda para entrar.');
  if(s.players.length>=MAX_PLAYERS)fail('La sala está llena.');
  s.players.push(player);
  return s; // joining never chooses or changes a letter
}
export function validateAnswers(data,count){
  if(!Array.isArray(data)||data.length!==count)fail('Las respuestas no corresponden a las categorías.');
  return data.map(a=>{
    if(!a||typeof a.t!=='string'||a.t.length>100||typeof a.ink!=='string'||!/^(?:[A-Za-z0-9_-]{4})*(?:\.(?:[A-Za-z0-9_-]{4})+)*$/.test(a.ink))fail('Respuesta no válida.');
    const lines=a.ink?a.ink.split('.'):[],points=lines.reduce((n,l)=>n+l.length/4,0);
    if(points>160||lines.length>80||!Number.isFinite(a.w)||!Number.isFinite(a.h)||a.w<1||a.h<1||a.w>10000||a.h>10000)fail('El dibujo excede el límite.');
    return {t:a.t.replace(/[\u0000-\u001f\u007f]/g,' ').trim(),w:Math.round(a.w),h:Math.round(a.h),ink:a.ink};
  });
}
export function reduceRoom(original,id,m,protocol=2){
  const s=normalizeRoom(structuredClone(original)),host=s.host===id;
  if(!s.players.some(p=>p.id===id))fail('La sesión ya no está en la sala.');
  if(m.round!==s.round)fail('La ronda ha cambiado.');
  if(!['stop','score','scoreDraft','answers'].includes(m.type)&&!host)fail('Solo el anfitrión puede hacerlo.');
  switch(m.type){
    case 'nextLetter':
      if(!['lobby','between'].includes(s.phase)||!letterOK(m.letter))fail('No se puede elegir esa letra.');
      s.nextLetter=m.letter;break;
    case 'start':
      if(!['lobby','between'].includes(s.phase)||s.round>=MAX_ROUNDS)fail('No se puede iniciar otra ronda.');
      if(!letterOK(m.letter))fail('Elige una letra.');
      s.letter=m.letter;s.round++;s.phase='playing';s.stoppedBy='';s.scores={};s.scoreDetails={};s.ready=[];s.links=[];s.reviewLocked=false;s.reviewIndex=0;break;
    case 'changeLetter':
      if(!['playing','paused'].includes(s.phase)||!letterOK(m.letter))fail('Pausa o termina la revisión antes de cambiar la letra.');
      s.letter=m.letter;s.stoppedBy='';break; // same round and all prior scores retained
    case 'pause':case 'stop':
      if(m.type==='stop'&&!host&&m.emptyCount!==0)fail('Solo el anfitrión puede hacer STOP con casillas vacías. Actualiza Stop si es necesario.');
      if(m.type==='stop'&&m.emptyCount!==undefined&&(!Number.isInteger(m.emptyCount)||m.emptyCount<0||m.emptyCount>s.cats.length))fail('Cantidad de casillas inválida.');
      if(s.phase!=='playing')fail('La ronda no está en juego.');
      s.phase='paused';s.stoppedBy=m.type==='stop'?id:'';break;
    case 'resume':
      if(!['paused','review'].includes(s.phase))fail('La ronda no está pausada.');
      s.phase='playing';s.stoppedBy='';s.scores={};s.scoreDetails={};s.ready=[];s.links=[];s.reviewLocked=false;s.reviewIndex=0;break;
    case 'review':
      if(s.phase!=='paused')fail('Primero pausa la ronda.');
      s.phase='review';s.reviewLocked=protocol>=6;s.reviewIndex=0;break;
    case 'reviewLock':
      if(s.phase!=='review'||protocol<6||typeof m.locked!=='boolean'||!Number.isInteger(m.index)||m.index<0||m.index>=s.cats.length)fail('Control de revisión inválido.');
      s.reviewLocked=m.locked;if(m.locked)s.reviewIndex=m.index;break;
    case 'reviewNavigate':
      if(s.phase!=='review'||protocol<6||!s.reviewLocked||!Number.isInteger(m.index)||m.index<0||m.index>=s.cats.length)fail('Navegación de revisión inválida.');
      s.reviewIndex=m.index;break;
    case 'answers':
      if(s.phase!=='review')fail('Aún no se pueden compartir respuestas.');
      if(!s.ready.includes(id))s.ready.push(id);
      break;
    case 'scoreDraft':{
      if(s.phase!=='review'||protocol<3)fail('La puntuación en vivo no está disponible.');
      if(!s.ready.includes(id))fail('Primero comparte tus respuestas.');
      if(!Array.isArray(m.scores)||m.scores.length!==s.cats.length||m.scores.some(x=>x!==null&&![0,50,100].includes(x)))fail('Puntuación parcial inválida.');
      s.scoreDetails[id]=[...m.scores];
      if(m.scores.every(x=>x!==null))s.scores[id]=m.scores.reduce((a,b)=>a+b,0);
      else delete s.scores[id];
      break;
    }
    case 'score':
      if(s.phase!=='review')fail('Aún no se puede puntuar.');
      if(protocol>=2&&!s.ready.includes(id))fail('Primero comparte tus respuestas.');
      if(!Array.isArray(m.scores)||m.scores.length!==s.cats.length||m.scores.some(x=>![0,50,100].includes(x)))fail('Puntúa todas las categorías.');
      s.scores[id]=m.scores.reduce((a,b)=>a+b,0);s.scoreDetails[id]=[...m.scores];break;
    case 'link':{
      if(s.phase!=='review'||!Number.isInteger(m.c)||m.c<0||m.c>=s.cats.length||m.a===m.b||!s.ready.includes(m.a)||!s.ready.includes(m.b))fail('No se pueden vincular esas respuestas.');
      if(s.links.length>=400)fail('Demasiadas agrupaciones.');
      if(!s.links.some(l=>l.c===m.c&&((l.a===m.a&&l.b===m.b)||(l.a===m.b&&l.b===m.a))))s.links.push({c:m.c,a:m.a,b:m.b});
      break;
    }
    case 'clearLinks':
      if(s.phase!=='review'||!Number.isInteger(m.c)||m.c<0||m.c>=s.cats.length)fail('Categoría inválida.');
      s.links=s.links.filter(l=>l.c!==m.c);break;
    case 'finish':
      if(s.phase!=='review')fail('Abre primero la revisión.');
      if(!s.players.every(p=>Object.hasOwn(s.scores,p.id))&&m.force!==true)fail('Todavía faltan puntuaciones.');
      s.history.push({round:s.round,letter:s.letter,results:s.players.map(p=>({id:p.id,name:p.name,total:s.scores[p.id]??(s.scoreDetails[p.id]||[]).reduce((a,v)=>a+(v??0),0),submitted:Object.hasOwn(s.scores,p.id)}))});
      s.phase='between';s.ready=[];s.links=[];s.scoreDetails={};s.reviewLocked=false;s.reviewIndex=0;break;
    default:fail('Acción no reconocida.');
  }return s;
}
