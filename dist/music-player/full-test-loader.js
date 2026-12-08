(async()=>{
 'use strict';
 const scripts=['audio-deck.js?v=4','playback-diagnostics.js?v=11','metadata.js?v=1','media-session-next-guard.js?v=1','ios-background-stall-recovery.js?v=4','app-player.js?v=21','player-settings.js?v=7','playlist-enhancements.js?v=10','now-playing-fullscreen-v3.js?v=6'];
 try{
  const reserved=document.createElement('script');reserved.type='application/json';reserved.dataset.playlistEnhancements='reserved';document.body.append(reserved);
  for(const src of scripts)await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=src;if(src.startsWith('playlist-'))s.dataset.playlistEnhancements='1';if(src.startsWith('app-player'))s.dataset.lexiMusicPlayer='1';s.onload=resolve;s.onerror=()=>reject(Error('Could not load player'));document.body.append(s)});
  reserved.remove();
  document.querySelector('.tab[data-view="GYM"]')?.click();
 }catch(error){document.getElementById('statusDetail').textContent=error.message+' · reopen online';}
})();
