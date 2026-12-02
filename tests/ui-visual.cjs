'use strict';
// Browser evidence only: fixtures never reach production, Drive or the owner's data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('playwright');

const [before, after, output] = process.argv.slice(2);
assert(before && after && output, 'Usage: ui-visual.cjs BEFORE_DIST AFTER_DIST OUTPUT');
fs.mkdirSync(output,{recursive:true});
const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json'};
const id=n=>'fixture-'+String(n).padStart(2,'0');
const titles=['Morning light','Silver horizon','City after rain','Coastal road','Quiet hours','Northern sky','Blue afternoon','Open water','Night train','Paper lantern','Summer breeze','Slow motion','Golden hour','Evening tide','Far from home','Highland view','Soft rain','Across the valley','Under the stars','Sunrise walk','New season','Beyond the hills','Still waters','Cloud atlas','First flight','South wind','Green avenue','Daybreak','Midnight blue','A new day'];
const duration=90, rate=8000, dataBytes=duration*rate*2, wavBytes=44+dataBytes;
const tracks=titles.map((title,i)=>({id:id(i+1),name:title+'.wav',title,mimeType:'audio/wav',size:wavBytes,createdTime:new Date(Date.UTC(2025,0,30-i)).toISOString(),modifiedTime:'2025-01-01T00:00:00.000Z',metadata:{title,artist:'Fixture Artist '+(i%5+1)},metadataScanned:true}));
const gym=tracks.slice(0,24).map(x=>x.id);
async function server(root) {
 const dir=path.resolve(root);
 const s=http.createServer((req,res)=>{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  let file=path.resolve(dir,'.'+pathname);
  if(!file.startsWith(dir+path.sep)&&file!==dir){res.writeHead(403).end();return}
  if(pathname.endsWith('/'))file=path.join(file,'index.html');
  if(!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return}
  const ext=path.extname(file);let data=fs.readFileSync(file);
  // Desktop mobile emulation has no hardware notch. Substitute the same
  // 47px/34px hardware safe-area values in both builds, only in this test server.
  if(['.css','.js','.html'].includes(ext)) data=data.toString('utf8').replaceAll('env(safe-area-inset-top)','47px').replaceAll('env(safe-area-inset-bottom)','34px');
  res.writeHead(200,{'Content-Type':MIME[ext]||'application/octet-stream','Cache-Control':'no-store'});res.end(data);
 });
 await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)});
 return {origin:'http://127.0.0.1:'+s.address().port,close:()=>new Promise(resolve=>s.close(resolve))};
}
async function screenshot(page,name){await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled',scale:'css'});}
async function scrollList(page,y){
 await page.evaluate(y=>{const list=document.getElementById('trackList');if(list.scrollHeight>list.clientHeight+2&&getComputedStyle(list).overflowY==='auto')list.scrollTop=y;else window.scrollTo(0,y)},y);
}
async function seed(page){
 await page.evaluate(async ({ids,rate,duration})=>{
  const n=rate*duration*2,b=new ArrayBuffer(44+n),v=new DataView(b);
  const str=(i,s)=>{for(let j=0;j<s.length;j++)v.setUint8(i+j,s.charCodeAt(j))};
  str(0,'RIFF');v.setUint32(4,36+n,true);str(8,'WAVE');str(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,n,true);
  // Silent synthetic audio tests the real native element without copyrighted media.
  for(const id of ids)await window.LexiAudioStorage.put({id,blob:{__musicBytes:b,type:'audio/wav'},modifiedTime:'2025-01-01T00:00:00.000Z'});
 },{ids:[id(1),id(2),id(3),id(8),id(9)],rate,duration});
}
async function setup(browser,site){
 const context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,serviceWorkers:'block',userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/537.36 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/537.36'});
 const page=await context.newPage(), errors=[], dialogs=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',async d=>{dialogs.push(d.message());await d.dismiss()});
 await context.route('**/*',r=>r.request().url().startsWith(site.origin+'/')?r.continue():r.abort());
 await context.addInitScript(({tracks,gym})=>{
  if(localStorage.getItem('musicPwaLibraryV2'))return;
  localStorage.setItem('musicPwaLibraryV2',JSON.stringify(tracks));
  localStorage.setItem('musicPwaPlaylists',JSON.stringify({GYM:gym,'FEEL GOOD':[gym[2],gym[3]],BOSSA:[gym[0]]}));
  localStorage.setItem('musicPwaCustomPlaylists',JSON.stringify({'TEST MIX':[gym[2],gym[3]]}));
  localStorage.setItem('musicPwaFavorites',JSON.stringify([gym[2],gym[3]]));
  localStorage.setItem('musicPwaShuffle','false');
 },{tracks,gym});
 await page.goto(site.origin+'/music-player/');
 await page.waitForSelector('.track-row');
 await page.waitForSelector('.playlist-add');
 await seed(page);
 await page.reload();
 await page.waitForSelector('.track-row .offline-badge.visible');
 await page.waitForSelector('.playlist-add');
 await page.waitForSelector('#nowArtworkWrap',{state:'attached'});
 return {context,page,errors,dialogs};
}
async function showPlaying(page){
 await page.locator('.track-row[data-id="'+id(8)+'"] .track-body').click();
 await page.waitForFunction(()=>{const a=document.getElementById('audio');return !a.paused&&a.currentTime>0.1&&document.querySelector('#player:not(.hidden)')});
}
async function capture(browser,site,version,isAfter){
 const {context,page,errors,dialogs}=await setup(browser,site);
 try{
  if(isAfter){
   const initial=await page.evaluate(()=>({top:document.querySelector('.topbar').getBoundingClientRect().top,search:document.querySelector('#searchInput').getBoundingClientRect().top,tab:document.querySelector('#tabs').getBoundingClientRect().top,title:document.querySelector('#viewHeader').getBoundingClientRect().top}));
   await scrollList(page,580);
   const result=await page.evaluate(()=>({top:document.querySelector('.topbar').getBoundingClientRect().top,search:document.querySelector('#searchInput').getBoundingClientRect().top,tab:document.querySelector('#tabs').getBoundingClientRect().top,title:document.querySelector('#viewHeader').getBoundingClientRect().top,scroll:document.getElementById('trackList').scrollTop,body:window.scrollY,contain:getComputedStyle(document.getElementById('trackList')).overscrollBehaviorY,add:document.querySelector('.playlist-add').getBoundingClientRect().right,slot:document.getElementById('playlistAddSlot').getBoundingClientRect().right,font:parseFloat(getComputedStyle(document.getElementById('searchInput')).fontSize),zoom:document.querySelector('meta[name=viewport]').content,targets:[...document.querySelectorAll('.track-row .track-favorite,.track-row .track-menu')].every(e=>e.offsetWidth>=40&&e.offsetHeight>=40)}));
   for(const k of ['top','search','tab','title'])assert.equal(result[k],initial[k],k+' shifted on list scroll');
   assert(result.top>=47&&result.scroll>0&&result.body===0&&result.contain==='contain');
   assert(result.add<=390&&result.slot<=390&&result.font>=16&&result.targets);
   assert(!/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0)?(?:,|$)/.test(result.zoom));
  }else await scrollList(page,580);
  await screenshot(page,version+'-01-list-scrolled');
  await scrollList(page,0);
  await showPlaying(page);
  if(isAfter){
   const state=await page.evaluate(()=>({h:document.getElementById('player').getBoundingClientRect().height,playing:document.querySelector('.track-row.playing')?.dataset.id,highlight:getComputedStyle(document.querySelector('.track-row.playing')).boxShadow,audio:document.querySelectorAll('audio').length}));
   assert(state.h>=104&&state.h<=108);assert.equal(state.playing,id(8));assert.notEqual(state.highlight,'none');assert.equal(state.audio,1);
  }
  await screenshot(page,version+'-02-playing');
  await page.locator('#nowTitle').click();
  await page.waitForSelector('#player.expanded');
  if(isAfter)assert(await page.locator('#goToCurrentSongBtn').isVisible());
  await screenshot(page,version+'-03-fullscreen');
  if(isAfter){
   await page.locator('#goToCurrentSongBtn').click();
   await page.waitForFunction(()=>!document.querySelector('#player.expanded'));
   await page.waitForTimeout(150);
   const row=await page.locator('.track-row.playing').boundingBox(),list=await page.locator('#trackList').boundingBox();
   assert(row.y>=list.y-1&&row.y+row.height<=list.y+list.height+1);
   // Current song outside the selected view and behind a search filter.
   await page.locator('.tab[data-view="BOSSA"]').click();
   await page.locator('#searchInput').fill('not a match');
   await page.locator('#nowTitle').click();
   await page.locator('#goToCurrentSongBtn').click();
   await page.waitForFunction(()=>document.querySelector('.tab[data-view="ALL"].active')&&document.querySelector('.track-row.playing'));
   assert.equal(await page.locator('#searchInput').inputValue(),'');
   assert(await page.locator('.track-row.playing').isVisible());
   assert.equal(await page.locator('.track-row.playing').getAttribute('data-id'),id(8));
  }else await page.locator('#nowPlayingCloseBtnV3').click();
  await page.locator('#settingsBtn').click();
  await page.waitForSelector('#settingsDialog[open]');
  if(isAfter){assert(await page.locator('#settingsDialog #refreshBtn').isVisible());assert(await page.locator('#settingsDialog #downloadAllBtn').isVisible());const b=await page.locator('#settingsDialog').boundingBox();assert(b.y>=47);assert(b.y+b.height<=810)}
  await screenshot(page,version+'-04-settings');
  await page.locator('#settingsDialog button[value="cancel"]').click();
  await page.locator('#searchInput').focus();
  await screenshot(page,version+'-05-search-focused');
  if(isAfter){
   await page.locator('#searchInput').fill('');
   await page.locator('#playBtn').click();
   await page.locator('.tab[data-view="ALL"]').click();
   // A single new favorite goes first; previously saved entries are stable.
   await page.locator('.track-row[data-id="'+id(6)+'"] .track-favorite').click();
   assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('musicPwaFavorites'))),[id(6),id(3),id(4)]);
   // Bulk order follows actual selection order, not visible row order.
   await page.locator('#selectBtn').click();
   for(const n of [6,3,2])await page.locator('.track-row[data-id="'+id(n)+'"] .track-body').click();
   await page.locator('#bulkAddBtn').click();
   await page.locator('#playlistChoices input[value="FEEL GOOD"]').check();
   await page.locator('#playlistChoices input[data-custom="1"][value="TEST MIX"]').check();
   await page.locator('#savePlaylistsBtn').click();
   const expected=[id(6),id(2),id(3),id(4)];
   const lists=()=>page.evaluate(()=>({built:JSON.parse(localStorage.getItem('musicPwaPlaylists'))['FEEL GOOD'],custom:JSON.parse(localStorage.getItem('musicPwaCustomPlaylists'))['TEST MIX']}));
   assert.deepEqual(await lists(),{built:expected,custom:expected});
   // Selecting an existing member does not move it.
   await page.locator('.track-row[data-id="'+id(3)+'"] .track-menu').click();
   assert(await page.locator('#playlistChoices input[value="FEEL GOOD"]').isChecked());
   assert(await page.locator('#playlistChoices input[data-custom="1"][value="TEST MIX"]').isChecked());
   await page.locator('#savePlaylistsBtn').click();
   assert.deepEqual(await lists(),{built:expected,custom:expected});
   // Adding a single new song prepends it in both paths.
   await page.locator('.track-row[data-id="'+id(5)+'"] .track-menu').click();
   await page.locator('#playlistChoices input[value="FEEL GOOD"]').check();
   await page.locator('#playlistChoices input[data-custom="1"][value="TEST MIX"]').check();
   await page.locator('#savePlaylistsBtn').click();
   const added=[id(5),...expected];assert.deepEqual(await lists(),{built:added,custom:added});
   // Existing manual Order stays functional and persists.
   await page.locator('.custom-tab[data-view="TEST MIX"]').click();
   await page.locator('#playlistOrderBtn').click();
   await page.locator('.track-row[data-id="'+id(5)+'"] .order-arrows .down').click();
   await page.locator('#playlistOrderBtn').click();
   await page.waitForSelector('.custom-tab[data-view="TEST MIX"].active');
   assert.deepEqual(await lists(),{built:added,custom:[id(6),id(5),id(2),id(3),id(4)]});
   assert.equal(await page.evaluate(()=>Object.keys(window.LexiAudioStorage.getIndex()).length),5);
   assert.equal(await page.evaluate(()=>document.querySelectorAll('audio').length),1);
  }
  assert.deepEqual(errors,[]);assert.deepEqual(dialogs,[]);
 }finally{await context.close()}
}
(async()=>{
 const sites=await Promise.all([server(before),server(after)]),browser=await chromium.launch({headless:true});
 try{
  await capture(browser,sites[0],'before-v1.13',false);
  await capture(browser,sites[1],'after-v1.14',true);
  const pngs=fs.readdirSync(output).filter(f=>f.endsWith('.png'));
  assert.equal(pngs.length,10);
  for(const name of pngs){const png=fs.readFileSync(path.join(output,name));assert.equal(png.readUInt32BE(16),390);assert.equal(png.readUInt32BE(20),844)}
  console.log('PASS: 10 actual-browser screenshots at 390x844; fixed safe-area chrome, scroll isolation, compact player, current-song navigation, input sizes, full playlist button, tap targets, Settings actions, single/bulk prepend and manual order');
 }finally{await browser.close();await Promise.all(sites.map(s=>s.close()))}
})().catch(e=>{console.error(e);process.exitCode=1});
