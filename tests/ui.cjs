const {chromium}=require('playwright');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{
  const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\//,'')||'index.html';
  const f=path.resolve(root,name);if(!f.startsWith(root+'/')||!fs.existsSync(f)){res.writeHead(404).end();return}
  res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[path.extname(f)]||'text/plain');fs.createReadStream(f).pipe(res);
});
(async()=>{
  const {reduceRoom,joinRoom,normalizeRoom,validateAnswers}=await import(require('node:url').pathToFileURL(path.join(root,'worker/room-logic.mjs')).href);
  let room=null,clients=[],seq=0,answers={};
  const broadcast=()=>clients.forEach(c=>c.id&&c.ws.send(JSON.stringify({type:'state',state:room})));
  const listen=()=>new Promise(ok=>server.listen(8799,'127.0.0.1',ok));await listen();
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox']});
  async function newPage(width){
    const ctx=await browser.newContext({viewport:{width,height:820},deviceScaleFactor:1,hasTouch:true,isMobile:true});
    const page=await ctx.newPage();page.on('pageerror',e=>console.error('PAGE ERROR',e.message));
    await page.routeWebSocket('wss://stop-online.mbckp-at.workers.dev/**',ws=>{
      const c={ws,id:null};clients.push(c);
      ws.onMessage(msg=>{
        try{
          const m=JSON.parse(msg);
          if(!c.id){
            c.id='p'+(++seq);
            const p={id:c.id,name:m.name};
            if(m.type==='create'&&m.deviceToken!=='test-device-capability')throw Error('Dispositivo no activado');
            if(m.type==='create')room=normalizeRoom({protocol:6,rev:0,host:c.id,cats:m.cats,players:[p],phase:'lobby',round:0,letter:'',nextLetter:'A',stoppedBy:'',scores:{},history:[]});
            else room=joinRoom(room,p);
            room.rev++;ws.send(JSON.stringify({type:'welcome',id:c.id,state:room}));broadcast();return;
          }
          if(m.type==='answers')answers[c.id]=validateAnswers(m.data,room.cats.length);
          const before=room.phase;room=reduceRoom(room,c.id,m,6);room.rev++;
          if(m.type==='finish')room.nextLetter=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(l=>!room.history.some(r=>r.letter===l))||'A';
          if(m.type==='reviewNavigate')ws.send(JSON.stringify({type:'reviewNavAck',round:room.round,seq:m.seq,index:room.reviewIndex}));
          if(m.type==='scoreDraft')ws.send(JSON.stringify({type:'scoreAck',round:room.round,seq:m.seq}));
          if(m.type==='answers')clients.forEach(x=>x.ws.send(JSON.stringify({type:'answers',round:room.round,id:c.id,data:answers[c.id]})));
          if((m.type==='resume'&&before==='review')||m.type==='finish')answers={};
          broadcast();
        }catch(e){ws.send(JSON.stringify({type:'error',message:e.message}))}
      });
    });
    await page.goto('http://127.0.0.1:8799/online.html');return page;
  }
  async function swipe(page,direction){
    const box=await page.locator('#typed').boundingBox(),cdp=await page.context().newCDPSession(page);
    const x=box.x+box.width*(direction<0?.8:.2),y=box.y+Math.min(90,box.height/2),dx=direction*Math.min(140,box.width*.6);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(let i=1;i<=6;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/6,y}]});await page.waitForTimeout(15)}
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
  }
  async function swipeReview(page,direction,selector='.livepreview'){
    const surface=page.locator(selector).first();let box=null;
    for(let i=0;i<8&&!box;i++){
      try{await surface.scrollIntoViewIfNeeded({timeout:1500});box=await surface.boundingBox()}catch{}
      if(!box)await page.waitForTimeout(50);
    }
    const cdp=await page.context().newCDPSession(page);
    assert.ok(box&&box.width>=85,'swipe surface must be visible');
    const x=box.x+box.width*(direction<0?.82:.18),y=box.y+box.height/2,dx=direction*Math.min(140,box.width*.64);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(let i=1;i<=8;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/8,y:y+2*i/8}]});await page.waitForTimeout(12)}
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
  }
  try{
    // The entry has one title and one accessible back arrow, without a duplicate badge.
    const entry=await newPage(320);
    assert.equal(await entry.locator('h1').textContent(),'STOP en línea');
    assert.equal(await entry.locator('.onlinepage .onlinebadge').count(),0);
    assert.equal(await entry.locator('#offlineBack svg').count(),1);
    assert.equal(await entry.locator('#offlineBack').getAttribute('aria-label'),'Volver a STOP local');
    await entry.screenshot({path:'/tmp/stop-entry-320.png',fullPage:true});
    await entry.click('#offlineBack');await entry.waitForSelector('[data-group="normal"]');
    const names=await entry.locator('[data-group="normal"] .chip').allTextContents();
    for(const n of ['Fruta o vegetal','Ciudad, país o estado','Profesión u oficio','Película o serie','Flor o planta'])assert.ok(names.includes(n),n);
    await entry.evaluate(()=>localStorage.setItem('stop-hand-v1',JSON.stringify({screen:'setup',cats:['Fruta','Ciudad o país','Profesión','Película','Flor'],rounds:[{cats:['Fruta'],scores:[100]}],current:null,index:0})));
    await entry.reload();
    assert.deepEqual(await entry.evaluate(()=>state.cats),['Fruta o vegetal','Ciudad, país o estado','Profesión u oficio','Película o serie','Flor o planta']);
    assert.deepEqual(await entry.evaluate(()=>state.rounds[0].cats),['Fruta'],'past rounds are not rewritten');
    // Local mode uses the same safe STOP and preserves the focused keyboard field.
    const local=await newPage(360);await local.goto('http://127.0.0.1:8799/index.html');
    await local.evaluate(()=>localStorage.setItem('stop-hand-v1',JSON.stringify({screen:'ready',cats:['Nombre','Animal'],rounds:[],current:null,index:0,inputMode:'keyboard',nextLetter:'L'})));
    await local.reload();await local.click('#start');await local.focus('#typed');await local.fill('#typed','Luna');
    assert.equal(await local.locator('#writeStop').isVisible(),false);
    await swipe(local,-1);await local.waitForFunction(()=>document.querySelector('.categoryword')?.textContent==='Animal');
    await local.fill('#typed','Lobo');await local.waitForSelector('#writeStop');
    await local.click('#writeStop');await local.waitForSelector('.review');
    const invite=await newPage(320);await invite.goto('http://127.0.0.1:8799/online.html?room=ABCDEFGH');
    assert.equal(await invite.locator('#modeCreate').count(),0);assert.equal(await invite.locator('#offlineBack').count(),0);
    assert.equal(await invite.locator('h1').textContent(),'Entrar a STOP');assert.equal(await invite.locator('.onlinepage .onlinebadge').count(),0);
    assert.equal(await invite.locator('#codeInput').getAttribute('readonly'),'');
    await invite.goto('http://127.0.0.1:8799/online.html?room=bad');
    assert.equal(await invite.locator('button[type=submit]').isDisabled(),true);
    const a=await newPage(360);await a.click('#modeCreate');
    assert.equal(await a.locator('button[type=submit]').isDisabled(),true);
    const activation=Buffer.from(JSON.stringify({target:'web'})).toString('base64url')+'.AA';
    await a.route('https://stop-online.mbckp-at.workers.dev/host/activate',route=>route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({deviceToken:'test-device-capability'})}));
    await a.goto('http://127.0.0.1:8799/activate.html#'+activation);
    await a.click('#activate');await a.waitForSelector('#openStop');await a.click('#openStop');
    await a.waitForSelector('#hostKey',{state:'detached'});
    assert.equal(await a.locator('button[type=submit]').isEnabled(),true);
    await a.fill('#playerName','Alba');await a.fill('#catInput','Nombre\nAnimal\nColor');await a.click('button[type=submit]');
    await a.waitForSelector('#roundLetter');await a.fill('#roundLetter','L');await a.waitForTimeout(100);await a.click('#startRound');
    await a.waitForSelector('.writing');assert.equal(await a.locator('.playletter').textContent(),'L');
    await a.click('#inputToggle');await a.fill('#typed','Luna');
    assert.equal(await a.locator('#writeStop').isVisible(),false);
    await a.locator('#typed').evaluate(e=>{e.dataset.kept='yes';e.setSelectionRange(e.value.length,e.value.length)});
    await swipe(a,-1);await a.waitForFunction(()=>document.querySelector('.categoryword')?.textContent==='Animal');
    assert.equal(await a.locator('#typed').getAttribute('data-kept'),'yes');
    await swipe(a,1);await a.waitForFunction(()=>document.querySelector('.categoryword')?.textContent==='Nombre');
    assert.equal(await a.locator('#typed').inputValue(),'Luna');await a.click('#writeNext');await a.fill('#typed','Lobo');
    const b=await newPage(320);await b.fill('#playerName','Bruno');await b.fill('#codeInput','ABCDEFGH');await b.click('button[type=submit]');
    await b.waitForSelector('.writing');assert.equal(await b.locator('.playletter').textContent(),'L');
    await a.click('.hostletter');await a.fill('#newLetter','S');await a.click('#confirmLetter');await b.waitForFunction(()=>document.querySelector('.playletter')?.textContent==='S');
    assert.equal(await a.locator('#typed').inputValue(),'Lobo');
    await b.click('#inputToggle');await b.fill('#typed','Sol');await b.click('#writeNext');await b.fill('#typed','Sapo');assert.equal(await b.locator('#writeStop').isVisible(),false);
    await b.click('#category');await b.waitForSelector('#backdrop');assert.equal(await b.locator('#emptyStop').isVisible(),false);
    assert.match(await b.locator('#backdrop').textContent(),/Solo el anfitrión/);await b.click('#close');
    await a.click('#category');await a.click('#emptyStop');await a.waitForSelector('#confirmStop');await a.click('#confirmStop');
    await b.waitForSelector('#stopAnnouncement');assert.match(await b.locator('#stopAnnouncement').textContent(),/Alba hizo STOP/);
    await b.waitForSelector('#stopAnnouncement',{state:'hidden'});
    await a.waitForSelector('#reviewRound');await a.click('#reviewRound');await a.waitForSelector('.livecards');await b.waitForSelector('.livecards');
    await a.waitForFunction(()=>document.querySelectorAll('.livecard').length===2);
    await a.click('[data-score-value="50"]');
    await b.waitForFunction(()=>document.querySelector('[data-player="p1"]')?.classList.contains('live-repeat'));
    assert.match(await b.locator('[data-player="p1"]').textContent(),/50 pts/);
    assert.ok(!Object.hasOwn(room.scores,'p1'),'partial scores must appear before the round is finished');
    await b.click('[data-score-value="100"]');
    await a.waitForFunction(()=>document.querySelector('[data-player="p2"]')?.classList.contains('live-unique'));
    await a.click('[data-player="p2"]');await a.waitForSelector('#detailScore');assert.match(await a.locator('#detailScore').textContent(),/100 pts/);
    assert.equal(await a.locator('#linkAnswers').count(),0);await a.click('#sheetClose');
    await a.click('[data-player="p1"]');await a.click('[data-detail-score="0"]');
    await b.waitForFunction(()=>document.querySelector('[data-player="p1"]')?.classList.contains('live-zero'));
    await a.click('#sheetClose');await a.click('[data-score-value="50"]');
    assert.equal(await b.locator('#catNext').isDisabled(),true);
    assert.equal(await b.locator('#reviewLock').count(),0);
    assert.equal(await a.locator('#reviewLock').getAttribute('aria-pressed'),'true');
    // Locked host swipes drive everyone; a guest cannot move the shared view.
    await swipeReview(b,-1);assert.equal(await b.locator('.review-category-head h2').textContent(),'Nombre');
    await swipeReview(a,-1);await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Animal');
    assert.equal(await a.locator('#detailScore').count(),0,'a swipe must not open a card');
    // Blank space below the cards is also a swipe surface.
    await swipeReview(a,1,'#reviewContent');await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Nombre');
    await swipeReview(a,-1,'#reviewContent');await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Animal');
    await a.click('[data-score-value="100"]');
    await b.waitForFunction(()=>document.querySelector('[data-player="p1"]')?.classList.contains('live-unique'));
    await a.click('#reviewLock');await b.waitForFunction(()=>!document.querySelector('#catPrev')?.disabled);
    await swipeReview(b,1);await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Nombre');
    assert.equal(await a.locator('.review-category-head h2').textContent(),'Animal');
    await swipeReview(b,-1);await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Animal');
    await b.click('[data-score-value="50"]');
    await a.click('#reviewLock');await b.waitForFunction(()=>document.querySelector('#catNext')?.disabled);
    assert.equal(await b.locator('.review-category-head h2').textContent(),'Animal');
    await a.waitForFunction(()=>document.querySelector('[data-player="p2"]')?.classList.contains('live-repeat'));
    await a.waitForFunction(()=>document.querySelector('#onlineReviewStatus')?.textContent.includes('2 de 2 jugadores'));
    await b.waitForTimeout(150);await a.screenshot({path:'/tmp/stop-live-360.png',fullPage:true});await b.screenshot({path:'/tmp/stop-live-320.png',fullPage:true});
    const layout=await b.locator('.livecards').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,cols:getComputedStyle(e).gridTemplateColumns}));
    assert.equal(layout.width,layout.scroll);assert.equal(await a.locator('.livecard .matchbadge').count(),0);
    // Extra viewport height must go below the answers, never between the header,
    // category strip and category heading.
    const topLayout=()=>a.evaluate(()=>Object.fromEntries(['.reviewtop','.reviewcategories','.review-category-head','.livecards','.liveactions'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [s,{top:r.top,bottom:r.bottom}]})));
    const normal=await topLayout();await a.setViewportSize({width:360,height:1100});const tall=await topLayout();
    for(const sel of ['.reviewtop','.reviewcategories','.review-category-head','.livecards'])assert.ok(Math.abs(normal[sel].top-tall[sel].top)<3,sel+' should stay at the top');
    assert.ok(tall['.liveactions'].bottom>=1050,'controls should stay near the bottom');
    await a.setViewportSize({width:360,height:820});
    const preview2=await a.locator('.livepreview').first().evaluate(e=>e.clientHeight);
    await swipeReview(a,-1);await a.waitForFunction(()=>document.querySelector('.reviewcat.active')?.textContent.includes('Color'));
    await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Color');
    assert.equal(await a.locator('#nextReviewBottom').isDisabled(),true);
    await swipeReview(a,-1);assert.equal(await a.locator('.review-category-head h2').textContent(),'Color');
    await swipeReview(a,1);await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Animal');
    await a.click('#nextReviewBottom');await b.waitForFunction(()=>document.querySelector('.review-category-head h2')?.textContent==='Color');
    room.players.push(...Array.from({length:10},(_,i)=>({id:'extra'+i,name:'Jugador '+i})));room.rev++;broadcast();
    await a.waitForFunction(()=>document.querySelectorAll('.livecard').length===12);
    const dense=await a.locator('.livecards').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,preview:e.querySelector('.livepreview').clientHeight,cols:getComputedStyle(e).gridTemplateColumns.split(' ').length}));
    assert.equal(dense.width,dense.scroll);assert.ok(dense.preview<preview2);assert.ok(dense.cols>=3);
    await a.screenshot({path:'/tmp/stop-dense-360.png',fullPage:true});
    room.players=room.players.slice(0,2);room.rev++;broadcast();await a.waitForFunction(()=>document.querySelectorAll('.livecard').length===2);
    await a.click('#finishRound');await a.waitForSelector('#roundLetter');
    // Populate history to verify a long scoreboard scrolls horizontally, not vertically.
    a.on('dialog',d=>d.accept());
    for(let n=0;n<5;n++){
      await a.click('#startRound');await a.waitForSelector('.writing');await a.click('#category');await a.click('#emptyStop');await a.waitForSelector('#confirmStop');await a.click('#confirmStop');
      await a.waitForSelector('#reviewRound');await a.click('#reviewRound');await a.waitForSelector('#finishRound');await a.waitForTimeout(100);
      await a.click('#finishRound');await a.waitForSelector('#roundLetter');
    }
    const board=await a.locator('.onlineboard').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,first:e.querySelector('th').getBoundingClientRect().width,height:e.clientHeight}));
    assert.ok(board.scroll>board.width);assert.ok(board.first>=105);await a.screenshot({path:'/tmp/stop-board-360.png',fullPage:true});
    console.log('UI PASS: adaptive cards, locked/free review swipes, bottom navigation, keyboard swipes, safe STOP, live scoring, 6 rounds, horizontal board',board);
  }finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
