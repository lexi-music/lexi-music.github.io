const fs=require('fs'),vm=require('vm'),assert=require('assert');
(async()=>{
 const source=fs.readFileSync('dist/music-player/full-test-loader.js','utf8'),scripts=[],hints=[];let gym=0;
 const c={localStorage:{getItem(){throw Error('Loader must preserve library storage')},setItem(){throw Error('Loader must not seed songs')}},fetch(){throw Error('Loader must not fetch fixtures')},document:{body:{append(el){if(el.src){scripts.push(el.src);queueMicrotask(()=>el.onload())}}},createElement(){return {dataset:{},style:{},remove(){}}},addEventListener(){throw Error('Refresh must not be intercepted')},getElementById(id){return id==='statusCard'?{after:el=>hints.push(el.textContent)}:{textContent:''}},querySelector(selector){assert.equal(selector,'.tab[data-view="GYM"]');return {click(){gym++}}}},Promise,Error};
 vm.createContext(c);await vm.runInContext(source,c);assert.equal(scripts.length,9);assert.equal(new Set(scripts).size,9);assert(scripts.includes('media-session-next-guard.js?v=1'));assert(scripts.includes('app-player.js?v=24'));assert(scripts.indexOf('ios-background-stall-recovery.js?v=4') >= 0);assert(scripts.indexOf('ios-background-stall-recovery.js?v=4') < scripts.indexOf('app-player.js?v=24'));assert.equal(gym,1);assert.equal(hints.length,0);
 const sw=fs.readFileSync('dist/music-player/sw.js','utf8');assert(sw.includes("'full-test-loader.js': './full-test-loader.js?v=32'"));assert(sw.includes("'media-session-next-guard.js': './media-session-next-guard.js?v=1'"));
 // Player, Settings, playlist and fullscreen presentation intentionally change; preserve all unchanged-module hash gates.
 const expectedHashes={"audio-deck.js": "c4835829e780222b038e63a2be5e7532f6a631152bed02d69ed4df32c84cda94", "offline-audio.js": "8f65c04c7653f03a11082577508b77e1e208d4c5f23fc1b29b7393e9174a5c97", "audio-storage-player.js": "94aa93cdac9a6f1daca0f1317128b9c755f2b2f5c2dfbc7c27e1ea30678e9b29", "metadata.js": "0f3cff81f2531c53f2271ceb7c196d597b463d85ab1315cceb8890d93f3ae6d5", "media-session-next-guard.js": "45af6b6e5724208063f0365bcc31e88fe6c94d150be24085524d9f1283dec126"};for(const [file,expected] of Object.entries(expectedHashes))assert.equal(require('crypto').createHash('sha256').update(fs.readFileSync('dist/music-player/'+file)).digest('hex'),expected,file);
 const backup=fs.readFileSync('dist/music-player/playlist-enhancements.js','utf8');
 const store=new Map(), ctx={localStorage:{getItem:k=>store.get(k),setItem(k,v){if(k==='musicPwaFavorites')throw Error('quota');store.set(k,v)}},confirm:()=>true,alert(){},fileInput:null};
 vm.runInNewContext([backup.split('\n')[2],...backup.split('\n').slice(9,15),backup.slice(backup.indexOf('function validateBackup'),backup.indexOf('exportBtn?.addEventListener'))].join('\n'),ctx);
 const valid={app:'Lexi Music',version:2,playlists:{GYM:['a'],'FEEL GOOD':[],BOSSA:[],Extra:['b']},customPlaylistNames:['Extra'],favorites:['a']};
 for(const bad of [{playlists:true},{...valid,favorites:null},{...valid,customPlaylistNames:[]},{...valid,playlists:{}}])assert.throws(()=>ctx.validateBackup(bad));
 for(const [k] of ctx.validateBackup(valid))store.set(k,'original');
 assert.equal(ctx.validateBackup({...valid,version:1,customPlaylistNames:undefined}).length,3);
 await ctx.importBackup({text:async()=>JSON.stringify(valid)});assert([...store.values()].every(v=>v==='original'));
 await verifyDriveSync();
 console.log('PASS: existing storage untouched, no fixture seeding/network, Refresh unblocked, nine runtime modules once, GYM selected, current loader aliases, accepted runtime hashes; targeted lock-screen Next guard; empty folder default and editable device settings');
})().catch(e=>{console.error(e);process.exit(1)});

async function verifyDriveSync(){
 const assert=require('node:assert/strict'), source=fs.readFileSync('dist/music-player/app-player.js','utf8');
 const html=fs.readFileSync('dist/music-player/index.html','utf8'),settingsModule=fs.readFileSync('dist/music-player/player-settings.js','utf8');
 assert(html.includes('id="apiKeyInput"') && !html.includes('Google OAuth'));
 assert(settingsModule.includes('Google Drive API key'));
 assert(!/drive\.readonly|gsi\/client|initTokenClient|requestAccessToken|Bearer /.test(source));
 const prefs=new Map([['musicPwaSettings',JSON.stringify({clientId:'legacy',folderId:'legacy-folder'})],['musicPwaGoogleAccessToken','obsolete'],['musicPwaGoogleAuthorized','yes'],['musicPwaGoogleForceConsent','yes'],['musicPwaLibraryV2',JSON.stringify([{id:'old',name:'old.mp3',size:3,modifiedTime:'m'},{id:'keep',name:'keep.mp3',size:3,modifiedTime:'m'}])],['musicPwaFavorites','["old","keep"]'],['musicPwaPlaylists','{"GYM":["old","keep"]}'],['musicPwaCustomPlaylists','{"TEST":["old","keep"]}']]);
 const rows=new Map([['old',{size:3,modifiedTime:'m'}],['keep',{size:3,modifiedTime:'m'}]]);
 const audio={paused:true},nodes=new Map(),calls=[],puts=[],deleted=[],alerts=[];
 const node=id=>{if(!nodes.has(id))nodes.set(id,{textContent:'',classList:{add(){},toggle(){},remove(){}},setAttribute(){}});return nodes.get(id)};
 const good={id:'keep',name:'keep.mp3',mimeType:'audio/mpeg',size:'3',modifiedTime:'m'};
 const newFile=id=>({id,name:id+'.mp3',mimeType:'audio/mpeg',size:'3',modifiedTime:'m'});
 let pages=[],fetching=0,maxFetching=0,failDownload=new Set(),failDelete=new Set(),folderReadable=true;
 const context=vm.createContext({console,URL,Headers,AbortSignal,AbortController,DOMException,ArrayBuffer,Blob,Date,
  localStorage:{getItem:k=>prefs.get(k)||null,setItem:(k,v)=>prefs.set(k,v),removeItem:k=>prefs.delete(k)},
  navigator:{onLine:true},document:{visibilityState:'visible',getElementById:id=>id==='audio'?audio:node(id)},
  window:{LexiAudioStorage:{ready:Promise.resolve(),getIndex:()=>Object.fromEntries(rows),put:async v=>{puts.push(v.id);rows.set(v.id,{size:v.blob.__musicBytes.byteLength,modifiedTime:v.modifiedTime})},deleteKey:async id=>{if(failDelete.has(id))throw Error('storage failure');deleted.push(id);rows.delete(id)}}},
  setTimeout(){return 1},clearTimeout(){},alert:m=>alerts.push(m),
  fetch:async (url,opt)=>{const u=new URL(url);assert(!u.searchParams.has('key'));assert.equal(opt.headers.get('x-goog-api-key'),'FAKE_KEY_FOR_TEST_ONLY_123456789');assert.equal(opt.cache,'no-store');assert.equal(opt.referrerPolicy,'strict-origin-when-cross-origin');assert(!opt.headers?.Authorization);calls.push(u);
   if(u.pathname==='/drive/v3/files'){assert(pages.length,'Unexpected listing');return {ok:true,json:async()=>pages.shift()}}
   if(u.pathname==='/drive/v3/files/new-folder-id-test')return folderReadable?{ok:true,json:async()=>({id:'new-folder-id-test',mimeType:'application/vnd.google-apps.folder',trashed:false})}:{ok:false,status:404};
   const id=decodeURIComponent(u.pathname.split('/').pop());fetching++;maxFetching=Math.max(maxFetching,fetching);
   await Promise.resolve();fetching--;if(failDownload.has(id))return {ok:false,status:403};
   return {ok:true,headers:{get:()=> 'audio/mpeg'},arrayBuffer:async()=>new ArrayBuffer(3)};
  }});
 const marker='  init().catch(error => {';
 vm.runInContext(source.replace(marker,`
   render=()=>{}; migrateDriveSettings(); library=readLibrary(); rebuildOfflineState(); libraryReady=true;
   window.test={settings:()=>settings,configure(){settings={apiKey:'FAKE_KEY_FOR_TEST_ONLY_123456789',folderId:'new-folder-id-test'};saveSettings()},autoSyncIfDue,refreshFromDrive,downloadAll,downloadTracks,lib:()=>library.map(t=>t.id),lastAttempt:()=>lastAutoSyncAttempt};
   return;
 `+marker),context);
 const t=context.window.test;
 assert.equal(t.settings().apiKey,'');assert.equal(t.settings().folderId,'');
 assert(!prefs.has('musicPwaGoogleAccessToken')&&!prefs.has('musicPwaGoogleAuthorized')&&!prefs.has('musicPwaGoogleForceConsent'));
 assert(!prefs.get('musicPwaSettings').includes('legacy'));assert.equal(t.autoSyncIfDue(true),undefined);
 t.configure();
 prefs.set('musicPwaLibraryFolder','previous-folder');
 context.confirm=()=>false;
 for(const automatic of [true,false]){pages=[{files:[good]}];await t.refreshFromDrive(automatic);assert.equal(deleted.length,0)}
 prefs.set('musicPwaLibraryFolder','new-folder-id-test');
 const before=prefs.get('musicPwaLibraryV2'),fav=prefs.get('musicPwaFavorites'),playlist=prefs.get('musicPwaPlaylists'),custom=prefs.get('musicPwaCustomPlaylists');
 for(const invalid of [[{files:[good,{id:'old',name:'old'}]}],[{files:[{...good,size:null}]}],[{files:[good],nextPageToken:'p'},{files:[newFile('bad')],incompleteSearch:true}],[{files:[good,null]}],[{files:[good],nextPageToken:'p'},{files:[good]}],[{files:[good],nextPageToken:'p'},{files:[],nextPageToken:'p'}],[{}]]){
   pages=invalid;await t.refreshFromDrive(true);assert.equal(prefs.get('musicPwaLibraryV2'),before);assert.equal(puts.length,0);assert.equal(deleted.length,0);
 }
 folderReadable=false;pages=[{files:[]}];await t.refreshFromDrive();assert.equal(prefs.get('musicPwaLibraryV2'),before);assert.equal(deleted.length,0);assert.equal(prefs.get('musicPwaFavorites'),fav);assert.equal(prefs.get('musicPwaPlaylists'),playlist);assert.equal(prefs.get('musicPwaCustomPlaylists'),custom);
 folderReadable=true;pages=[{files:[good,newFile('new1')],nextPageToken:'p'},{files:[newFile('new2'),newFile('new3')]}];failDownload.add('new2');
 await t.autoSyncIfDue(true);
 assert.deepEqual(Array.from(t.lib()).sort(),['keep','new1','new2','new3']);
 assert.equal(calls.filter(u=>u.searchParams.has('alt')).length,0);
 await t.downloadAll();
 assert.match(alerts.pop(),/Drive HTTP 403.*2 saved, 1 failed, 0 untried/s);
 assert.deepEqual(puts.sort(),['new1','new3']);assert.equal(maxFetching,1);assert.deepEqual(deleted,['old']);
 assert(!rows.has('old')&&rows.has('keep'));assert.deepEqual(JSON.parse(prefs.get('musicPwaFavorites')),['keep']);assert.deepEqual(JSON.parse(prefs.get('musicPwaPlaylists')).GYM,['keep']);assert.deepEqual(JSON.parse(prefs.get('musicPwaCustomPlaylists')).TEST,['keep']);assert.equal(alerts.length,0);
 const n=calls.length;assert.equal(t.autoSyncIfDue(),undefined);assert.equal(calls.length,n);
 audio.paused=false;assert.equal(t.autoSyncIfDue(true),undefined);audio.paused=true;
 context.document.visibilityState='hidden';assert.equal(t.autoSyncIfDue(true),undefined);context.document.visibilityState='visible';
 context.navigator.onLine=false;assert.equal(t.autoSyncIfDue(true),undefined);context.navigator.onLine=true;
 failDownload.clear();pages=[{files:[good,newFile('new1'),newFile('new2'),newFile('new3')]}];
 const retry=t.autoSyncIfDue(true);assert.equal(t.autoSyncIfDue(true),undefined);await retry;
 assert.equal(puts.length,2);
 await t.downloadAll();
 assert.deepEqual(puts.sort(),['new1','new2','new3']);assert.deepEqual(deleted,['old']);assert.equal(alerts.length,0);
 // Manual refresh reconciles deletions; failed local deletion stays retryable.
 failDelete.add('new1');pages=[{files:[good,newFile('new3')]}];await t.refreshFromDrive();
 assert.deepEqual(Array.from(t.lib()).sort(),['keep','new1','new3']);assert(rows.has('new1')&&!rows.has('new2'));
 assert.match(node('connectionLabel').textContent,/incomplete/i);
 failDelete.clear();pages=[{files:[good,newFile('new3')]}];await t.refreshFromDrive();
 assert.deepEqual(Array.from(t.lib()).sort(),['keep','new3']);assert(!rows.has('new1'));
 // Rename and revision replacement retain the ID and playlist membership.
 pages=[{files:[{...good,name:'renamed.mp3',modifiedTime:'m2'},newFile('new3')]}];await t.refreshFromDrive();
 const renamed=JSON.parse(prefs.get('musicPwaLibraryV2')).find(x=>x.id==='keep');
 assert.equal(rows.get('keep').modifiedTime,'m');
 await t.downloadAll();
 assert.equal(renamed.name,'renamed.mp3');assert.equal(rows.get('keep').modifiedTime,'m2');assert.deepEqual(JSON.parse(prefs.get('musicPwaFavorites')),['keep']);
 let writes=0;const original=context.localStorage.setItem;
 context.localStorage.setItem=(k,v)=>{if(k==='musicPwaLibraryV2')writes++;original(k,v)};
 context.window.LexiAudioStorage.verifyIndexedAudio=async()=>({missingIds:['new3']});
 context.window.LexiAudioStorage.get=async id=>{rows.delete(id)};
 const count=puts.length;pages=[{files:[renamed,newFile('new3')]}];await t.refreshFromDrive();
 assert.equal(writes,1);assert.equal(puts.length,count);
 await t.downloadAll();assert.equal(puts.length,count+1);assert.equal(puts.at(-1),'new3');
 // Neither idle nor manual refresh may transfer audio, including after a reset.
 delete context.window.LexiAudioStorage.verifyIndexedAudio;
 const files=Array.from({length:106},(_,i)=>newFile('batch'+i));
 const mediaCount=()=>calls.filter(u=>u.searchParams.get('alt')==='media').length;
 const previous=mediaCount();
 for(const automatic of [true,false]){
   pages=[{files:[renamed,newFile('new3'),...files]}];
   await t.refreshFromDrive(automatic);
   assert.equal(mediaCount(),previous);
 }
 const realFetch=context.fetch, waits=[];
 context.setTimeout=(fn,ms)=>{waits.push(ms);fn()};
 const deny=(status,reason,wait)=>({ok:false,status,headers:{get:()=>wait},
   json:async()=>({error:{message:'secret not for display',errors:[{reason}]}})});
 async function failed(reply,expected,attempts){
   let requests=0;
   context.fetch=async()=>{requests++;return reply()};
   const before=puts.length;
   await t.downloadAll();
   const message=alerts.pop();
   assert.match(message,expected);assert.doesNotMatch(message,/secret|FAKE_KEY|batch[0-9]/);
   assert.equal(requests,attempts);assert.equal(puts.length,before);
   assert(rows.has('keep')&&rows.has('new3'));
 }
 await failed(()=>deny(403,'downloadQuotaExceeded'),/403 · downloadQuotaExceeded.*3 failed, 103 untried/s,3);
 await failed(()=>deny(403,'secret'),/Drive HTTP 403/,3);
 await failed(()=>deny(403,'API_KEY_HTTP_REFERRER_BLOCKED'),/API_KEY_HTTP_REFERRER_BLOCKED.*105 untried/s,1);
 await failed(()=>deny(429,'rateLimitExceeded','30'),/longer wait/,1);
 await failed(()=>deny(403,'userRateLimitExceeded'),/userRateLimitExceeded/,3);
 await failed(()=>deny(503,'backendError'),/503/,3);
 await failed(()=>{throw Error('secret')},/network error/,3);
 await failed(()=>({ok:true,headers:{get:()=>''},arrayBuffer:()=>new ArrayBuffer(2)}),/size mismatch/,3);
 const storage=context.window.LexiAudioStorage,put=storage.put;
 storage.put=async()=>{throw new DOMException('secret','QuotaExceededError')};
 await failed(()=>({ok:true,headers:{get:()=>''},arrayBuffer:()=>new ArrayBuffer(3)}),/Device storage quota exceeded/,1);
 storage.put=put;
 let attempts=0;waits.length=0;
 context.fetch=async(...args)=>++attempts===1?deny(429,'rateLimitExceeded','4'):realFetch(...args);
 context.window.MusicMetadata={parse:async()=>{throw Error('secret')}};
 await t.downloadTracks(files.slice(0,1),'Done');
 assert.equal(waits[0],4000);assert.equal(attempts,2);assert(rows.has('batch0'));assert.equal(alerts.length,0);
 delete context.window.MusicMetadata;
 context.fetch=realFetch;
 const mark=puts.length;
 await t.downloadAll();
 assert.equal(puts.length-mark,105);assert.equal(rows.size,108);assert.equal(alerts.length,0);
 await t.downloadAll();assert.equal(puts.length-mark,105);
 console.log('PASS: manual-only audio, 106-file recovery, bounded backoff, early stop, private errors, tag and storage failures');
 // An actually empty, readable folder is authoritative, unlike a failed listing.
 pages=[{files:[]}];await t.autoSyncIfDue(true);assert.deepEqual(Array.from(t.lib()),[]);assert.equal(rows.size,0);
 assert.deepEqual(JSON.parse(prefs.get('musicPwaFavorites')),[]);assert.deepEqual(JSON.parse(prefs.get('musicPwaPlaylists')).GYM,[]);assert.deepEqual(JSON.parse(prefs.get('musicPwaCustomPlaylists')).TEST,[]);
 console.log('PASS: validated authoritative Drive sync; manual/automatic deletions, empty folder, inaccessible/malformed/incomplete/paginated listing safety, collections and offline audio cleanup, retry, revision replacement, sequential downloads, idle/online/visibility and duplicate-sync guards');
}
