(() => {
  'use strict';
  if (window.__lexiMusicPlayer) return;
  window.__lexiMusicPlayer = true;
  // Suppress retired media installers injected by a previously controlling worker.
  window.__lexiMediaControlsV6 = true;

  const DEFAULT_FOLDER_ID = '';
  const AUTO_SYNC_INTERVAL_MS = 15 * 60 * 1000;
  const SETTINGS_KEY = 'musicPwaSettings';
  const LIBRARY_KEY = 'musicPwaLibraryV2';
  const PLAYLISTS_KEY = 'musicPwaPlaylists';
  const CUSTOM_PLAYLISTS_KEY = 'musicPwaCustomPlaylists';
  const FAVORITES_KEY = 'musicPwaFavorites';
  const PLAYLIST_NAMES = ['GYM', 'FEEL GOOD', 'BOSSA'];
  const PLAYLIST_ALIASES = {
    GYM: ['GYM', '1 - GYM'],
    'FEEL GOOD': ['FEEL GOOD', '2 - FEEL GOOD', 'CHILL'],
    BOSSA: ['BOSSA', '3 - BOSSA', 'BOSSANOVA']
  };
  const SUPPORTED_MIMES = new Set(['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/flac', 'audio/x-flac']);

  const els = Object.fromEntries([
    'audio','connectionLabel','statusDetail','connectBtn','refreshBtn','settingsBtn','searchInput','downloadAllBtn','tabs','viewTitle','viewCount','shuffleBtn','selectBtn','downloadViewBtn','bulkBar','selectedCount','bulkSelectAllBtn','bulkDeselectAllBtn','bulkAddBtn','bulkRemoveBtn','bulkRemoveDownloadBtn','bulkCancelBtn','progressMessage','trackList','emptyState','player','nowTitle','nowMeta','nowStatus','playerFavoriteBtn','playerPlaylistBtn','seek','prevBtn','playBtn','nextBtn','repeatBtn','playlistDialog','playlistDialogTitle','playlistChoices','savePlaylistsBtn','settingsDialog','settingsForm','apiKeyInput','folderIdInput','exportBackupBtn','importBackupBtn','backupFileInput','saveSettingsBtn','trackTemplate'
  ].map(id => [id, id === 'audio' ? (window.LexiMusicAudio || document.getElementById(id)) : document.getElementById(id)]));

  // Older cached HTML may still use the previous input ID.
  if (!els.apiKeyInput) els.apiKeyInput = document.getElementById('clientIdInput');

  function ensureSelectionControls() {
    if (!els.bulkBar || (els.bulkSelectAllBtn && els.bulkDeselectAllBtn)) return;
    const actions = els.bulkBar.querySelector('.bulk-actions');
    if (!actions) return;
    if (!els.bulkSelectAllBtn) {
      const button = document.createElement('button');
      button.id = 'bulkSelectAllBtn';
      button.className = 'button secondary compact-button';
      button.textContent = 'Select all';
      actions.insertBefore(button, els.bulkAddBtn || actions.firstElementChild);
      els.bulkSelectAllBtn = button;
    }
    if (!els.bulkDeselectAllBtn) {
      const button = document.createElement('button');
      button.id = 'bulkDeselectAllBtn';
      button.className = 'button secondary compact-button';
      button.textContent = 'Deselect all';
      actions.insertBefore(button, els.bulkAddBtn || null);
      els.bulkDeselectAllBtn = button;
    }
  }
  ensureSelectionControls();

  let library = [];
  let offlineIds = new Set();
  let offlineBytes = 0;
  let playlists = loadPlaylists();
  let favorites = loadFavorites();
  let settings = loadSettings();
  let syncPending = false;
  let lastAutoSyncAttempt = 0;
  let libraryReady = false;
  let currentView = 'GYM';
  let currentTrackId = null;
  let currentObjectUrl = null;
  let currentArtworkUrl = null;
  let currentArtworkMime = 'image/jpeg';
  let queue = [];
  let queueOrder = [];
  let shuffle = localStorage.getItem('musicPwaShuffle') !== 'false';
  const savedRepeat = localStorage.getItem('musicPwaRepeatMode');
  let repeatMode = ['off', 'all', 'one'].includes(savedRepeat) ? savedRepeat : 'all';
  let dialogTrackIds = [];
  let dialogMode = 'single';
  let seekDragging = false;
  let selectionMode = false;
  let selectedIds = new Set();
  let playbackGeneration = 0;
  let playbackAbort = null;
  let pendingTrackId = null;
  let playbackLoading = false;
  let wantsPlayback = false;
  let continuousHandoffGeneration = -1;
  let lastUnpreparedHandoffGeneration = -1; // Diagnostics only; never gates playback.
  let prefetched = null;
  let dataOperations = Promise.resolve();
  let dataBusy = false;
  function runDataOperation(task) {
    const run = async () => {
      dataBusy = true;
      clearPrefetch();
      updateUtilityActions();
      try {
        library = readLibrary();
        playlists = loadPlaylists();
        favorites = loadFavorites();
        return await task();
      } finally { dataBusy = false; rebuildOfflineState(); render(); updateUtilityActions(); }
    };
    const locked = () => navigator.locks?.request ? navigator.locks.request('lexi-music-library', run) : run();
    const result = dataOperations.then(locked, locked);
    dataOperations = result.catch(() => {});
    return result;
  }

  function safeJson(value, fallback) {
    try { return JSON.parse(value); } catch { return fallback; }
  }

  function loadSettings() {
    const saved = safeJson(localStorage.getItem(SETTINGS_KEY) || '{}', {});
    // Do not reuse the legacy private folder configuration on the public-key path.
    return { apiKey: typeof saved?.apiKey === 'string' ? saved.apiKey.trim() : '',
      folderId: typeof saved?.apiKey === 'string' && typeof saved?.folderId === 'string' ? saved.folderId.trim() : DEFAULT_FOLDER_ID };
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  function driveConfigured(config = settings) {
    return /^[A-Za-z0-9_-]{20,}$/.test(config.apiKey) && /^[A-Za-z0-9_-]{10,}$/.test(config.folderId);
  }

  function migrateDriveSettings() {
    for (const key of ['musicPwaGoogleAccessToken', 'musicPwaGoogleAuthorized', 'musicPwaGoogleForceConsent']) localStorage.removeItem(key);
    saveSettings();
  }

  function readLibrary() {
    const saved = safeJson(localStorage.getItem(LIBRARY_KEY) || '[]', []);
    return Array.isArray(saved) ? saved.filter(x => x && typeof x.id === 'string') : [];
  }

  function saveLibrary() {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(library));
  }

  function upsertLibraryTrack(track) {
    const index = library.findIndex(x => x.id === track.id);
    if (index >= 0) library[index] = track;
    else library.push(track);
    saveLibrary();
  }

  function deleteLibraryTrack(id) {
    library = library.filter(track => track.id !== id);
    saveLibrary();
  }

  function loadPlaylists() {
    try {
      const saved = JSON.parse(localStorage.getItem(PLAYLISTS_KEY) || '{}');
      const migrated = {};
      for (const name of PLAYLIST_NAMES) {
        const ids = new Set();
        for (const alias of PLAYLIST_ALIASES[name]) {
          if (Array.isArray(saved[alias])) saved[alias].forEach(id => ids.add(id));
        }
        migrated[name] = [...ids];
      }
      localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(migrated));
      return migrated;
    } catch {
      return Object.fromEntries(PLAYLIST_NAMES.map(name => [name, []]));
    }
  }

  function savePlaylists() {
    localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(playlists));
  }

  function loadCustomPlaylists() {
    try {
      const saved = JSON.parse(localStorage.getItem(CUSTOM_PLAYLISTS_KEY) || '{}');
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch {
      return {};
    }
  }

  function playlistIds(name) {
    if (PLAYLIST_NAMES.includes(name)) return Array.isArray(playlists[name]) ? playlists[name] : [];
    const custom = loadCustomPlaylists();
    return Array.isArray(custom[name]) ? custom[name] : [];
  }

  function saveCustomPlaylist(name, ids) {
    const custom = loadCustomPlaylists();
    if (!Object.prototype.hasOwnProperty.call(custom, name)) return false;
    custom[name] = [...new Set((ids || []).filter(id => typeof id === 'string'))];
    localStorage.setItem(CUSTOM_PLAYLISTS_KEY, JSON.stringify(custom));
    return true;
  }

  function loadFavorites() {
    try {
      const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
      return Array.isArray(saved) ? [...new Set(saved.filter(id => typeof id === 'string'))] : [];
    } catch {
      return [];
    }
  }

  function saveFavorites() {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  }

  function isFavorite(id) {
    return favorites.includes(id);
  }

  function toggleFavorite(id) {
    if (!id) return;
    favorites = isFavorite(id) ? favorites.filter(x => x !== id) : [id, ...favorites];
    saveFavorites();
    updatePlayerFavoriteButton();
    render();
  }

  function audioStorage() {
    if (!window.LexiAudioStorage) throw new Error('Offline audio storage module is unavailable.');
    return window.LexiAudioStorage;
  }

  async function audioGet(id) {
    const storage = audioStorage();
    await storage.ready;
    return storage.get(id);
  }

  async function audioPut(value) {
    const storage = audioStorage();
    await storage.ready;
    return storage.put(value);
  }

  async function audioDelete(id) {
    const storage = audioStorage();
    await storage.ready;
    return storage.deleteKey(id);
  }

  function cleanTitle(name) {
    return String(name || '').replace(/\.(mp3|m4a|aac|flac|wav)$/i, '');
  }

  function bytes(n) {
    const x = Number(n || 0);
    if (!x) return '0 KB';
    if (x >= 1024 ** 3) return `${(x / 1024 ** 3).toFixed(2)} GB`;
    if (x >= 1024 ** 2) return `${(x / 1024 ** 2).toFixed(1)} MB`;
    return `${Math.round(x / 1024)} KB`;
  }

  function audioValueSize(value) {
    if (!value) return 0;
    if (value.__musicBytes instanceof ArrayBuffer) return value.__musicBytes.byteLength;
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size;
    return 0;
  }

  function audioRowIsCurrent(track, row) {
    if (!track || !row?.blob) return false;
    const actualSize = audioValueSize(row.blob);
    if (actualSize <= 0) return false;
    const expectedSize = Number(track.size || 0);
    if (expectedSize > 0 && actualSize !== expectedSize) return false;
    const trackModified = String(track.modifiedTime || '');
    const rowModified = String(row.modifiedTime || '');
    if (trackModified && rowModified && trackModified !== rowModified) return false;
    return true;
  }

  async function responseToAudioValue(response) {
    const type = response.headers.get('content-type') || 'application/octet-stream';
    return { __musicBytes: await response.arrayBuffer(), type };
  }

  function downloadedAudioUrl(track, value) {
    const standalone = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
    const controller = navigator.serviceWorker?.controller;
    if (standalone && controller && new URL(controller.scriptURL).pathname === '/music-player/sw.js') {
      tracePlayback('source:local-media-url');
      return new URL('./__offline_audio/' + encodeURIComponent(track.id), location.href).href;
    }
    tracePlayback('source:blob-fallback');
    return audioObjectUrl(value);
  }

  function audioObjectUrl(value) {
    if (value?.__musicBytes instanceof ArrayBuffer) {
      return URL.createObjectURL(new Blob([value.__musicBytes], { type: value.type || 'application/octet-stream' }));
    }
    return URL.createObjectURL(value);
  }

  function displayTitle(track) {
    return track?.metadata?.title || track?.title || cleanTitle(track?.name || '');
  }

  function displayArtist(track) {
    return track?.metadata?.artist || '';
  }

  function displayAlbum(track) {
    return track?.metadata?.album || '';
  }

  function displayMeta(track) {
    return [displayArtist(track), displayAlbum(track)].filter(Boolean).join(' • ');
  }

  function newestTimestamp(track) {
    return Date.parse(track.createdTime || track.modifiedTime || '') || 0;
  }

  function sortLibrary() {
    library.sort((a, b) => newestTimestamp(b) - newestTimestamp(a) || String(a.name || '').localeCompare(String(b.name || '')));
  }

  function setStatus(title, detail = '') {
    if (els.connectionLabel) els.connectionLabel.textContent = title;
    if (els.statusDetail) els.statusDetail.textContent = detail;
    updateUtilityActions();
  }

  function statusDetail() {
    return `${library.length} songs`;
  }

  function updateUtilityActions() {
    const online = navigator.onLine;
    if (els.connectBtn) els.connectBtn.classList.add('hidden');
    if (els.refreshBtn) els.refreshBtn.disabled = !online || dataBusy || syncPending;
    if (els.downloadAllBtn) els.downloadAllBtn.disabled = dataBusy;
    if (els.downloadViewBtn) els.downloadViewBtn.disabled = dataBusy;
    if (els.bulkRemoveDownloadBtn) els.bulkRemoveDownloadBtn.disabled = dataBusy;
    if (els.downloadAllBtn) els.downloadAllBtn.classList.remove('hidden');
  }

  function showProgress(text = '') {
    if (!els.progressMessage) return;
    els.progressMessage.textContent = text;
    els.progressMessage.classList.toggle('hidden', !text);
  }

  function rebuildOfflineState() {
    const index = audioStorage().getIndex?.() || {};
    const byId = new Map(library.map(track => [track.id, track]));
    offlineIds = new Set();
    offlineBytes = 0;
    for (const [id, meta] of Object.entries(index)) {
      const track = byId.get(id);
      const size = Number(meta?.size || 0);
      if (!track || size <= 0) continue;
      const trackModified = String(track.modifiedTime || '');
      const rowModified = String(meta?.modifiedTime || '');
      if (trackModified && rowModified && trackModified !== rowModified) continue;
      const expectedSize = Number(track.size || 0);
      if (expectedSize > 0 && expectedSize !== size) continue;
      offlineIds.add(id);
      offlineBytes += size;
    }
  }

  async function loadSavedLibrary() {
    library = readLibrary();
    sortLibrary();
    rebuildOfflineState();
    render();
    setStatus(navigator.onLine ? (driveConfigured() ? 'Library ready' : 'Drive setup required') : 'Offline mode', statusDetail());
  }

  // Never display the raw response, URL, file ID or key.
  const driveReasons = new Set([
    'rateLimitExceeded', 'userRateLimitExceeded', 'downloadQuotaExceeded', 'dailyLimitExceeded',
    'quotaExceeded', 'storageQuotaExceeded', 'fileNotDownloadable', 'cannotDownloadFile',
    'insufficientFilePermissions', 'insufficientPermissions', 'notFound', 'forbidden',
    'cannotDownloadAbusiveFile', 'abuseDetected', 'fileNotFound', 'authError', 'keyInvalid',
    'accessNotConfigured', 'backendError', 'internalError', 'API_KEY_INVALID',
    'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_SERVICE_BLOCKED', 'SERVICE_DISABLED',
    'RATE_LIMIT_EXCEEDED', 'RESOURCE_EXHAUSTED', 'PERMISSION_DENIED', 'UNAUTHENTICATED',
    'NOT_FOUND', 'INVALID_ARGUMENT', 'UNAVAILABLE'
  ]);

  function transferError(message, flags = {}) {
    return Object.assign(new Error(message), { transfer: true }, flags);
  }

  async function driveResponseError(response) {
    let body;
    try { body = (await response.json()).error; } catch { /* Keep the HTTP status. */ }
    const reason = [body?.details?.find?.(d => driveReasons.has(d?.reason))?.reason,
      body?.errors?.[0]?.reason, body?.status].find(code => driveReasons.has(code));
    const status = response.status;
    const transient = [408, 429, 500, 502, 503, 504].includes(status) ||
      ['rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED', 'backendError'].includes(reason);
    const wait = response.headers?.get('Retry-After');
    const retryAfter = wait ? (Number.isFinite(Number(wait)) ? Number(wait) * 1000 : Date.parse(wait) - Date.now()) : 0;
    const stop = status === 401 || ['dailyLimitExceeded', 'keyInvalid', 'accessNotConfigured',
      'API_KEY_INVALID', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_SERVICE_BLOCKED', 'SERVICE_DISABLED'].includes(reason);
    return transferError('Drive HTTP ' + status + (reason ? ' · ' + reason : ''), { transient, retryAfter, stop });
  }

  async function driveFetch(url, options = {}, config = settings) {
    if (!driveConfigured(config)) throw new Error('Open Settings and enter the Drive API key and folder ID.');
    const target = new URL(url);
    if (target.origin !== 'https://www.googleapis.com' || !target.pathname.startsWith('/drive/v3/')) throw new Error('Invalid Drive request.');
    const headers = new Headers(options.headers);
    headers.set('X-Goog-Api-Key', config.apiKey);
    let res;
    try {
      res = await fetch(target.toString(), {
        ...options, headers,
        cache: 'no-store',
        referrerPolicy: 'strict-origin-when-cross-origin',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000)
      });
    } catch (_) {
      // Do not expose a credential-bearing request URL in the UI or diagnostics.
      options.signal?.throwIfAborted();
      throw transferError('Drive network error or timeout.', { transient: true });
    }
    if (!res.ok) throw await driveResponseError(res);
    return res;
  }

  async function listDriveFolder(config = settings) {
    const folderId = config.folderId;
    const result = [];
    let pageToken = '';
    const seenPages = new Set();
    const seenIds = new Set();
    do {
      const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
      const fields = encodeURIComponent('nextPageToken,incompleteSearch,files(id,name,mimeType,size,createdTime,modifiedTime)');
      const page = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=1000&orderBy=name${page}`;
      let json;
      try { json = await (await driveFetch(url, {}, config)).json(); }
      catch (error) { throw error.transfer ? error : new Error('Drive listing could not be verified. Existing songs were kept.'); }
      if (json?.incompleteSearch || !Array.isArray(json?.files) ||
          json.files.some(file => !file || typeof file.id !== 'string' || !file.id.trim() || typeof file.name !== 'string' || !file.name.trim() ||
            typeof file.mimeType !== 'string' || !file.mimeType.trim() ||
            ((SUPPORTED_MIMES.has(file.mimeType) || /\.(mp3|m4a|aac|flac)$/i.test(file.name)) &&
              (!Number.isSafeInteger(Number(file.size)) || Number(file.size) <= 0 ||
               typeof file.modifiedTime !== 'string' || !file.modifiedTime.trim()))) ||
          (json.nextPageToken != null && typeof json.nextPageToken !== 'string')) {
        throw new Error('Drive returned an incomplete listing. Existing songs were kept.');
      }
      for (const file of json.files) {
        if (seenIds.has(file.id)) throw new Error('Drive returned duplicate files. Existing songs were kept.');
        seenIds.add(file.id);
      }
      result.push(...json.files);
      pageToken = json.nextPageToken || '';
      if (pageToken && seenPages.has(pageToken)) throw new Error('Drive returned a repeated page. Existing songs were kept.');
      if (pageToken) seenPages.add(pageToken);
    } while (pageToken);
    return result.filter(file => SUPPORTED_MIMES.has(file.mimeType) || /\.(mp3|m4a|aac|flac)$/i.test(file.name));
  }

  function cleanupCollections(removedIds) {
    if (!removedIds.length) return;
    const removed = new Set(removedIds);
    playlists = loadPlaylists();
    favorites = loadFavorites();
    for (const name of PLAYLIST_NAMES) playlists[name] = playlists[name].filter(id => !removed.has(id));
    savePlaylists();
    favorites = favorites.filter(id => !removed.has(id));
    saveFavorites();

    const custom = loadCustomPlaylists();
    let changed = false;
    for (const name of Object.keys(custom)) {
      if (!Array.isArray(custom[name])) continue;
      const next = custom[name].filter(id => !removed.has(id));
      if (next.length !== custom[name].length) {
        custom[name] = next;
        changed = true;
      }
    }
    if (changed) localStorage.setItem(CUSTOM_PLAYLISTS_KEY, JSON.stringify(custom));
  }

  function autoSyncEligible() {
    return libraryReady && navigator.onLine && document.visibilityState !== 'hidden' &&
      els.audio.paused && !playbackLoading && (!wantsPlayback || els.audio.ended) && driveConfigured();
  }

  function autoSyncIfDue(force = false) {
    if (!autoSyncEligible() || syncPending || dataBusy) return;
    if (!force && Date.now() - lastAutoSyncAttempt < AUTO_SYNC_INTERVAL_MS) return;
    return refreshFromDrive(true);
  }

  function refreshFromDrive(automatic = false) {
    if (syncPending || (automatic && !autoSyncEligible())) return;
    if (!navigator.onLine) { if (!automatic) setStatus('Offline mode', statusDetail()); return; }
    if (!driveConfigured()) { if (!automatic) setStatus('Drive setup required', 'Open Settings, then Advanced setup.'); return; }
    syncPending = true;
    lastAutoSyncAttempt = Date.now();
    updateUtilityActions();
    return runDataOperation(() => refreshFromDriveNow(automatic)).catch(() => {
      setStatus('Drive update incomplete', 'Saved downloads were kept. Try Refresh again.');
    }).finally(() => {
      syncPending = false;
      updateUtilityActions();
      // Playback may have started while an idle sync was finishing. Restore
      // the existing next-track preparation after the data lock is released.
      if (wantsPlayback && !playbackLoading && !els.audio.paused) warmNextTrack();
    });
  }

  async function refreshFromDriveNow(automatic = false) {
    const config = settings;
    const mayContinue = () => settings === config && navigator.onLine && (!automatic || autoSyncEligible());
    if (!mayContinue() || !driveConfigured(config)) return;
    try {
      showProgress('Refreshing from Google Drive…');
      const incoming = await listDriveFolder(config);
      if (!mayContinue()) { showProgress(''); return; }

      // Drive is authoritative only after a complete, validated listing.
      const incomingIds = new Set(incoming.map(file => file.id));
      const removedIds = library.filter(track => !incomingIds.has(track.id)).map(track => track.id);
      if (removedIds.length || !incoming.length) {
        // A public-key list can be empty when a folder is inaccessible. Confirm
        // the configured folder itself is readable, is a folder, and is not trashed.
        const url = new URL('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(config.folderId));
        url.searchParams.set('fields', 'id,mimeType,trashed');
        const folder = await (await driveFetch(url, {}, config)).json();
        if (folder?.id !== config.folderId || folder.mimeType !== 'application/vnd.google-apps.folder' || folder.trashed !== false) {
          throw new Error('Drive folder could not be verified. Existing songs were kept.');
        }
        if (!mayContinue()) { showProgress(''); return; }
      }
      // A folder change must never silently prune the previous library.
      const sourceKey = 'musicPwaLibraryFolder';
      const bound = localStorage.getItem(sourceKey);
      if (bound && bound !== config.folderId && library.length) {
        if (automatic) {
          showProgress('');
          setStatus('Confirm Drive folder', 'Tap Refresh to review the folder change.');
          return;
        }
        if (!confirm('Switch Drive folders? ' + removedIds.length + ' local songs and their playlist and Favorite entries will be removed. Drive files stay unchanged.')) {
          showProgress('');
          setStatus('Folder change cancelled', 'Existing songs were kept.');
          return;
        }
      }
      if (!mayContinue() || loadSettings().folderId !== config.folderId) return;
      await reconcileOfflineIndex();
      if (!mayContinue() || loadSettings().folderId !== config.folderId) return;
      localStorage.setItem(sourceKey, config.folderId);
      const oldMap = new Map(library.map(track => [track.id, track]));
      const removed = new Set(removedIds);
      const removedSuccessfully = new Set();
      let removalFailed = false;
      if (removed.has(currentTrackId) || removed.has(pendingTrackId)) pausePlayback();
      if (removed.has(currentTrackId)) {
        currentTrackId = null;
        releaseAudioSource();
        els.player.classList.add('hidden');
        if ('mediaSession' in navigator) {
          try { navigator.mediaSession.metadata = null; } catch {}
        }
      }
      // Keep a failed deletion in the library so a later sync can retry it.
      // Once a validated reconciliation starts, finish the local cleanup as a unit.
      for (const id of removedIds) {
        try { await audioDelete(id); removedSuccessfully.add(id); }
        catch (_) { removalFailed = true; }
      }
      if (removedSuccessfully.size) {
        library = library.filter(track => !removedSuccessfully.has(track.id));
        saveLibrary();
        cleanupCollections([...removedSuccessfully]);
        queue = queue.filter(id => !removedSuccessfully.has(id));
        queueOrder = queueOrder.filter(id => !removedSuccessfully.has(id));
        selectedIds = new Set([...selectedIds].filter(id => !removedSuccessfully.has(id)));
        dialogTrackIds = dialogTrackIds.filter(id => !removedSuccessfully.has(id));
      }
      for (const file of incoming) {
        const old = oldMap.get(file.id);
        const nextModifiedTime = file.modifiedTime || old?.modifiedTime || null;
        const sameRevision = !!old && old.modifiedTime === nextModifiedTime;
        oldMap.set(file.id, {
          id: file.id,
          name: file.name,
          title: cleanTitle(file.name),
          mimeType: file.mimeType,
          size: Number(file.size || old?.size || 0),
          createdTime: file.createdTime || old?.createdTime || null,
          modifiedTime: nextModifiedTime,
          metadata: sameRevision ? old?.metadata || null : null,
          metadataScanned: sameRevision ? !!old?.metadataScanned : false
        });
      }
      library = Array.from(oldMap.values()).filter(track => !removedSuccessfully.has(track.id));
      sortLibrary();
      saveLibrary();
      rebuildOfflineState();
      render();
      // Sync only the catalog. Offline transfers require an explicit download action.
      setStatus('Google Drive connected', statusDetail());
      showProgress('');
      if (removalFailed) {
        showProgress('');
        setStatus('Drive update incomplete', 'Some deleted songs could not be removed from this device. Refresh to retry.');
      } else if (!mayContinue()) showProgress('');
    } catch (error) {
      showProgress('');
      setStatus('Drive update incomplete', error.message);
    }
  }

  async function applyEmbeddedMetadata(track, audioValue, includeArtwork = false) {
    if (!track || !audioValue || !window.MusicMetadata?.parse) return {};
    const parsed = await window.MusicMetadata.parse(audioValue, track.mimeType || '', includeArtwork);
    const metadata = {
      title: parsed.title || track.metadata?.title || '',
      artist: parsed.artist || track.metadata?.artist || '',
      album: parsed.album || track.metadata?.album || ''
    };
    const hasText = metadata.title || metadata.artist || metadata.album;
    const changed = !track.metadataScanned || (hasText && JSON.stringify(metadata) !== JSON.stringify(track.metadata || {}));
    track.metadataScanned = true;
    if (hasText) track.metadata = metadata;
    if (changed && library.some(item => item.id === track.id && item.modifiedTime === track.modifiedTime)) upsertLibraryTrack(track);
    return parsed;
  }

  function checkDownloadConfig(config) {
    if (settings !== config || loadSettings().folderId !== config.folderId) {
      throw transferError('Drive setup changed. Refresh the library first.', { stop: true });
    }
  }

  async function downloadTrack(track, config) {
    const url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(track.id) + '?alt=media';
    for (let attempt = 0; ; attempt++) {
      checkDownloadConfig(config);
      if (!navigator.onLine) throw transferError('Device is offline.', { stop: true });
      try {
        const response = await driveFetch(url, {}, config);
        let value;
        try { value = await responseToAudioValue(response); }
        catch { throw transferError('Audio transfer interrupted.', { transient: true }); }
        const actual = audioValueSize(value);
        const expected = Number(track.size || 0);
        if (actual <= 0 || (expected > 0 && actual !== expected)) {
          throw transferError('Audio size mismatch (' + actual + ' of ' + expected + ' bytes).', { transient: true });
        }
        return value;
      } catch (error) {
        if (!error.transient) throw error;
        if (attempt >= 2 || error.retryAfter > 10000 || !navigator.onLine) {
          throw transferError(error.message + (error.retryAfter > 10000 ? ' Drive requested a longer wait.' : ''), { stop: true });
        }
        const delay = Math.max(error.retryAfter || 0, 1000 * 2 ** attempt + Math.random() * 500);
        showProgress('Retry ' + (attempt + 1) + '/2 · ' + error.message);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  async function reconcileOfflineIndex() {
    const storage = audioStorage();
    if (!storage.verifyIndexedAudio) return;
    const check = await storage.verifyIndexedAudio();
    // Re-read under the storage lock before pruning a potentially stale key.
    for (const id of check.missingIds) await audioGet(id);
    rebuildOfflineState();
  }

  function downloadTracks(tracks, doneMessage) {
    return runDataOperation(async () => {
      await reconcileOfflineIndex();
      return downloadTracksNow(tracks, doneMessage);
    }).catch(() => {
      const message = 'Local library or audio index unavailable. Check Settings → Storage.';
      setStatus('Drive download incomplete', message);
      alert(message);
    });
  }

  async function downloadTracksNow(tracks, doneMessage) {
    const config = settings;
    const bound = localStorage.getItem('musicPwaLibraryFolder');
    if (bound && bound !== config.folderId) {
      setStatus('Confirm Drive folder', 'Tap Refresh to review the folder change.');
      return;
    }
    const requested = new Set(tracks.map(track => track.id));
    const todo = library.filter(track => requested.has(track.id) && !offlineIds.has(track.id));
    if (!todo.length) {
      setStatus('Google Drive connected', statusDetail());
      showProgress('Everything in this view is already downloaded.');
      setTimeout(() => showProgress(''), 1800);
      return;
    }
    if (!navigator.onLine || !driveConfigured()) {
      setStatus('Drive download unavailable', 'Connect to the internet and check Settings. Saved downloads were kept.');
      return;
    }
    if (navigator.storage?.persist) {
      try { await navigator.storage.persist(); } catch {}
    }

    let saved = 0, failed = 0, warnings = 0, consecutive = 0;
    let first = '', last = '';
    for (let i = 0; i < todo.length; i++) {
      const track = todo[i];
      showProgress('Downloading ' + (i + 1) + ' of ' + todo.length + ': ' + displayTitle(track));
      let value;
      try {
        value = await downloadTrack(track, config);
        checkDownloadConfig(config);
        try { await audioPut({ id: track.id, blob: value, modifiedTime: track.modifiedTime || null }); }
        catch (error) {
          throw transferError(error.name === 'QuotaExceededError' ? 'Device storage quota exceeded.' :
            'Local audio database write failed.', { stop: true });
        }
      } catch (error) {
        failed++;
        const detail = error.transfer ? error.message : 'Unexpected audio processing failure.';
        if (!first) first = detail;
        consecutive = last === detail ? consecutive + 1 : 1;
        last = detail;
        if (!error.transfer || error.stop || consecutive >= 3) break;
        continue;
      }
      consecutive = 0;
      offlineIds.add(track.id);
      offlineBytes += audioValueSize(value);
      saved++;
      // A tag failure does not undo a committed audio write.
      try { await applyEmbeddedMetadata(track, value, false); } catch { warnings++; }
      render();
    }
    const warning = warnings ? ' Tags unavailable for ' + warnings + ' saved song(s).' : '';
    if (failed) {
      const detail = last + (first !== last ? ' First error: ' + first : '');
      const summary = saved + ' saved, ' + failed + ' failed, ' + (todo.length - saved - failed) + ' untried.';
      showProgress('');
      setStatus('Drive download incomplete', detail);
      alert('Drive download incomplete\n' + detail + '\n' + summary + ' Saved audio kept.' + warning);
      return;
    }
    setStatus('Google Drive connected', statusDetail());
    showProgress(doneMessage + warning);
    setTimeout(() => showProgress(''), 2500);
  }

  async function downloadAll() {
    if (library.length) await downloadTracks(library, `Offline ready: ${library.length} songs available on this device.`);
  }

  async function downloadCurrentView() {
    const rows = currentTracks();
    if (!rows.length) return;
    const label = currentView === 'FAVORITES' ? 'Favorites' : currentView;
    await downloadTracks(rows, `${label} is available offline.`);
  }

  function currentTracks() {
    let rows;
    if (currentView === 'ALL') rows = [...library];
    else if (currentView === 'DOWNLOADED') rows = library.filter(track => offlineIds.has(track.id));
    else if (currentView === 'FAVORITES') rows = favorites.map(id => library.find(track => track.id === id)).filter(Boolean);
    else rows = playlistIds(currentView).map(id => library.find(track => track.id === id)).filter(Boolean);

    const q = (els.searchInput?.value || '').trim().toLowerCase();
    if (q) rows = rows.filter(track => [displayTitle(track), displayArtist(track), displayAlbum(track)].join(' ').toLowerCase().includes(q));
    return rows;
  }

  function updateBulkBar() {
    const hasDownloadedSelection = [...selectedIds].some(id => offlineIds.has(id));
    const visibleIds = currentTracks().map(track => track.id);
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selectedIds.has(id));
    els.selectedCount.textContent = `${selectedIds.size} selected`;
    els.bulkBar.classList.toggle('hidden', !selectionMode);
    if (els.bulkSelectAllBtn) els.bulkSelectAllBtn.disabled = !visibleIds.length || allVisibleSelected;
    if (els.bulkDeselectAllBtn) els.bulkDeselectAllBtn.disabled = !selectedIds.size;
    els.bulkRemoveBtn.classList.toggle('hidden', currentView === 'ALL' || currentView === 'DOWNLOADED');
    els.bulkRemoveBtn.textContent = currentView === 'FAVORITES' ? 'Remove favorite' : 'Remove from playlist';
    els.bulkRemoveDownloadBtn.classList.toggle('hidden', !hasDownloadedSelection);
    els.selectBtn.textContent = selectionMode ? 'Done' : 'Select';
  }

  function setSelectionMode(on) {
    selectionMode = on;
    if (!on) selectedIds.clear();
    updateBulkBar();
    render();
  }

  function toggleSelection(id) {
    selectedIds.has(id) ? selectedIds.delete(id) : selectedIds.add(id);
    updateBulkBar();
    render();
  }

  function selectAllVisible() {
    currentTracks().forEach(track => selectedIds.add(track.id));
    updateBulkBar();
    render();
  }

  function deselectAll() {
    selectedIds.clear();
    updateBulkBar();
    render();
  }

  function viewTitle() {
    if (currentView === 'ALL') return 'All songs';
    if (currentView === 'DOWNLOADED') return 'Downloaded';
    if (currentView === 'FAVORITES') return 'Favorites';
    return currentView;
  }

  function render() {
    updateUtilityActions();
    if (selectionMode) updateBulkBar();
    const rows = currentTracks();
    els.viewTitle.textContent = viewTitle();
    els.viewCount.textContent = currentView === 'DOWNLOADED'
      ? `${rows.length} song${rows.length === 1 ? '' : 's'} • ${bytes(offlineBytes)} offline audio`
      : `${rows.length} song${rows.length === 1 ? '' : 's'}`;
    els.downloadViewBtn.classList.toggle('hidden', currentView === 'ALL' || currentView === 'DOWNLOADED');
    els.trackList.innerHTML = '';
    els.emptyState.classList.toggle('hidden', rows.length > 0);

    rows.forEach((track, index) => {
      const node = els.trackTemplate.content.firstElementChild.cloneNode(true);
      node.dataset.id = track.id;
      if (track.id === currentTrackId) node.classList.add('playing');
      if (selectionMode) node.classList.add('selecting');
      if (selectedIds.has(track.id)) node.classList.add('selected');
      node.querySelector('.track-index').textContent = index + 1;
      node.querySelector('.track-title').textContent = displayTitle(track);
      node.querySelector('.track-meta').textContent = displayMeta(track);

      const favoriteButton = node.querySelector('.track-favorite');
      favoriteButton.textContent = isFavorite(track.id) ? '♥' : '♡';
      favoriteButton.classList.toggle('active', isFavorite(track.id));
      favoriteButton.setAttribute('aria-label', isFavorite(track.id) ? 'Remove from Favorites' : 'Add to Favorites');
      const offlineBadge = node.querySelector('.offline-badge');
      offlineBadge.textContent = '✓';
      offlineBadge.classList.toggle('visible', offlineIds.has(track.id));
      node.querySelector('.select-glyph').textContent = selectedIds.has(track.id) ? '✓' : '○';

      const primaryAction = () => selectionMode ? toggleSelection(track.id) : playTrack(track.id);
      node.querySelector('.track-play').addEventListener('click', primaryAction);
      node.querySelector('.track-body').addEventListener('click', primaryAction);
      favoriteButton.addEventListener('click', () => selectionMode ? toggleSelection(track.id) : toggleFavorite(track.id));
      node.querySelector('.track-menu').addEventListener('click', () => {
        if (selectionMode) toggleSelection(track.id);
        else openPlaylistDialog([track.id], 'single');
      });
      els.trackList.appendChild(node);
    });
  }

  function shuffled(ids) {
    const copy = [...ids];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function buildQueue(trackId) {
    clearPrefetch();
    let ids = currentTracks().map(track => track.id);
    if (!ids.includes(trackId)) ids = library.map(track => track.id);
    const rest = ids.filter(id => id !== trackId);
    queueOrder = [...ids];
    queue = shuffle ? [trackId, ...shuffled(rest)] : [...ids];
  }

  function queueIndex() {
    return queue.indexOf(currentTrackId);
  }

  function toggleShuffle() {
    clearPrefetch();
    shuffle = !shuffle;
    localStorage.setItem('musicPwaShuffle', String(shuffle));
    els.shuffleBtn.setAttribute('aria-pressed', String(shuffle));
    if (!currentTrackId) return;
    if (shuffle) {
      const index = queueIndex();
      const history = index >= 0 ? queue.slice(0, index + 1) : [currentTrackId];
      const future = index >= 0 ? queue.slice(index + 1) : [];
      queue = [...history, ...shuffled(future)];
    } else {
      // Restore the order captured when playback started, not the shuffled history.
      const available = new Set(library.map(track => track.id));
      const ordered = queueOrder.filter(id => available.has(id));
      if (ordered.includes(currentTrackId)) queue = ordered;
    }
    if (!playbackLoading) warmNextTrack();
  }

  async function sourceForTrack(track, signal) {
    const cached = prefetched?.id === track.id ? await prefetched.row : await audioGet(track.id);
    signal?.throwIfAborted();
    if (audioRowIsCurrent(track, cached)) {
      return { url: downloadedAudioUrl(track, cached.blob), offline: true, stale: false, blob: cached.blob };
    }
    if (cached?.blob && (!navigator.onLine || !driveConfigured())) {
      return { url: downloadedAudioUrl(track, cached.blob), offline: true, stale: true, blob: cached.blob };
    }
    if (!navigator.onLine) throw new Error('This song is not downloaded. Connect to the internet or download it before the flight.');
    if (!driveConfigured()) throw new Error('Open Settings and enter the Drive API key and folder ID.');

    showProgress(`Loading ${displayTitle(track)} from Drive…`);
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(track.id)}?alt=media`;
    try {
      const audioValue = await responseToAudioValue(await driveFetch(url, { signal }));
      signal?.throwIfAborted();
      showProgress('');
      return { url: audioObjectUrl(audioValue), offline: false, stale: false, blob: audioValue };
    } catch (error) {
      signal?.throwIfAborted();
      if (!cached?.blob) throw error;
      showProgress('');
      return { url: downloadedAudioUrl(track, cached.blob), offline: true, stale: true, blob: cached.blob };
    }
  }

  function setCurrentArtwork(parsed) {
    if (!parsed?.artwork?.bytes?.length) { currentArtworkUrl = null; currentArtworkMime = 'image/jpeg'; return null; }
    try {
      const mime = parsed.artwork.mime || 'image/jpeg';
      const nextUrl = URL.createObjectURL(new Blob([parsed.artwork.bytes], { type: mime }));
      currentArtworkUrl = nextUrl;
      currentArtworkMime = mime;
      return currentArtworkUrl;
    } catch {
      return currentArtworkUrl;
    }
  }

  function pausePlayback() {
    tracePlayback('pause-requested');
    wantsPlayback = false;
    playbackGeneration += 1;
    playbackAbort?.abort();
    playbackAbort = null;
    pendingTrackId = null;
    playbackLoading = false;
    els.audio.pause();
    playbackConfirmed = false;
    updatePlayButton();
  }

  function releaseAudioSource() {
    els.audio.removeAttribute('src');
    els.audio.load();
    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }

  function tracePlayback(stage, details = {}) {
    // Identifiers, titles, URLs, credentials and file contents never enter logs.
    window.LexiMusicDiagnostics?.record(stage, {
      generation: playbackGeneration,
      queueIndex: queue.indexOf(currentTrackId),
      queueSize: queue.length,
      repeat: repeatMode,
      shuffle,
      loading: playbackLoading,
      confirmed: playbackConfirmed,
      wants: wantsPlayback,
      pending: !!pendingTrackId,
      prefetched: !!prefetched,
      prefetchReady: !!prefetched?.source,
      ...details
    });
  }
  function clearPrefetch() {
    if (prefetched?.source?.url && prefetched.source.url !== currentObjectUrl) URL.revokeObjectURL(prefetched.source.url);
    prefetched = null;
  }

  function warmNextTrack() {
    if (repeatMode === 'one' || dataBusy || !currentTrackId || !queue.length) return;
    const i = queue.indexOf(currentTrackId);
    const id = queue[i + 1] || (repeatMode === 'all' ? queue[0] : null);
    if (!id || id === currentTrackId || !offlineIds.has(id) || prefetched?.id === id) return;
    // Core owns the exact queue; warm only one already-downloaded row.
    clearPrefetch();
    const entry = { id, source: null, row: audioGet(id).catch(() => null) };
    prefetched = entry;
    entry.row.then(row => {
      if (prefetched !== entry || !row?.blob) return;
      const stale = !audioRowIsCurrent(library.find(track => track.id === id), row);
      if (stale && navigator.onLine && driveConfigured()) return;
      entry.source = {url:downloadedAudioUrl(library.find(track => track.id === id), row.blob),offline:true,stale,blob:row.blob};
      entry.artwork = window.MusicMetadata?.parse(row.blob, library.find(track => track.id === id)?.mimeType || '', true).catch(() => null);
      if (entry.artwork) entry.source.artwork = entry.artwork;
      tracePlayback('next-source-prepared');
    }).catch(() => tracePlayback('next-source-preparation-failed'));
  }

  function claimPlaybackSession() {
    // Declare music playback directly. Do not wrap play(), create a second
    // audio element, or cycle ambient categories during a track handoff.
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    els.audio.muted = false;
    installMediaControls();
  }

  let playbackConfirmed = false;

  async function playTrack(id, preserveQueue = false) {
    const track = library.find(item => item.id === id);
    if (!track) return false;
    if (!preserveQueue) buildQueue(id);
    const generation = ++playbackGeneration;
    tracePlayback('track-request', {targetIndex: queue.indexOf(id), targetOffline: offlineIds.has(id)});
    playbackAbort?.abort();
    const controller = new AbortController();
    playbackAbort = controller;
    pendingTrackId = id;
    playbackLoading = true;
    wantsPlayback = true;
    // Keep the current song audible while an unprepared source is read.
    // Assigning the replacement src ends it.
    const previous = { id: currentTrackId, url: currentObjectUrl, artwork: currentArtworkUrl, mime: currentArtworkMime };
    let playbackSucceeded = false;
    let source = null;
    let assigned = false;
    let retiredUrl = null;
    try {
      if (prefetched?.id === id && prefetched.source) {
        source = prefetched.source;
        prefetched.source = null; // Ownership moves to the active audio source.
        clearPrefetch();
        tracePlayback('prepared-source-handoff');
      } else {
        tracePlayback('source-read-start');
        source = await withPlaybackDeadline(() => sourceForTrack(track, controller.signal), controller.signal, 'Reading the next song timed out.');
        tracePlayback('source-read-complete');
      }
      if (generation !== playbackGeneration || !wantsPlayback) return null;
      // In a hidden iOS PWA the local-media service worker can stop supplying
      // bytes once the prior native session has ended or stalled. For this
      // specific recovery handoff, use the already-read download directly.
      // Never run an independent recovery play() or change another generation's src.
      if (document.hidden && source.offline && source.blob &&
          (els.audio.ended || (!playbackConfirmed && els.audio.currentTime < 0.1 && els.audio.readyState < 3)) &&
          !source.url.startsWith('blob:')) {
        source.url = audioObjectUrl(source.blob);
        tracePlayback('background-blob-source');
      }
      const previousUrl = currentObjectUrl;
      currentObjectUrl = source.url;
      currentTrackId = id;
      // Never publish the previous track's artwork with the new track title.
      currentArtworkUrl = null;
      currentArtworkMime = 'image/jpeg';
      updateMediaSession(track, null);
      // Reuse the original user-authorized element. A prepared download must
      // request native playback in this Media Session callback, before UI work.
      playbackConfirmed = false;
      els.audio.loop = repeatMode === 'one';
      els.audio.src = source.url;
      assigned = true;
      if (previousUrl !== source.url) retiredUrl = previousUrl;
      claimPlaybackSession();
      tracePlayback('play-request');
      // A replacement starts at zero; currentTime can still expose the old
      // resource position until its asynchronous load has been processed.
      const playback = startNativePlayback(controller.signal, 0);
      playback.catch(() => {});
      els.nowTitle.textContent = displayTitle(track);
      els.nowMeta.textContent = [displayArtist(track), displayAlbum(track)].filter(Boolean).join(' • ');
      els.nowMeta.classList.toggle('hidden', !els.nowMeta.textContent);
      els.nowStatus.textContent = source.stale ? 'Playing saved older copy' : source.offline ? 'Playing offline' : 'Playing from Drive';
      els.player.classList.remove('hidden');
      updatePlayerFavoriteButton();
      render();
      // Publish artwork independently of a pending native play promise.
      const parse = source.artwork || (source.stale && window.MusicMetadata?.parse
        ? window.MusicMetadata.parse(source.blob, track.mimeType || '', true)
        : applyEmbeddedMetadata(track, source.blob, true));
      Promise.resolve(parse).then(parsed => {
        if (generation !== playbackGeneration) return;
        const previousArtwork = currentArtworkUrl;
        const artwork = setCurrentArtwork(parsed);
        els.nowTitle.textContent = displayTitle(track);
        els.nowMeta.textContent = [displayArtist(track), displayAlbum(track)].filter(Boolean).join(' • ');
        els.nowMeta.classList.toggle('hidden', !els.nowMeta.textContent);
        updateMediaSession(track, artwork, currentArtworkMime);
        window.dispatchEvent(new Event('lexi-artwork-updated'));
        tracePlayback('artwork-published');
        // Keep the previous URL valid until replacement metadata is published.
        if (playbackSucceeded && previousArtwork && previousArtwork !== artwork) URL.revokeObjectURL(previousArtwork);
      }).catch(error => console.warn('Optional metadata unavailable', error));
      try {
        await playback;
      } catch (error) {
        // The standalone worker can fail to serve a valid IndexedDB download.
        // Retry the same bytes on the same native element, never a new queue item.
        if (generation !== playbackGeneration || controller.signal.aborted || !wantsPlayback ||
            !source.offline || !source.blob || !source.url.includes('/__offline_audio/') ||
            error.name === 'NotAllowedError' || error.name === 'AbortError') throw error;
        const fallbackUrl = audioObjectUrl(source.blob);
        source.url = fallbackUrl;
        currentObjectUrl = fallbackUrl;
        playbackConfirmed = false;
        els.audio.src = fallbackUrl;
        tracePlayback('local-media-blob-retry');
        await startNativePlayback(controller.signal, 0);
      }
      tracePlayback('play-resolved');
      if (retiredUrl) { URL.revokeObjectURL(retiredUrl); retiredUrl = null; }
      if (generation !== playbackGeneration) return null;
      playbackSucceeded = true;
      if (previous.artwork && previous.artwork !== currentArtworkUrl) URL.revokeObjectURL(previous.artwork);
      pendingTrackId = null;
      playbackLoading = false;
      warmNextTrack();
      updatePlayButton();
      return true;
    } catch (error) {
      tracePlayback('play-failed:' + (error.name || 'Error'));
      if (generation !== playbackGeneration || controller.signal.aborted) return null;
      pendingTrackId = null;
      playbackLoading = false;
      controller.abort();
      if (!assigned && previous.id) {
        // Reading failed before touching the audio.
        // Restore the UI/session to the song that still owns the audio element.
        currentTrackId = previous.id;
        currentObjectUrl = previous.url;
        retiredUrl = null;
        if (source && source.url !== previous.url) URL.revokeObjectURL(source.url);
        if (currentArtworkUrl && currentArtworkUrl !== previous.artwork) URL.revokeObjectURL(currentArtworkUrl);
        currentArtworkUrl = previous.artwork;
        currentArtworkMime = previous.mime;
        playbackGeneration += 1;
        const kept = library.find(item => item.id === previous.id);
        if (kept) {
          els.nowTitle.textContent = displayTitle(kept);
          els.nowMeta.textContent = [displayArtist(kept), displayAlbum(kept)].filter(Boolean).join(' • ');
          els.nowMeta.classList.toggle('hidden', !els.nowMeta.textContent);
          updateMediaSession(kept);
        }
        wantsPlayback = !els.audio.paused && !els.audio.ended;
        els.nowStatus.textContent = wantsPlayback ? 'Current song kept playing' : 'Paused · tap Play to retry';
        setStatus('Could not switch songs', error.message);
        showProgress('');
        render();
        updatePlayerFavoriteButton();
        updatePlayButton();
        return null;
      }
      els.audio.pause();
      showProgress('');
      setStatus('Playback could not start', error.message);
      wantsPlayback = false;
      els.nowStatus.textContent = error.message;
      updatePlayButton();
      return false;
    } finally {
      if (source && !assigned) URL.revokeObjectURL(source.url);
      if (retiredUrl) URL.revokeObjectURL(retiredUrl);
    }
  }

  function withPlaybackDeadline(task, signal, message, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', aborted);
        error ? reject(error) : resolve(value);
      };
      const aborted = () => finish(new DOMException('Playback cancelled', 'AbortError'));
      const timer = setTimeout(() => {
        tracePlayback('playback-deadline');
        finish(new Error(message));
      }, timeoutMs);
      signal?.addEventListener('abort', aborted, { once: true });
      if (signal?.aborted) { aborted(); return; }
      try { Promise.resolve(task()).then(value => finish(null, value), error => finish(error)); }
      catch (error) { finish(error); }
    });
  }

  function startNativePlayback(signal, initialTime = els.audio.currentTime || 0) {
    // A resolved play() alone does not prove that iOS is advancing the audio.
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        for (const type of ['timeupdate', 'playing']) els.audio.removeEventListener(type, progress);
        els.audio.removeEventListener('error', failed);
        signal?.removeEventListener('abort', aborted);
        error ? reject(error) : resolve();
      };
      const advanced = () => !els.audio.paused && els.audio.currentTime > initialTime + 0.05;
      const progress = () => {
        if (advanced()) {
          playbackConfirmed = true;
          tracePlayback('native-progress-confirmed');
          updatePlayButton();
          finish();
        }
      };
      const failed = () => finish(new Error('The audio could not be played. Tap Play to retry.'));
      const aborted = () => {
        // Cancel the previous native start before a newer skip owns the player.
        els.audio.pause();
        finish(new DOMException('Playback cancelled', 'AbortError'));
      };
      const timer = setTimeout(() => {
        // Check the native clock even when background progress events were delayed.
        if (advanced()) { progress(); return; }
        tracePlayback('playback-deadline');
        finish(new Error('Playback did not start. Tap Play to retry.'));
      }, 12000);
      for (const type of ['timeupdate', 'playing']) els.audio.addEventListener(type, progress);
      els.audio.addEventListener('error', failed);
      signal?.addEventListener('abort', aborted, { once: true });
      if (signal?.aborted) { aborted(); return; }
      try { Promise.resolve(els.audio.play()).then(progress, error => finish(error)); }
      catch (error) { finish(error); }
    });
  }

  async function resumePlayback() {
    // A system Play action must not replace an in-flight skip with the old track.
    if (playbackLoading) return;
    if (!currentTrackId || !els.audio.src) return playTrack(currentTrackId || library[0]?.id, !!currentTrackId);
    if (els.audio.readyState < 3 || els.audio.error) return playTrack(currentTrackId, true);
    const generation = playbackGeneration;
    tracePlayback('resume-requested');
    const controller = new AbortController();
    playbackAbort = controller;
    wantsPlayback = true;
    playbackConfirmed = false;
    playbackLoading = true;
    pendingTrackId = currentTrackId;
    claimPlaybackSession();
    try {
      await startNativePlayback(controller.signal);
      if (generation !== playbackGeneration) return;
      tracePlayback('resume-confirmed');
      warmNextTrack();
    } catch (error) {
      if (generation !== playbackGeneration) return;
      tracePlayback('resume-failed');
      controller.abort();
      els.audio.pause();
      wantsPlayback = false;
      setStatus('Playback could not resume', error.message);
    } finally {
      // A late native play result must not overwrite a newer pause or skip.
      if (generation === playbackGeneration) {
        playbackLoading = false;
        pendingTrackId = null;
        updatePlayButton();
      }
    }
  }

  function togglePlayback() {
    return playbackLoading || !els.audio.paused ? pausePlayback() : resumePlayback();
  }

  function updateMediaSession(track, artworkUrl = currentArtworkUrl, artworkMime = currentArtworkMime) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: displayTitle(track),
        artist: displayArtist(track) || 'MUSIC',
        album: displayAlbum(track) || (currentView === 'ALL' ? 'Library' : viewTitle()),
        artwork: artworkUrl ? [{ src: artworkUrl, type: artworkMime }] : []
      });
    } catch {}
  }

  async function advanceTrack(direction, auto = false) {
    tracePlayback('transition-requested', {direction, auto});
    if (auto && repeatMode === 'one') {
      // Native looping should not emit ended. Treat an unexpected end as a
      // repeat failure; never reload or fall through to the queue.
      stopRepeatWithError();
      return;
    }
    queue = queue.filter(id => library.some(track => track.id === id));
    if (!queue.length) return;
    const anchor = pendingTrackId || currentTrackId;
    const index = queue.indexOf(anchor);
    if (direction > 0 && index === queue.length - 1 && repeatMode === 'all' && shuffle && queue.length > 1) {
      queue = [anchor, ...shuffled(queue.filter(id => id !== anchor))];
    }
    const start = queue.indexOf(anchor);
    const candidates = [];
    for (let step = 1; step <= queue.length; step += 1) {
      const raw = start + step * direction;
      if ((raw < 0 || raw >= queue.length) && repeatMode !== 'all') break;
      candidates.push(queue[(raw % queue.length + queue.length) % queue.length]);
    }
    for (const id of candidates) {
      const result = await playTrack(id, true);
      if (result === true || result === null) return;
    }
    if (candidates.length) {
      tracePlayback('transition-exhausted', {direction, auto});
      setStatus('No playable songs in this queue', 'Download the songs or tap Refresh to connect Google Drive.');
    }
  }

  // iOS can suspend the local-media fetch pipeline after the audio element
  // emits pause/ended while the app is hidden. Handoff the *prepared* next
  // download just before natural completion, while the authorized native
  // element is still playing. Leave normal visible and unprepared ends alone.
  function bridgeHiddenNaturalEnd() {
    if (!document.hidden || playbackLoading || !wantsPlayback || !playbackConfirmed ||
        els.audio.paused || els.audio.ended || seekDragging) return;
    const duration = els.audio.duration;
    if (!Number.isFinite(duration) || duration < 4 ||
        duration - els.audio.currentTime > 0.65 || duration <= els.audio.currentTime ||
        continuousHandoffGeneration === playbackGeneration) return;
    if (repeatMode === 'one') return;
    const index = queue.indexOf(currentTrackId);
    const id = index < 0 ? null : queue[index + 1] || (repeatMode === 'all' ? queue[0] : null);
    if (!id || id === currentTrackId || prefetched?.id !== id || !prefetched.source) {
      if (lastUnpreparedHandoffGeneration !== playbackGeneration) {
        lastUnpreparedHandoffGeneration = playbackGeneration;
        tracePlayback('background-near-end-unprepared');
      }
      return;
    }
    // Avoid a fresh service-worker media fetch after background audio focus is lost.
    // The source bytes are already available from our single-song prefetch.
    if (prefetched.source.offline && prefetched.source.blob && !prefetched.source.url.startsWith('blob:')) {
      prefetched.source.url = audioObjectUrl(prefetched.source.blob);
      tracePlayback('background-prepared-blob-source');
    }
    continuousHandoffGeneration = playbackGeneration;
    tracePlayback('background-continuous-handoff');
    nextTrack(true);
  }

  function stopRepeatWithError() {
    tracePlayback('repeat-one-failed');
    pausePlayback();
    const message = 'Repeat-one playback stopped. Tap Play to retry this song.';
    setStatus('Repeat-one playback failed', message);
    els.nowStatus.textContent = message;
    updatePlayButton();
  }

  function handleNaturalEnd() {
    tracePlayback('natural-end');
    if (!playbackLoading && wantsPlayback && els.audio.ended) return nextTrack(true);
  }

  function handleRepeatError() {
    if (repeatMode === 'one' && !playbackLoading && wantsPlayback && currentTrackId) stopRepeatWithError();
  }

  function nextTrack(auto = false) { return advanceTrack(1, auto); }
  function prevTrack(system = false) {
    if (!system && !playbackLoading && els.audio.currentTime > 3) { els.audio.currentTime = 0; return; }
    return advanceTrack(-1);
  }

  function openPlaylistDialog(trackIds, mode = 'single') {
    dialogTrackIds = [...trackIds];
    dialogMode = mode;
    els.playlistDialogTitle.textContent = mode === 'add' ? `Add ${trackIds.length} songs to playlists` : 'Song options';
    els.playlistChoices.innerHTML = '';

    for (const name of PLAYLIST_NAMES) {
      const label = document.createElement('label');
      label.className = 'playlist-choice';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = name;
      checkbox.checked = mode === 'single' && playlists[name].includes(trackIds[0]);
      const span = document.createElement('span');
      span.textContent = name;
      label.append(checkbox, span);
      els.playlistChoices.appendChild(label);
    }
    els.playlistDialog.dispatchEvent(new CustomEvent('lexi-playlist-selection', {detail:{mode,ids:[...dialogTrackIds]}}));
    els.playlistDialog.showModal();
  }

  function saveDialogPlaylists() {
    if (!dialogTrackIds.length) return;
    const checked = new Set([...els.playlistChoices.querySelectorAll('input:checked')].map(input => input.value));
    if (dialogMode === 'add') {
      for (const name of checked) {
        if (!PLAYLIST_NAMES.includes(name)) continue;
        const existing = playlists[name];
        playlists[name] = [...dialogTrackIds.filter(id => !existing.includes(id)), ...existing];
      }
    } else {
      const id = dialogTrackIds[0];
      for (const name of PLAYLIST_NAMES) {
        const existing = playlists[name];
        playlists[name] = checked.has(name)
          ? (existing.includes(id) ? existing : [id, ...existing])
          : existing.filter(member => member !== id);
      }
    }
    savePlaylists();
    if (dialogMode === 'add') setSelectionMode(false);
    else render();
    dialogTrackIds = [];
  }

  function removeSelectedFromCurrentPlaylist() {
    if (currentView === 'ALL' || currentView === 'DOWNLOADED' || !selectedIds.size) return;
    if (currentView === 'FAVORITES') {
      favorites = favorites.filter(id => !selectedIds.has(id));
      saveFavorites();
    } else if (PLAYLIST_NAMES.includes(currentView)) {
      playlists[currentView] = playlists[currentView].filter(id => !selectedIds.has(id));
      savePlaylists();
    } else {
      saveCustomPlaylist(currentView, playlistIds(currentView).filter(id => !selectedIds.has(id)));
    }
    setSelectionMode(false);
  }

  function removeSelectedDownloads() { return runDataOperation(removeSelectedDownloadsNow); }

  async function removeSelectedDownloadsNow() {
    const ids = [...selectedIds].filter(id => offlineIds.has(id));
    if (!ids.length) return;
    const noun = ids.length === 1 ? 'song' : 'songs';
    if (!confirm(`Remove the downloaded audio for ${ids.length} ${noun}?\n\nThe songs will stay in your library, playlists, and Favorites.`)) return;
    try {
      for (const id of ids) await audioDelete(id);
      rebuildOfflineState();
      selectedIds.clear();
      selectionMode = false;
      updateBulkBar();
      render();
      showProgress(`Removed ${ids.length} offline ${noun}. Library and playlists were kept.`);
      setTimeout(() => showProgress(''), 2400);
    } catch (error) {
      console.error(error);
      alert('Could not remove the selected downloads.');
    }
  }

  function updatePlayButton() {
    els.playBtn.textContent = els.audio.paused ? '▶' : '❚❚';
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = !els.audio.paused && playbackConfirmed ? 'playing' : 'paused'; } catch {}
    }
  }

  function updatePlayerFavoriteButton() {
    if (!els.playerFavoriteBtn) return;
    const active = !!currentTrackId && isFavorite(currentTrackId);
    els.playerFavoriteBtn.textContent = active ? '♥' : '♡';
    els.playerFavoriteBtn.classList.toggle('active', active);
    els.playerFavoriteBtn.setAttribute('aria-label', active ? 'Remove from Favorites' : 'Add to Favorites');
  }

  function updateRepeatButton() {
    els.audio.loop = repeatMode === 'one';
    const label = repeatMode === 'off' ? 'Off' : repeatMode === 'all' ? 'All' : '1';
    els.repeatBtn.textContent = `↻ ${label}`;
    els.repeatBtn.dataset.mode = repeatMode;
    els.repeatBtn.setAttribute('aria-label', repeatMode === 'off' ? 'Repeat off' : repeatMode === 'all' ? 'Repeat all' : 'Repeat one');
  }

  function restorePlaybackControls() {
    els.shuffleBtn.setAttribute('aria-pressed', String(shuffle));
    updateRepeatButton();
  }

  function cycleRepeat() {
    repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
    localStorage.setItem('musicPwaRepeatMode', repeatMode);
    updateRepeatButton();
    if (repeatMode === 'one') clearPrefetch();
    else if (!playbackLoading) warmNextTrack();
  }

  function setupPlayerTimeline() {
    if (!els.seek || document.querySelector('.seek-times')) return;
    const times = document.createElement('div');
    times.className = 'seek-times';
    const current = document.createElement('span');
    const duration = document.createElement('span');
    current.textContent = '0:00';
    duration.textContent = '0:00';
    times.append(current, duration);
    els.seek.insertAdjacentElement('afterend', times);

    const formatTime = value => {
      if (!Number.isFinite(value) || value < 0) return '0:00';
      const total = Math.floor(value);
      return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    };
    const updateTimes = () => {
      current.textContent = formatTime(els.audio.currentTime);
      duration.textContent = formatTime(els.audio.duration);
      if ('mediaSession' in navigator && Number.isFinite(els.audio.duration) && els.audio.duration > 0) {
        try {
          navigator.mediaSession.setPositionState({
            duration: els.audio.duration,
            playbackRate: els.audio.playbackRate || 1,
            position: Math.min(els.audio.currentTime, els.audio.duration)
          });
        } catch {}
      }
    };
    els.audio.addEventListener('timeupdate', updateTimes);
    els.audio.addEventListener('loadedmetadata', updateTimes);
    els.audio.addEventListener('durationchange', updateTimes);
    els.audio.addEventListener('emptied', updateTimes);
    updateTimes();
  }

  function backupModuleUnavailable(event) {
    event?.preventDefault?.();
    alert('Playlist backup is temporarily unavailable. Reload Lexi Music and try again.');
  }

  function bindEvents() {
    els.settingsBtn.addEventListener('click', () => {
      els.apiKeyInput.value = settings.apiKey || '';
      els.folderIdInput.value = settings.folderId || DEFAULT_FOLDER_ID;
      els.settingsDialog.showModal();
    });

    els.saveSettingsBtn.addEventListener('click', event => {
      if (dataBusy || syncPending) {
        event.preventDefault();
        setStatus('Drive update in progress', 'Save settings after the current update finishes.');
        return;
      }
      const next = {apiKey: els.apiKeyInput.value.trim(), folderId: els.folderIdInput.value.trim()};
      if ((next.apiKey || next.folderId) && !driveConfigured(next)) {
        event.preventDefault();
        setStatus('Drive setup required', 'Enter a valid API key and folder ID.');
        alert('Enter a valid Drive API key and folder ID, or clear both fields.');
        return;
      }
      if (library.length && !localStorage.getItem('musicPwaLibraryFolder')) {
        localStorage.setItem('musicPwaLibraryFolder', settings.folderId || 'unbound');
      }
      settings = next;
      saveSettings();
      setStatus(driveConfigured() ? 'Drive setup saved' : 'Drive setup required', statusDetail());
      if (driveConfigured()) autoSyncIfDue(true);
    });

    els.exportBackupBtn.addEventListener('click', backupModuleUnavailable);
    els.importBackupBtn.addEventListener('click', backupModuleUnavailable);
    els.connectBtn?.addEventListener('click', event => {
      event.preventDefault();
      els.refreshBtn?.click();
    });

    els.refreshBtn.addEventListener('click', () => refreshFromDrive());
    els.downloadAllBtn.addEventListener('click', downloadAll);
    els.downloadViewBtn.addEventListener('click', downloadCurrentView);
    els.searchInput?.addEventListener('input', render);

    els.tabs.addEventListener('click', event => {
      const tab = event.target.closest('.tab');
      if (!tab) return;
      currentView = tab.dataset.view;
      setSelectionMode(false);
      [...els.tabs.querySelectorAll('.tab')].forEach(item => item.classList.toggle('active', item === tab));
      render();
    });

    els.shuffleBtn.addEventListener('click', toggleShuffle);

    els.selectBtn.addEventListener('click', () => setSelectionMode(!selectionMode));
    els.bulkSelectAllBtn?.addEventListener('click', selectAllVisible);
    els.bulkDeselectAllBtn?.addEventListener('click', deselectAll);
    els.bulkCancelBtn.addEventListener('click', () => setSelectionMode(false));
    els.bulkAddBtn.addEventListener('click', () => {
      if (selectedIds.size) openPlaylistDialog([...selectedIds], 'add');
    });
    els.bulkRemoveBtn.addEventListener('click', removeSelectedFromCurrentPlaylist);
    els.bulkRemoveDownloadBtn.addEventListener('click', removeSelectedDownloads);

    els.playBtn.addEventListener('click', togglePlayback);
    els.prevBtn.addEventListener('click', () => prevTrack(false));
    els.nextBtn.addEventListener('click', () => { tracePlayback('app-next'); nextTrack(false); });
    els.repeatBtn.addEventListener('click', cycleRepeat);
    els.playerFavoriteBtn.addEventListener('click', () => currentTrackId && toggleFavorite(currentTrackId));
    els.playerPlaylistBtn.addEventListener('click', () => currentTrackId && openPlaylistDialog([currentTrackId], 'single'));
    els.savePlaylistsBtn.addEventListener('click', saveDialogPlaylists);

    els.audio.addEventListener('play', updatePlayButton);
    els.audio.addEventListener('pause', () => { playbackConfirmed = false; updatePlayButton(); });
    els.audio.addEventListener('ended', handleNaturalEnd);
    els.audio.addEventListener('error', handleRepeatError);
    els.audio.addEventListener('timeupdate', () => {
      bridgeHiddenNaturalEnd();
      if (seekDragging || !Number.isFinite(els.audio.duration) || els.audio.duration <= 0) return;
      els.seek.value = Math.round((els.audio.currentTime / els.audio.duration) * 1000);
    });
    els.seek.addEventListener('input', () => { seekDragging = true; });
    els.seek.addEventListener('change', () => {
      if (Number.isFinite(els.audio.duration)) els.audio.currentTime = (Number(els.seek.value) / 1000) * els.audio.duration;
      seekDragging = false;
    });

    window.addEventListener('online', () => { setStatus(driveConfigured() ? 'Library ready' : 'Drive setup required', statusDetail()); autoSyncIfDue(true); });
    window.addEventListener('offline', () => setStatus('Offline mode', `${offlineIds.size} downloaded songs • ${bytes(offlineBytes)}`));

    installMediaControls();
    window.addEventListener('pageshow', installMediaControls);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { installMediaControls(); autoSyncIfDue(); } });
    window.addEventListener('pageshow', () => autoSyncIfDue());
    setInterval(() => autoSyncIfDue(), AUTO_SYNC_INTERVAL_MS);
    els.audio.addEventListener('playing', installMediaControls);
  }

  function findCurrentTrackRow() {
    if (!currentTrackId) return null;
    const find = () => [...els.trackList.querySelectorAll('.track-row')].find(row => row.dataset.id === currentTrackId);
    let row = find();
    if (row) return row;
    // Do not discard an in-progress manual order or restart playback.
    if (document.body.classList.contains('ordering')) {
      alert('Finish playlist Order before going to a song outside this playlist.');
      return null;
    }
    if (els.searchInput.value) { els.searchInput.value = ''; render(); }
    row = find();
    if (!row) { els.tabs.querySelector('.tab[data-view="ALL"]')?.click(); row = find(); }
    return row || null;
  }

  window.LexiMusic = Object.freeze({
    findCurrentTrackRow,
    play: resumePlayback, pause: pausePlayback,
    next: () => nextTrack(false), previous: () => prevTrack(true),
    clearDownloads: () => runDataOperation(async () => {
      pausePlayback();
      releaseAudioSource();
      const result = await audioStorage().deleteDatabase();
      rebuildOfflineState();
      return result;
    }),
    removeFromDevice: id => runDataOperation(async () => {
      await audioDelete(id);
      if (id === currentTrackId || id === pendingTrackId) pausePlayback();
      deleteLibraryTrack(id);
      cleanupCollections([id]);
      queue = queue.filter(item => item !== id);
      queueOrder = queueOrder.filter(item => item !== id);
      if (id === currentTrackId) { currentTrackId = null; releaseAudioSource(); els.player.classList.add('hidden'); }
    })
  });

  function installMediaControls() {
    if (!('mediaSession' in navigator)) return;
    const actions = { play: resumePlayback, pause: pausePlayback, previoustrack: () => prevTrack(true), nexttrack: () => { tracePlayback('lockscreen-next'); return nextTrack(false); }, seekto: null, seekbackward: null, seekforward: null };
    for (const [action, handler] of Object.entries(actions)) { try { navigator.mediaSession.setActionHandler(action, handler); } catch {} }
    if (currentTrackId && wantsPlayback && !els.audio.paused && !els.audio.ended) {
      const track = library.find(item => item.id === currentTrackId);
      if (track) updateMediaSession(track);
      updatePlayButton();
    }
  }

  async function init() {
    claimPlaybackSession();
    bindEvents();
    setupPlayerTimeline();
    restorePlaybackControls();
    updateBulkBar();
    updatePlayerFavoriteButton();
    migrateDriveSettings();
    await loadSavedLibrary();
    libraryReady = true;

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').then(registration => {
        registration.update().catch(() => {});
      }).catch(error => console.warn('Service worker unavailable', error));
    }

    autoSyncIfDue(true);
  }

  init().catch(error => {
    console.error(error);
    setStatus('Could not start app', error.message);
  });
})();
