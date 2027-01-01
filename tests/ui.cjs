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
    const ctx=await browser.newContext({viewport:{width,height:820},deviceScaleFactor:1});
    const page=await ctx.newPage();page.on('pageerror',e=>console.error('PAGE ERROR',e.message));
    await page.routeWebSocket('wss://stop-online.mbckp-at.workers.dev/**',ws=>{
      const c={ws,id:null};clients.push(c);
      ws.onMessage(msg=>{
        try{
          const m=JSON.parse(msg);
          if(!c.id){
            c.id='p'+(++seq);
            const p={id:c.id,name:m.name};
            if(m.type==='create')room=normalizeRoom({protocol:2,rev:0,host:c.id,cats:m.cats,players:[p],phase:'lobby',round:0,letter:'',nextLetter:'A',stoppedBy:'',scores:{},history:[]});
            else room=joinRoom(room,p);
            room.rev++;ws.send(JSON.stringify({type:'welcome',id:c.id,state:room}));broadcast();return;
          }
          if(m.type==='answers')answers[c.id]=validateAnswers(m.data,room.cats.length);
          const before=room.phase;room=reduceRoom(room,c.id,m,3);room.rev++;
          if(m.type==='finish')room.nextLetter=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(l=>!room.history.some(r=>r.letter===l))||'A';
          if(m.type==='scoreDraft')ws.send(JSON.stringify({type:'scoreAck',round:room.round,seq:m.seq}));
          if(m.type==='answers')clients.forEach(x=>x.ws.send(JSON.stringify({type:'answers',round:room.round,id:c.id,data:answers[c.id]})));
          if((m.type==='resume'&&before==='review')||m.type==='finish')answers={};
          broadcast();
        }catch(e){ws.send(JSON.stringify({type:'error',message:e.message}))}
      });
    });
    await page.goto('http://127.0.0.1:8799/online.html');return page;
  }
  try{
    const a=await newPage(360);await a.click('#modeCreate');await a.fill('#playerName','Alba');await a.fill('#catInput','Nombre\nAnimal\nColor');await a.click('button[type=submit]');
    await a.waitForSelector('#roundLetter');await a.fill('#roundLetter','L');await a.waitForTimeout(100);await a.click('#startRound');
    await a.waitForSelector('#writeStop');assert.equal(await a.locator('.playletter').textContent(),'L');
    await a.click('#inputToggle');await a.fill('#typed','Luna');await a.click('#writeNext');await a.fill('#typed','Lobo');
    const b=await newPage(320);await b.fill('#playerName','Bruno');await b.fill('#codeInput','ABCDEFGH');await b.click('button[type=submit]');
    await b.waitForSelector('#writeStop');assert.equal(await b.locator('.playletter').textContent(),'L');
    await a.click('.hostletter');await a.fill('#newLetter','S');await a.click('#confirmLetter');await b.waitForFunction(()=>document.querySelector('.playletter')?.textContent==='S');
    assert.equal(await a.locator('#typed').inputValue(),'Lobo');
    await b.click('#inputToggle');await b.fill('#typed','Sol');await b.click('#writeNext');await b.fill('#typed','Sapo');await b.click('#writeStop');await b.waitForSelector('#confirmStop');await b.click('#confirmStop');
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
    await a.click('#catNext');await a.click('[data-score-value="100"]');
    await b.waitForFunction(()=>document.querySelector('[data-player="p1"]')?.classList.contains('live-repeat'));
    await b.click('#catNext');await b.click('[data-score-value="50"]');
    await a.waitForFunction(()=>document.querySelector('[data-player="p2"]')?.classList.contains('live-repeat'));
    await a.waitForFunction(()=>document.querySelector('#onlineReviewStatus')?.textContent.includes('2 de 2 jugadores'));
    await b.waitForTimeout(150);await a.screenshot({path:'/tmp/stop-live-360.png',fullPage:true});await b.screenshot({path:'/tmp/stop-live-320.png',fullPage:true});
    const layout=await b.locator('.livecards').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,cols:getComputedStyle(e).gridTemplateColumns}));
    assert.equal(layout.width,layout.scroll);assert.equal(await a.locator('.livecard .matchbadge').count(),0);
    await a.click('#finishRound');await a.waitForSelector('#roundLetter');
    // Populate history to verify a long scoreboard scrolls horizontally, not vertically.
    for(let n=0;n<5;n++){
      await a.click('#startRound');await a.waitForSelector('#writeStop');await a.click('#writeStop');await a.waitForSelector('#confirmStop');await a.click('#confirmStop');
      await a.waitForSelector('#reviewRound');await a.click('#reviewRound');await a.waitForSelector('#finishRound');await a.waitForTimeout(100);
      a.once('dialog',d=>d.accept());await a.click('#finishRound');await a.waitForSelector('#roundLetter');
    }
    const board=await a.locator('.onlineboard').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,first:e.querySelector('th').getBoundingClientRect().width,height:e.clientHeight}));
    assert.ok(board.scroll>board.width);assert.ok(board.first>=105);await a.screenshot({path:'/tmp/stop-board-360.png',fullPage:true});
    console.log('UI PASS: live partial scoring, colors, detail, edits, mobile layout, host letter change, empty STOP, 6 rounds, horizontal board',board);
  }finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
