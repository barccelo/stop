import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../room-core.js';
import {signHostToken,verifyHostToken,issueDeviceToken} from '../worker/host-auth.mjs';
import {joinRoom,reduceRoom,validateAnswers,normalizeRoom} from '../worker/room-logic.mjs';
const initial=()=>normalizeRoom({rev:1,host:'a',cats:['Nombre','Animal'],players:[{id:'a',name:'Ana'}],phase:'lobby',round:0,letter:'',nextLetter:'L',stoppedBy:'',scores:{},history:[]});
const act=(s,id,type,more={})=>reduceRoom(s,id,{type,round:s.round,...more});
test('joining never changes the selected or active letter',()=>{
  let s=joinRoom(initial(),{id:'b',name:'Bea'});assert.equal(s.nextLetter,'L');
  s=act(s,'a','start',{letter:'L'});s=joinRoom(s,{id:'c',name:'Cris'});
  assert.equal(s.letter,'L');assert.equal(s.round,1);assert.equal(s.phase,'playing');
});
test('only the host can change a running letter; rounds and history survive',()=>{
  let s=act(initial(),'a','start',{letter:'L'});s=act(s,'a','stop');s=act(s,'a','review');
  s=act(s,'a','answers');s=act(s,'a','score',{scores:[100,50]});s=act(s,'a','finish');assert.equal(s.history[0].results[0].total,150);
  s=act(s,'a','start',{letter:'R'});s=joinRoom(s,{id:'b',name:'B'});
  assert.throws(()=>act(s,'b','changeLetter',{letter:'S'}),/anfitrión/);
  s=act(s,'a','changeLetter',{letter:'S'});assert.equal(s.letter,'S');assert.equal(s.round,2);assert.equal(s.history[0].results[0].total,150);
  s=act(s,'b','stop',{emptyCount:0});s=act(s,'a','changeLetter',{letter:'T'});assert.equal(s.phase,'paused');assert.equal(s.letter,'T');
});
test('answers and links are limited to review, and resume clears provisional results',()=>{
  let s=joinRoom(act(initial(),'a','start',{letter:'L'}),{id:'b',name:'B'});
  assert.throws(()=>act(s,'a','answers'),/compartir/);
  s=act(s,'b','stop',{emptyCount:0});s=act(s,'a','review');
  assert.throws(()=>act(s,'a','score',{scores:[100,0]}),/comparte/);
  s=act(s,'a','answers');s=act(s,'b','answers');s=act(s,'a','link',{c:0,a:'a',b:'b'});
  assert.throws(()=>act(s,'b','clearLinks',{c:0}),/anfitrión/);
  s=act(s,'a','score',{scores:[100,0]});assert.equal(s.scores.a,100);
  assert.throws(()=>act(s,'a','finish'),/faltan/);
  s=act(s,'a','resume');assert.deepEqual(s.ready,[]);assert.deepEqual(s.scores,{});assert.deepEqual(s.links,[]);assert.equal(s.letter,'L');
});
test('packed handwriting is bounded, round-trips, and rejects invalid input',()=>{
  const lines=[Array.from({length:900},(_,i)=>[i/899,(Math.sin(i/20)+1)/2]),[[.2,.3]]];
  const p=core.pack({answers:[lines,[]],sizes:[[320,500],null],texts:['','Lobo']},2);
  assert.deepEqual(validateAnswers(p,2),p);
  const d=core.unpack(p);assert.equal(d.texts[1],'Lobo');assert.equal(d.answers[0].length,2);
  assert.ok(d.answers[0].flat().length<=core.MAX_POINTS);assert.ok(Math.abs(d.answers[0][1][0][0]-.2)<.001);
  assert.throws(()=>validateAnswers([{t:'x',w:1,h:1,ink:'bad!'}],1));
  assert.throws(()=>validateAnswers([{t:'x'.repeat(101),w:1,h:1,ink:''}],1));
});
test('typed and manually linked matches use the same group color',()=>{
  const players=[{id:'a'},{id:'b'},{id:'c'},{id:'d'}],answers={a:[{t:'Árbol'}],b:[{t:'arbol'}],c:[{ink:'AAAA'}],d:[{t:'Casa'}]};
  const groups=core.groups(players,answers,[{c:0,a:'b',b:'c'}],0);
  assert.equal(groups.a,groups.b);assert.equal(groups.b,groups.c);assert.equal(groups.d,undefined);
});
test('live scoring is visible per category, owned by each player, and finalized automatically',()=>{
  let s=joinRoom(act(initial(),'a','start',{letter:'L'}),{id:'b',name:'Bea'});
  s=act(s,'a','pause');s=act(s,'a','review');
  assert.throws(()=>reduceRoom(s,'b',{type:'scoreDraft',round:1,scores:[50,null]},3),/comparte/);
  s=act(s,'a','answers');s=act(s,'b','answers');
  const draft=(id,scores,protocol=3)=>reduceRoom(s,id,{type:'scoreDraft',round:1,scores},protocol);
  assert.throws(()=>draft('b',[50,null],2),/disponible/);
  assert.throws(()=>draft('b',[25,null]),/inválida/);
  s=draft('b',[50,null]);assert.deepEqual(s.scoreDetails.b,[50,null]);assert.equal(s.scores.b,undefined);
  assert.equal(s.scoreDetails.a,undefined);
  s=draft('a',[100,0]);assert.equal(s.scores.a,100);assert.deepEqual(s.scoreDetails.b,[50,null]);
  s=draft('b',[50,100]);assert.equal(s.scores.b,150);
  s=draft('b',[0,100]);assert.equal(s.scores.b,100);
  s=draft('b',[null,100]);assert.equal(s.scores.b,undefined);
  assert.throws(()=>act(s,'a','finish'),/faltan/);
  s=draft('b',[50,100]);s=act(s,'a','finish');
  assert.deepEqual(s.history[0].results.map(p=>p.total),[100,150]);
});
test('forced close preserves already scored categories instead of discarding them',()=>{
  let s=joinRoom(act(initial(),'a','start',{letter:'L'}),{id:'b',name:'Bea'});
  s=act(s,'a','pause');s=act(s,'a','review');s=act(s,'b','answers');
  s=reduceRoom(s,'b',{type:'scoreDraft',round:1,scores:[50,null]},3);
  s=act(s,'a','finish',{force:true});
  assert.equal(s.history[0].results[1].total,50);assert.equal(s.history[0].results[1].submitted,false);
});

test('activation and host capabilities are signed, scoped, expiring and revocable',async()=>{
  const secret='a'.repeat(64),other='b'.repeat(64),now=Date.now();
  const link=await signHostToken({v:1,p:'enroll',target:'web',nonce:'0'.repeat(32),exp:now+60000},secret);
  assert.equal((await verifyHostToken(link,secret,'enroll',now)).target,'web');
  assert.equal(await verifyHostToken(link,secret,'enroll',now+60001),null);
  assert.equal(await verifyHostToken(link,other,'enroll',now),null);
  assert.equal(await verifyHostToken(link,secret,'host',now),null);
  const device=await issueDeviceToken(secret);
  assert.ok(await verifyHostToken(device,secret,'host'));
  assert.equal(await verifyHostToken(device,secret,'enroll'),null);
  assert.equal(await verifyHostToken(device+'x',secret,'host'),null);
  assert.equal(await verifyHostToken(device,undefined,'host'),null);
});
test('only the host may stop with empty cells',()=>{
  let s=joinRoom(act(initial(),'a','start',{letter:'L'}),{id:'b',name:'Bea'});
  assert.throws(()=>act(s,'b','stop',{emptyCount:1}),/anfitrión/);
  assert.throws(()=>act(s,'b','stop'),/anfitrión/);
  assert.equal(act(s,'b','stop',{emptyCount:0}).stoppedBy,'b');
  assert.equal(act(s,'a','stop',{emptyCount:2}).stoppedBy,'a');
  assert.throws(()=>act(s,'a','stop',{emptyCount:-1}),/inválida/);
});

test('review navigation starts locked to the host and can be freely unlocked and relocked',()=>{
  let s=joinRoom(act(initial(),'a','start',{letter:'L'}),{id:'b',name:'Bea'});
  s=act(s,'a','pause');
  const review=(s,id,type,more={})=>reduceRoom(s,id,{type,round:s.round,...more},6);
  s=review(s,'a','review');assert.equal(s.reviewLocked,true);assert.equal(s.reviewIndex,0);
  assert.throws(()=>review(s,'b','reviewNavigate',{index:1}),/anfitrión/);
  assert.throws(()=>review(s,'b','reviewLock',{locked:false,index:0}),/anfitrión/);
  assert.throws(()=>review(s,'a','reviewNavigate',{index:2}),/inválida/);
  s=review(s,'a','reviewNavigate',{index:1});assert.equal(s.reviewIndex,1);
  s=review(s,'a','reviewLock',{locked:false,index:1});assert.equal(s.reviewLocked,false);
  assert.throws(()=>review(s,'a','reviewNavigate',{index:0}),/inválida/);
  s=review(s,'a','reviewLock',{locked:true,index:0});assert.equal(s.reviewIndex,0);
  s=review(s,'a','resume');assert.equal(s.reviewLocked,false);assert.equal(s.reviewIndex,0);
});
test('legacy hosts open an unlocked review rather than locking incompatible clients',()=>{
  let s=act(initial(),'a','start',{letter:'L'});s=act(s,'a','pause');s=reduceRoom(s,'a',{type:'review',round:1},5);
  assert.equal(s.reviewLocked,false);
  assert.throws(()=>reduceRoom(s,'a',{type:'reviewLock',round:1,locked:true,index:0},5),/inválido/);
});

test('review swipes require a deliberate horizontal movement and never mistake scrolling for navigation',()=>{
  assert.equal(core.reviewSwipeStep(-80,10),1);
  assert.equal(core.reviewSwipeStep(80,-10),-1);
  assert.equal(core.reviewSwipeStep(-47,0),0);
  assert.equal(core.reviewSwipeStep(-75,70),0);
  assert.equal(core.reviewSwipeStep(10,120),0);
  assert.equal(core.reviewSwipeStep(NaN,0),0);
});
