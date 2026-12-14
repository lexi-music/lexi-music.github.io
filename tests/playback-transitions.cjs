const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');

const source = fs.readFileSync(process.argv[2] || 'dist/music-player/app-player.js', 'utf8');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness({ nativeClock = false, preferences = [['musicPwaShuffle','false']] } = {}) {
  const timers = new Map(); let timerId = 0;
  const listeners = new Map();
  const actions = {}, requests = [], prepared = [], traces = [], nodes = new Map(), storage = new Map(preferences);
  const audio = {
    src: 'A.mp3', readyState: 4, error: null, paused: true, currentTime: 0, loop: false,
    addEventListener(type, callback) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(callback); },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    pause() { this.paused = true; },
    play() { this.paused = false; return Promise.resolve(); }
  };
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      textContent: '', dataset: {}, attributes: {}, classList: { add() {}, remove() {}, toggle() {} },
      setAttribute(name,value) { this.attributes[name]=value; }, addEventListener() {}
    });
    return nodes.get(id);
  }
  const context = vm.createContext({
    console, AbortController, DOMException, URL, Blob, Event,
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    location: { href: 'https://example.test/music-player/' },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    document: { getElementById: id => id === 'audio' ? audio : node(id) },
    navigator: { onLine: true, mediaSession: { setActionHandler: (name, handler) => { actions[name] = handler; } } },
    MediaMetadata: class { constructor(value) { Object.assign(this, value); } },
    window: {
      matchMedia: () => ({ matches: false }), dispatchEvent() {},
      LexiAudioStorage: { ready: Promise.resolve(), get: async id => ({ id, blob: new Blob(['audio']) }) },
      LexiMusicDeck: { canActivate: () => false, activate: () => false, clear() {}, prepare: id => prepared.push(id) },
      LexiMusicDiagnostics: {record: (stage,context) => traces.push({stage,...context})}
    }
  });
  // Run the actual player closure, replacing only startup with an isolated fixture.
  // Nothing is added to the shipped application or real browser storage.
  const marker = '  init().catch(error => {';
  assert(source.includes(marker));
  const hook = `
    library = ['A','B','C'].map(id => ({id, name:id}));
    currentTrackId = 'A'; queue = ['A','B','C']; queueOrder = ['A','B','C'];
    offlineIds = new Set(['A','B','C']);
    render = () => {};
    applyEmbeddedMetadata = async () => ({});
    ${nativeClock ? '' : "startNativePlayback = signal => withPlaybackDeadline(() => els.audio.play(), signal, 'Playback timed out');"}
    installMediaControls();
    // The fixture bypasses bindEvents(), so explicitly connect the real near-end handler.
    els.audio.addEventListener('timeupdate', bridgeHiddenNaturalEnd);
    els.audio.addEventListener('ended', handleNaturalEnd);
    els.audio.addEventListener('error', handleRepeatError);
    restorePlaybackControls();
    window.testPlayer = {
      playTrack, resumePlayback, pausePlayback, toggleShuffle,
      queueSnapshot() { return [...queue]; },
      view(value) { currentView = value; },
      playlist(name, ids) { playlists[name] = [...ids]; },
      artwork(url) { currentArtworkUrl = url; currentArtworkMime = 'image/jpeg'; },
      parser(fn) { applyEmbeddedMetadata = fn; },
      source(fn) { sourceForTrack = fn; },
      prepare(id) { prefetched = {id, source:{url:id+'.mp3',offline:true,blob:new Blob(['audio'])}}; },
      warmed() { return prefetched?.id; },
      repeat(mode) { while(repeatMode!==mode) cycleRepeat(); },
      cycleRepeat,
      preferences() { return {shuffle,repeatMode}; },
      confirmed() { return playbackConfirmed; },
      state() { return {currentTrackId, pendingTrackId, playbackLoading, wantsPlayback}; }
    };
    return;
  `;
  vm.runInContext(source.replace(marker, hook + marker), context);
  const player = context.window.testPlayer;
  player.source(async track => { requests.push(track.id); return { url: track.id + '.mp3', offline: true, blob: new Blob(['audio']) }; });
  return { player, audio, actions, requests, prepared, nodes, traces, context, storage,
    emit(type) { for (const fn of [...(listeners.get(type) || [])]) fn(); },
    expire(ms) { for (const [id, timer] of [...timers]) { if (timer.ms === ms) { timers.delete(id); timer.fn(); } } }
  };
}

module.exports = { harness, flush };
if (require.main === module) (async () => {
  {
    const h = harness(), read = deferred();
    h.audio.readyState = 2;
    h.player.source(track => { h.requests.push(track.id); return read.promise; });
    const skip = h.actions.nexttrack();
    const systemPlay = h.actions.play();
    assert.deepEqual(h.requests, ['B'], 'Play during a skip must not reload A');
    read.resolve({ url: 'B.mp3', offline: true, blob: new Blob(['audio']) });
    await Promise.all([skip, systemPlay]); await flush();
    assert.equal(h.player.state().currentTrackId, 'B');
    assert.equal(h.player.state().playbackLoading, false);
  }
  {
    const h = harness(), native = deferred();
    h.audio.play = () => { h.audio.paused = false; return native.promise; };
    const start = h.player.playTrack('B', true);
    await flush();
    h.actions.pause(); native.resolve(); await start;
    assert.equal(h.prepared.length, 0);
    h.audio.play = async () => { h.audio.paused = false; };
    await h.actions.play(); await flush();
    assert.equal(h.player.warmed(), 'C', 'Resume must restore next-song preparation');
    assert.equal(h.player.state().wantsPlayback, true);
  }
  {
    const h = harness();
    h.audio.play = async () => { throw Error('native resume rejected'); };
    await h.actions.play();
    assert.equal(h.player.state().wantsPlayback, false);
    assert.equal(h.player.state().playbackLoading, false);
    assert.equal(h.player.state().pendingTrackId, null);
    assert.equal(h.context.navigator.mediaSession.playbackState, 'paused');
    assert.match(h.nodes.get('statusDetail').textContent, /native resume rejected/);
  }
  for (const failure of [false, true]) {
    const h = harness(), native = deferred();
    h.audio.play = () => native.promise;
    const resume = h.actions.play();
    h.actions.pause();
    failure ? native.reject(Error('late rejection')) : native.resolve();
    await resume;
    assert.equal(h.player.state().wantsPlayback, false, 'Late resume must respect pause');
    assert.equal(h.prepared.length, 0);
  }
  {
    const h = harness(), native = deferred(), read = deferred();
    h.audio.play = () => native.promise;
    const resume = h.actions.play();
    h.player.source(() => read.promise);
    const skip = h.actions.nexttrack();
    native.reject(Error('old resume failed')); await resume;
    assert.equal(h.player.state().pendingTrackId, 'B');
    assert.equal(h.player.state().playbackLoading, true);
    assert.equal(h.player.state().wantsPlayback, true);
    h.audio.play = async () => {};
    read.resolve({ url: 'B.mp3', offline: true, blob: new Blob(['audio']) });
    await skip;
    assert.equal(h.player.state().currentTrackId, 'B');
  }
  {
    const h = harness(), native = deferred(); let calls = 0;
    h.audio.play = () => { calls++; return native.promise; };
    const resume = h.actions.play(); await h.actions.play();
    assert.equal(calls, 1, 'Repeated system Play must share the pending start');
    native.resolve(); await resume;
  }
  {
    const h = harness(), read = deferred();
    h.audio.paused = false;
    h.player.source(() => read.promise);
    const skip = h.actions.nexttrack();
    assert.equal(h.audio.paused, false, 'Reading the next song must not pause the current song');
    h.expire(12000); await skip;
    assert.equal(h.player.state().currentTrackId, 'A');
    assert.equal(h.audio.paused, false, 'A timed-out source read must retain current playback');
    assert.equal(h.player.state().playbackLoading, false);
  }
  {
    const h = harness({ nativeClock:true });
    const resume = h.actions.play(); await flush();
    assert.equal(h.player.state().playbackLoading, true, 'Resolved play without clock progress is still loading');
    h.expire(12000); await resume;
    assert.equal(h.player.state().playbackLoading, false);
    assert.equal(h.player.state().wantsPlayback, false);
    assert.equal(h.audio.paused, true);
    const retry = h.actions.play(); await flush();
    h.audio.currentTime += 1; h.emit('timeupdate'); await retry;
    assert.equal(h.player.state().wantsPlayback, true, 'Play must work again after a stalled start');
  }
  {
    const h = harness({ nativeClock:true });
    h.audio.play = () => new Promise(() => {});
    const resume = h.actions.play(); h.expire(12000); await resume;
    assert.equal(h.player.state().playbackLoading, false, 'An unresolved native play must not lock controls');
    assert.equal(h.audio.paused, true);
  }
  {
    const h = harness({ nativeClock:true });
    const resume = h.actions.play(); await flush();
    h.audio.currentTime = 1; h.expire(12000); await resume;
    assert.equal(h.player.confirmed(),true,'Deadline progress must enable background handoff');
    assert.equal(h.player.state().wantsPlayback, true, 'Delayed background progress events must not cause a false timeout');
  }
  {
    const h = harness({ nativeClock:true }), read = deferred();
    const resume = h.actions.play(); await flush();
    h.player.source(() => read.promise);
    const skip = h.actions.nexttrack(); await resume;
    assert.equal(h.audio.paused, true, 'A superseded native handoff must be cancelled before another source read');
    h.actions.pause(); await skip;
    assert.equal(h.player.state().wantsPlayback, false);
  }
  // src replacement can expose the previous resource's official position
  // until the browser processes the new load. Do not use it as the new baseline.
  for (const prepared of [false, true]) {
    for (const progressEvent of [false, true]) {
      const h = harness({ nativeClock:true });
      h.audio.currentTime = 180; h.audio.paused = false;
      if (prepared) h.player.prepare('B');
      const skip = h.actions.nexttrack(); await flush();
      h.audio.currentTime = .5;
      if (progressEvent) h.emit('timeupdate');
      h.expire(12000); await flush();
      assert.equal(h.player.state().currentTrackId, 'B', 'A playing replacement must not be skipped by a false deadline');
      await skip;
      assert.equal(h.audio.paused, false, 'A new song must not time out against the old song clock');
      assert.equal(h.player.state().wantsPlayback, true);
      assert.equal(h.player.state().playbackLoading, false);
    }
  }
  {
    const h = harness({ nativeClock:true });
    h.audio.currentTime = 180;
    const resume = h.actions.play(); await flush();
    h.expire(12000); await resume;
    assert.equal(h.audio.paused, true, 'A stalled resume must still require progress past its saved position');
  }
  // Background recovery compatibility module must never replace a pending source.
  {
    const h = harness({nativeClock:true });
    h.context.document.hidden = true;
    h.context.document.visibilityState = 'hidden';
    const recovery = fs.readFileSync('dist/music-player/ios-background-stall-recovery.js', 'utf8');
    const originalSource = h.audio.src;
    let nativeStarts = 0;
    h.audio.play = () => { nativeStarts += 1; h.audio.paused = false; return Promise.resolve(); };
    vm.runInContext(recovery, h.context);
    h.emit('waiting'); h.emit('stalled'); h.emit('loadedmetadata');
    h.expire(650);
    assert.equal(h.audio.src, originalSource, 'Recovery must not replace a source while native play is pending');
    assert.equal(nativeStarts, 0, 'Recovery must not issue an independent play request');
  }
  // The lock-screen status must not claim playing before the native clock advances.
  {
    const h = harness({nativeClock:true});
    const start = h.actions.play(); await flush();
    assert.notEqual(h.context.navigator.mediaSession.playbackState, 'playing', 'Pending native start must not be reported as playing');
    h.audio.currentTime = 1; h.emit('timeupdate'); await start;
    assert.equal(h.context.navigator.mediaSession.playbackState, 'playing', 'Progress confirms playback');
    h.actions.pause(); h.emit('pause');
    assert.equal(h.context.navigator.mediaSession.playbackState, 'paused', 'Pause clears playback confirmation');
  }
  // Shuffle-off must follow the list, including when a track starts in the middle.
  {
    const h = harness();
    h.player.view('ALL');
    await h.player.playTrack('B');
    assert.deepEqual(Array.from(h.player.queueSnapshot()), ['A','B','C'], 'Unshuffled queue must match visible list order');
    await h.actions.nexttrack();
    assert.equal(h.player.state().currentTrackId, 'C', 'Next must move to the next visible song');
    await h.actions.nexttrack();
    assert.equal(h.player.state().currentTrackId, 'A', 'Repeat all wraps only at the end');
  }
  // Playlist order, not library order, must be preserved when Shuffle is off.
  {
    const h = harness();
    h.player.playlist('GYM', ['C','A','B']);
    await h.player.playTrack('A');
    assert.deepEqual(Array.from(h.player.queueSnapshot()), ['C','A','B']);
    await h.actions.nexttrack();
    assert.equal(h.player.state().currentTrackId, 'B');
  }
  // Switching Shuffle off during playback restores the original sequence.
  {
    const h = harness();
    h.player.view('ALL');
    h.player.toggleShuffle();
    await h.player.playTrack('B');
    assert.equal(h.player.queueSnapshot()[0], 'B', 'Shuffle starts with the selected song');
    h.player.toggleShuffle();
    assert.deepEqual(Array.from(h.player.queueSnapshot()), ['A','B','C'], 'Disabling Shuffle restores displayed order');
    await h.actions.nexttrack();
    assert.equal(h.player.state().currentTrackId, 'C');
  }
  // A lock-screen Next must never show the old song's cover with the new title.
  {
    const h = harness(), parsed = deferred();
    h.player.artwork('blob:old-song-cover');
    h.context.navigator.mediaSession.metadata = { title: 'A', artwork: [{src:'blob:old-song-cover'}] };
    h.player.parser(() => parsed.promise);
    const skip = h.actions.nexttrack();
    await flush();
    const session = h.context.navigator.mediaSession;
    assert.equal(session.metadata.title, 'B', 'Target title is published at source handoff');
    assert.deepEqual(Array.from(session.metadata.artwork), [], 'Old artwork must be cleared while new art loads');
    h.emit('playing');
    assert.deepEqual(Array.from(session.metadata.artwork), [], 'Native playing must not reintroduce old artwork');
    await skip;
    parsed.resolve({artwork:{mime:'image/png',bytes:new Uint8Array([137,80,78,71])}});
    await flush();
    assert.equal(session.metadata.title, 'B');
    assert.equal(session.metadata.artwork.length, 1, 'New cover is published when parsed');
    assert.match(session.metadata.artwork[0].src, /^blob:/);
    assert.notEqual(session.metadata.artwork[0].src, 'blob:old-song-cover');
  }
  // Regression: iOS hidden natural completion dropped the native audio session.
  // The preloaded next song must take over *before* ended / pause, with no SW fetch.
  {
    const h = harness({nativeClock:true});
    let src='A.mp3';
    Object.defineProperty(h.audio,'src',{get:()=>src,set(value){src=value;h.audio.currentTime=0;h.audio.ended=false;}});
    const first=h.player.playTrack('A',true);await flush();
    h.audio.currentTime=.5;h.emit('timeupdate');await first;
    h.context.document.hidden=true;
    h.context.document.visibilityState='hidden';
    h.audio.duration=106.5;
    h.player.prepare('B');
    h.audio.currentTime=106.1;
    h.emit('timeupdate');
    assert.equal(h.player.state().currentTrackId,'B','Hidden near-end must immediately hand off to the prepared next song');
    assert.match(src,/^blob:/,'Hidden handoff must not fetch local-media-url through a suspended service worker');
    h.audio.currentTime=.5;h.emit('timeupdate');await flush();
    assert.equal(h.player.state().playbackLoading,false);
    assert.equal(h.audio.paused,false);
    assert.equal(h.player.state().wantsPlayback,true);
    assert.equal(h.player.state().currentTrackId,'B','No duplicate auto-advance is allowed');
    h.actions.pause();
  }
  // A non-prepared next item must not jump ahead or drop the current song.
  {
    const h=harness({nativeClock:true});
    const first=h.player.playTrack('A',true);await flush();
    h.audio.currentTime=.5;h.emit('timeupdate');await first;
    h.context.document.hidden=true;h.audio.duration=106.5;
    h.player.prepare('C');h.audio.currentTime=106.1;h.emit('timeupdate');
    assert.equal(h.player.state().currentTrackId,'A');
    h.actions.pause();h.emit('timeupdate');
    assert.equal(h.player.state().currentTrackId,'A','Pause must not trigger a delayed auto-skip');
  }
  // Repeat-one uses the native loop flag, not a once-per-generation seek.
  {
    const h=harness({nativeClock:true});
    const first=h.player.playTrack('A',true);await flush();
    h.audio.currentTime=.5;h.emit('timeupdate');await first;
    h.player.prepare('B');
    h.player.repeat('one');h.context.document.hidden=true;h.audio.duration=106.5;
    assert.equal(h.audio.loop,true);
    assert.equal(h.player.warmed(),undefined,'Repeat-one must not retain a different prepared track');
    const oldSrc=h.audio.src, reads=h.requests.length;
    for(let i=0;i<4;i++){
      h.audio.currentTime=106.1;h.emit('timeupdate');
      assert.equal(h.audio.currentTime,106.1,'Application must not seek before native loop');
      assert.equal(h.audio.loop,true);
      // Model the browser looping the original resource without an ended event.
      h.audio.currentTime=0;h.emit('timeupdate');
      h.audio.currentTime=.5;h.emit('timeupdate');
      assert.equal(h.audio.src,oldSrc);
      assert.equal(h.player.state().currentTrackId,'A');
      assert.equal(h.audio.paused,false);
    }
    assert.equal(h.requests.length,reads,'No additional song reads during loops');
    h.player.repeat('off');assert.equal(h.audio.loop,false);
    h.player.repeat('all');assert.equal(h.audio.loop,false);
    h.actions.pause();
  }
  // Unexpected ended or a native media error in repeat-one is a terminal
  // repeat failure, not permission to read or start another song.
  for(const event of ['ended','error']){
    const h=harness({preferences:[['musicPwaRepeatMode','one'],['musicPwaShuffle','false']]});
    await h.player.playTrack('A',true);
    assert.equal(h.audio.loop,true,'Loop must be set at track start');
    h.audio.ended=event==='ended';
    h.audio.play=()=>Promise.reject(Error('native replay rejected'));
    h.player.source(()=>{throw Error('No song read is allowed on repeat failure')});
    const oldSrc=h.audio.src,reads=h.requests.length;
    h.emit(event);await flush();
    assert.equal(h.player.state().currentTrackId,'A');
    assert.equal(h.audio.src,oldSrc);
    assert.equal(h.audio.paused,true);
    assert.equal(h.player.state().wantsPlayback,false);
    assert.equal(h.requests.length,reads);
    assert.equal(h.nodes.get('connectionLabel').textContent,'Repeat-one playback failed');
  }
  // A new session restores valid saved choices and safely defaults invalid ones.
  {
    const h=harness({preferences:[]});
    assert.equal(h.player.preferences().shuffle,true);
    assert.equal(h.player.preferences().repeatMode,'all');
    h.player.toggleShuffle();h.player.cycleRepeat();
    const restored=harness({preferences:[...h.storage]});
    assert.equal(restored.player.preferences().shuffle,false);
    assert.equal(restored.player.preferences().repeatMode,'one');
    assert.equal(restored.audio.loop,true);
    assert.equal(restored.nodes.get('shuffleBtn').attributes['aria-pressed'],'false');
    assert.equal(restored.nodes.get('repeatBtn').dataset.mode,'one');
    const invalid=harness({preferences:[['musicPwaRepeatMode','invalid'],['musicPwaShuffle','invalid']]});
    assert.equal(invalid.player.preferences().repeatMode,'all');
    assert.equal(invalid.player.preferences().shuffle,true);
    assert.equal(invalid.audio.loop,false);
    await restored.player.playTrack('B',true);
    assert.equal(restored.audio.loop,true);
    await restored.actions.nexttrack();
    assert.equal(restored.player.state().currentTrackId,'C','Explicit Next still works in repeat-one');
    assert.equal(restored.audio.loop,true);
  }
  console.log('PASS: four native loops without seek/reload, repeat failure stops, explicit Next, saved settings and startup restore');
  // Already-stalled hidden native start: user Next uses the stored blob in the
  // same player generation, not the service-worker URL or a second play loop.
  {
    const h=harness({nativeClock:true});
    h.context.document.hidden=true;h.audio.currentTime=0;h.audio.readyState=1;
    h.player.prepare('B');
    const next=h.actions.nexttrack();await flush();
    assert.match(h.audio.src,/^blob:/);
    h.audio.currentTime=.5;h.emit('timeupdate');await next;
    assert.equal(h.player.state().currentTrackId,'B');
    assert.equal(h.player.state().playbackLoading,false);
  }
  // Instrumentation must report real transition decisions without exposing IDs.
  {
    const h=harness({nativeClock:true});
    const first=h.player.playTrack('A',true);await flush();
    h.audio.currentTime=.5;h.emit('timeupdate');await first;
    h.context.document.hidden=true;h.audio.duration=106.5;
    h.player.prepare('C');
    h.audio.currentTime=106.1;h.emit('timeupdate');
    const missed=h.traces.find(e=>e.stage==='background-near-end-unprepared');
    assert(missed && missed.prefetchReady === true,'Near-end trace must identify prepared wrong item');
    assert.equal(missed.queueIndex,0);
    assert.equal(missed.repeat,'all');
    const next=h.actions.nexttrack();await flush();
    const transition=h.traces.find(e=>e.stage==='transition-requested'&&e.auto===false);
    assert.equal(transition.direction,1);
    assert.equal(transition.queueSize,3);
    assert.equal(transition.targetIndex,undefined);
    assert.equal(JSON.stringify(h.traces).includes('PRIVATE_TOKEN'),false);
    h.audio.currentTime=.5;h.emit('timeupdate');await next;
    assert(h.traces.some(e=>e.stage==='native-progress-confirmed'));
  }
  console.log('PASS: pending skip + Play, pause/start/resume prefetch, failed resume, late resolution/rejection after pause/skip, repeated Play, retained current song, source deadline, native clock stall/deadline/retry');
})().catch(error => { console.error(error); process.exitCode = 1; });
