// BuffloPlayer v0.5.0 — 플레이어 전용 (로컬 라이브러리 + 대기열/스마트/유사곡)
const { invoke, convertFileSrc } = window.__TAURI__.core;
const $ = id => document.getElementById(id);
const esc = s => String(s||'').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let tracks = [], localTracks = [], view = [], cur = -1, shuffle = false, repeat = 0, genre = '', pl = null;
let viewName = 'All Albums';
let albumKey = '', artistKey = '', dirKey = '', losslessOnly = false, compilationOnly = false, favOnly = false;
// v0.19.0 리스트 상단 필터 판정 (로컬/내부서버/외부서버 공통).
// 예전 무손실은 로컬 파일 경로 확장자만 봐서 서버 곡(svref://…)은 전부 탈락했고,
// 컴필레이션은 가수+앨범명만 봐서 앨범아티스트 Various Artists를 놓쳤다.
// 이제 서버가 주는 suffix/contentType/starred/albumArtist/isCompilation까지 본다.
const LOSSLESS_EXT = /^(flac|wav|wave|aif|aiff|aifc|alac|ape|wv|tta|dsf|dff|shn)$/i;
function trackExt(t){
  const direct = String((t && (t.suffix || t.codec || t.format)) || '').trim().toLowerCase().replace(/^\./,'');
  if (direct) return direct;
  const ct = String((t && t.contentType) || '').toLowerCase();
  const m = ct.match(/(?:audio|x-audio)\/([a-z0-9.+-]+)/);
  if (m) return m[1].replace(/^x-/,'').replace('wave','wav');
  const p = String((t && (t.origPath || t.path)) || '');
  if (p.startsWith('svref://')) return '';
  const mm = p.match(/\.([a-z0-9]+)(?:[?#].*)?$/i);
  return mm ? mm[1].toLowerCase() : '';
}
function isLosslessTrack(t){ return LOSSLESS_EXT.test(trackExt(t)); }
function isCompilationTrack(t){
  if (!t) return false;
  if (t.isCompilation === true || t.isCompilation === 'true' || t.compilation === true) return true;
  const aa = String(t.albumArtist || t.displayAlbumArtist || t.album_artist || '').trim();
  if (/^(various( artists?)?|v\.?a\.?|va|컴필레이션)$/i.test(aa)) return true;
  return /various artists|compilation|greatest hits|best of|컴필레이션|모음집/i
    .test([t.artist, aa, t.album].filter(Boolean).join(' '));
}
function isFavTrack(t){
  if (!t) return false;
  if (t.starred || t.favorite || t.favourite || t._fav) return true;
  return !!(t.path && state.favorites && state.favorites.includes(t.path));
}
window.__bpTrackFilter = { isLosslessTrack, isCompilationTrack, isFavTrack, trackExt };
window.__bpSyncFilterPills = function(){
  const favOn = favOnly || pl === '★ 즐겨찾기';
  for (const [id,on] of [['pill-fav',favOn],['sv-pill-fav',favOn],
      ['pill-lossless',losslessOnly],['sv-pill-lossless',losslessOnly],
      ['pill-comp',compilationOnly],['sv-pill-comp',compilationOnly]]) {
    const e = $(id); if (!e) continue;
    e.classList.toggle('on', !!on);
    e.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
};
function clearAllFilters(){ pl=null; genre=''; albumKey=''; artistKey=''; dirKey='';
  losslessOnly=false; compilationOnly=false; favOnly=false;
  const q=$('q'); if(q) q.value='';
  const sq=$('sv-lib-q'); if(sq) sq.value='';
  ['pill-genre'].forEach(id=>{const e=$(id); if(e)e.classList.remove('on');});
  if (window.__bpSyncFilterPills) window.__bpSyncFilterPills();
  const ts=$('tab-server');
  if (ts && ts.classList.contains('on') && window.__bpRefreshSvFilters) window.__bpRefreshSvFilters();
  document.querySelectorAll('.pro-dir-item.on').forEach(e=>e.classList.remove('on'));
  if(window.clearTrackGridFilters) window.clearTrackGridFilters(); }
window.clearAllFilters = clearAllFilters;
let selected = new Set();
let state = { folder:'', playlists:{}, favorites:[], vol:80, server:{}, servers:[], serverSlot:0, queue:[], queues:{local:[],tocata:[],vuio:[],lms:[],gonic:[]}, queuePos:{}, lastServer:'local', history:[], playCounts:{}, smart:{}, dynamicLists:{}, theme:'caramel', serverTrackMeta:{} };
const audio = $('audio');
const fmt = s => isNaN(s) ? '0:00' : Math.floor(s/60) + ':' + String(Math.floor(s%60)).padStart(2,'0');
const mb = n => (n/1048576).toFixed(1) + ' MB';
let saveTimer = null;
// v36: 로컬 음악 폴더 저장·복원 수정.
// - 상태 복원 전 save()가 빈 폴더 칸으로 저장된 폴더를 지우지 않게 막는다.
// - 폴더 칸이 비어 있으면 저장된 폴더를 그대로 둔다 (기본값으로 덮지 않음).
// - save(true)는 지연 없이 바로 파일에 쓴다 (설정 저장 후 바로 종료해도 남음).
async function save(immediate){
  if (!window.__stateRestored) return;
  const folderVal = ($('folder').value || '').trim();
  // 기본값(~/음악)이 칸에 표시만 된 상태에서는 저장된 폴더로 만들지 않는다.
  if (folderVal && window.__bpFolderChosen !== false) { state.folder = folderVal;
    try { localStorage.setItem('buffloplayer-local-folder', folderVal); } catch(e){} }
  state.vol = +$('vol').value;
  // v38: 지금 서버 Queue를 서버별 Queue에 동기화한 뒤 저장한다.
  // state.queue=[]처럼 교체된 경우에도 이전 Queue가 되살아나지 않고,
  // 종료 후 다시 시작하면 서버별 이전 Queue 상태가 그대로 복원된다.
  state.queues = state.queues || {local:[],tocata:[],vuio:[],lms:[],gonic:[]};
  state.queues[window.__bpServer || 'local'] = state.queue || [];
  state.queuePos = state.queuePos || {};
  clearTimeout(saveTimer);
  const write = () => invoke('save_state',{json:JSON.stringify(state)});
  if (immediate) { await write(); return; }
  saveTimer = setTimeout(() => { write().catch(()=>{}); }, 250); }
window.__bpSaveNow = () => save(true);
window.__tracksVer = 0;

// 탭
$('tabs').onclick = e => { const t = e.target.dataset.tab; if (!t) return;
  document.querySelectorAll('#tabs button').forEach(b=>b.classList.toggle('on', b.dataset.tab===t));
  document.querySelectorAll('.tab').forEach(s=>s.classList.toggle('on', s.id==='tab-'+t)); };


// v24: 앨범 태그가 빈 곡도 폴더명으로 앨범 목록에 나오게 채운다
function normalizeTracks(){
  for (const t of tracks) {
    if (t._norm) continue; t._norm = true;
    if (t.path && t.path.startsWith('svref://')) {
      // 서버 곡(DLNA 포함)은 경로 조각이 앨범/가수가 아니다. 메타데이터가
      // 비어 있으면 빈칸으로 두고 svref 조각을 앨범·가수처럼 넣지 않는다.
      if (!t.title) t.title = '(제목 없음)';
      continue;
    }
    const parts = String(t.path||'').split('/').filter(Boolean);
    const parent = parts.length >= 2 ? parts[parts.length-2] : '';
    const grand = parts.length >= 3 ? parts[parts.length-3] : '';
    const skip = /^(music|음악|downloads|다운로드|home)$/i;
    if (!t.album && parent && !skip.test(parent)) t.album = parent;
    if (!t.artist && grand && !skip.test(grand)) t.artist = grand;
    if (!t.title && parts.length) t.title = parts[parts.length-1].replace(/\.[^.]+$/,'');
  }
}
// 장르 집계: 'Rock; Pop'처럼 붙은 장르도 나눠서 센다.
// 곡에 장르가 없으면 서버에서 불러온 장르 목록(__bpServerGenres)으로 채운다.
// 그래도 없으면 '장르 없음' 한 줄이라도 보여서 빈 열로 보이지 않게 한다.
function genreCounts(){
  const gcount = {};
  tracks.forEach(t=>{ String(t.genre||'').split(/[;,]/).forEach(g=>{
    g=g.trim(); if(g) gcount[g]=(gcount[g]||0)+1; }); });
  if (!Object.keys(gcount).length && Array.isArray(window.__bpServerGenres)) {
    for (const g of window.__bpServerGenres) {
      const name = String((g && (g.name || g.genre || g.id)) || '').trim();
      if (name) gcount[name] = +(g.count || g.songCount || 0) || 0;
    }
  }
  return gcount;
}
function refreshGenres(force){
  const gcount = genreCounts();
  const gs = Object.keys(gcount).sort((a,b)=>a.localeCompare(b,'ko',{numeric:true}));
  if (window.renderSideGrids) window.renderSideGrids(gcount, gs, !!force);
  const gc = $('genre-count'); if (gc) gc.textContent = gs.length ? '(' + gs.length + '개)' : '(0개)';
  return gs;
}
window.__bpRefreshGenres = refreshGenres;
function render(){
  normalizeTracks();
  const q = $('q').value.toLowerCase();
  view = tracks.filter(t => (!genre || String(t.genre||'').split(/[;,]/).map(g=>g.trim()).includes(genre))
    && (!albumKey || (t.album + '\0' + t.artist) === albumKey)
    && (!artistKey || t.artist === artistKey)
    && (!dirKey || t.path === dirKey || t.path.startsWith(dirKey.replace(/\/+$/,'') + '/'))
    && (!favOnly || isFavTrack(t))
    && (!losslessOnly || isLosslessTrack(t))
    && (!compilationOnly || isCompilationTrack(t))
    && (!pl || (pl==='★ 즐겨찾기' ? state.favorites.includes(t.path) : (state.playlists[pl]||[]).includes(t.path)))
    && (!q || (t.title+t.artist+t.album+t.genre).toLowerCase().includes(q)));
  const key = $('sort').value;
  const histIdx = p => { const i=(state.history||[]).findIndex(h=>h.path===p); return i<0?1e9:i; };
  const orderList = pl ? (pl==='★ 즐겨찾기' ? (state.favorites||[]) : ((state.playlists||{})[pl]||[])) : [];
  const orderIdx = new Map(orderList.map((p,i)=>[p,i]));
  view.sort((a,b)=>{
    if (key==='order') return ((orderIdx.has(a.path)?orderIdx.get(a.path):1e9) - (orderIdx.has(b.path)?orderIdx.get(b.path):1e9));
    if (key==='size') return b.size-a.size;
    if (key==='plays') return ((state.playCounts||{})[b.path]||0)-((state.playCounts||{})[a.path]||0);
    if (key==='recent') return histIdx(a.path)-histIdx(b.path);
    if (key==='year') { const ya=+a.year||0, yb=+b.year||0;
      if (!ya && !yb) return String(a.title||'').localeCompare(String(b.title||''),'ko');
      if (!ya) return 1;            // 연도 없는 곡은 뒤로
      if (!yb) return -1;
      return (yb-ya) || String(a.album||'').localeCompare(String(b.album||''),'ko')
        || String(a.title||'').localeCompare(String(b.title||''),'ko'); }
    if (key==='genre') return String(a.genre||'').localeCompare(String(b.genre||''),'ko')
      || String(a.artist||'').localeCompare(String(b.artist||''),'ko');
    return String(a[key]||'').localeCompare(String(b[key]||''),'ko',{numeric:true});
  });
  window.__viewSig = [pl||'', genre, albumKey, artistKey, dirKey, q, key, losslessOnly?1:0,
    compilationOnly?1:0, favOnly?1:0, tracks.length, window.__tracksVer].join('|');
  if (window.__bpSyncFilterPills) window.__bpSyncFilterPills();
  $('view-title').textContent = pl || (genre ? '장르: ' + genre : viewName);
  $('count').textContent = view.length + '곡 표시 · 선택 ' + selected.size + (tracks.length!==view.length ? ' · 전체 ' + tracks.length + '곡 (필터 적용 중 — Tracks/전체 곡을 누르면 전부 보여요)' : '');
  if (window.renderTrackGrid) window.renderTrackGrid();
  const sideSig = tracks.length + '|' + Object.keys(state.playlists||{}).map(n=>n+':'+state.playlists[n].length).join(',') +
    '|' + state.favorites.length + '|' + (pl||'') + '|' + genre + '|' + window.__tracksVer +
    '|' + ((window.__bpServerGenres||[]).length);
  if (window.__sideSig !== sideSig) {
    window.__sideSig = sideSig;
    refreshGenres(false);
  }
  const lc = $('local-count'); if (lc) lc.textContent = tracks.length ? tracks.length + '곡 · 로컬' : '로컬 라이브러리';
  if (window.renderAlbumGrid) window.renderAlbumGrid();
  if (window.renderBrowseGrid) window.renderBrowseGrid();
}
// v0.15.0 재생목록 <-> Queue 일치:
// 재생목록을 열거나 그 안에서 재생하면 Queue 전체가 지금 보이는 재생목록 순서로 교체되고
// 현재곡 위치(queuePos)도 그 순서 기준으로 맞춘다. Queue에서 순서를 바꾸면
// (queueSource가 그 재생목록일 때) 재생목록 저장 순서·표시에도 반영한다.
window.__bpSyncQueueToPlaylist = function(currentPath){
  if (!pl || !view.length) return false;
  const paths = view.map(t=>t.path);
  state.queue = paths.slice();
  state.queueSource = { type:'local-playlist', name:pl };
  let pos = currentPath ? paths.indexOf(currentPath)
    : (tracks[cur] ? paths.indexOf(tracks[cur].path) : -1);
  if (pos < 0) pos = 0;
  state.queuePos = state.queuePos || {};
  state.queuePos[window.__bpServer || 'local'] = pos;
  save(); if (window.renderQueue) renderQueue();
  return true;
};
window.__bpQueueChanged = function(){
  const src = state.queueSource; if (!src) return;
  if (src.type==='local-playlist' && state.playlists && Array.isArray(state.playlists[src.name])) {
    const q = [...new Set(state.queue || [])];
    const rest = state.playlists[src.name].filter(p=>!q.includes(p));
    state.playlists[src.name] = [...q, ...rest];
    save(); if (pl===src.name) render();
  } else if (src.type==='server-playlist' && window.__bpSyncSvPlaylistDisplayFromQueue) {
    window.__bpSyncSvPlaylistDisplayFromQueue();
  }
};
// 서버 곡 참조: 로컬 플레이리스트/Queue에는 스트림 URL이 아니라 svref://서버번호/종류/곡id를 저장한다.
// 그래야 인증 토큰이 바뀌어도 재시작 후 서버 설정으로 다시 찾아 재생할 수 있다.
const isServerRef = p => typeof p === 'string' && p.startsWith('svref://');
function parseServerRef(p){
  const m = /^svref:\/\/(\d+)\/([^/]+)\/(.+)$/.exec(p || '');
  return m ? { slot:+m[1], kind:m[2], trackId:decodeURIComponent(m[3]) } : null;
}
window.isServerRef = isServerRef; window.parseServerRef = parseServerRef;
// v0.15.0: 같은 곡 판정(제목·가수 정규화 + 길이 ±5초). DLNA 중복 5개의
// 진짜 원인은 목록이 아니라 저장된 곡 정보(serverTrackMeta)였다. 내장 VuIO
// 포트/주소가 바뀔 때마다 같은 곡이 새 ref로 다시 등록돼 옛 정보가 쌓였고,
// 가운데 목록이 캐시 곡 + 옛 정보 전부를 얹어 같은 곡이 5번 나왔다.
// 목록을 만들 때 이 판정으로 한 번만 남긴다(길이 크게 다른 라이브는 남음).
window.__bpSongKeyParts = function(title, artist, duration){
  const norm = v => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const strip = v => String(v || '').replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, '')
    .replace(/\s+(feat\.?|featuring|ft\.?)\s+.*$/i, '');
  let a = artist || '', t = title || '';
  const m = t.split(' - ');
  if (m.length > 1 && (!a || norm(m[0]) === norm(a))) { if (!a) a = m[0]; t = m.slice(1).join(' - '); }
  return { title: norm(strip(t)), artist: norm(strip(a)), dur: +duration || 0 };
};
window.__bpSameSong = function(x, y){
  if (!x.title || x.title !== y.title) return false;
  if (x.artist && y.artist && x.artist !== y.artist &&
      !x.artist.includes(y.artist) && !y.artist.includes(x.artist)) return false;
  if (x.dur && y.dur && Math.abs(x.dur - y.dur) > 5) return false;
  return true;
};
window.__bpServerRowsCache = window.__bpServerRowsCache || { tocata:[], gonic:[], lms:[], vuio:[] };
window.mergeServerTracks = function(){ // 지금 서버 곡만 목록에 (서버별 화면 분리)
  const meta = state.serverTrackMeta || {};
  const cur = window.__bpServer || 'local';
  const kindOf = { tocata:'navidrome', gonic:'gonic', lms:'lms', vuio:'dlna' }[cur];
  // 한 번에 하나만 연결: 지금 소스의 곡만 가운데 목록에 나온다.
  // (DLNA 화면에 로컬 곡을 깔면 섞여 보인다 - BuffloMusic v40)
  tracks = cur === 'local' ? localTracks.slice() : [];
  // v2: 스크롤로 불러온 서버 라이브러리 행(메모리만, 저장 안 함)을 가운데 목록에도 넣는다.
  // 그래야 왼쪽 앨범/곡/아티스트 메뉴를 눌렀을 때 가운데가 서버 곡으로 업데이트된다.
  if (kindOf && window.__bpServerRowsCache[cur]) {
    const slot = { tocata: 0, gonic: 1, lms: 2, vuio: 3 }[cur];
    const seen = new Set();
    for (const r of window.__bpServerRowsCache[cur]) {
      const id = String(r.id || r.trackId || r.path || '');
      if (!id || seen.has(id)) continue; seen.add(id);
      tracks.push({ path:'svref://' + slot + '/' + kindOf + '/' + encodeURIComponent(id),
        title:r.title || r.name || '(제목 없음)', artist:r.artist || '', album:r.album || '',
        genre:r.genre || '', year:r.year || 0, size:r.size || 0,
        duration:+r.duration || +((meta['svref://' + slot + '/' + kindOf + '/' + encodeURIComponent(id)] || {}).duration) || 0, track_no:r.track || r.trackNumber || 0,
        coverArt:r.coverArt || '', albumId:r.albumId || '', serverRef:true,
        // v0.19.0: 필터 판정용 서버 메타를 버리지 않는다
        suffix:r.suffix || '', contentType:r.contentType || '', starred:r.starred || '',
        coverUrl:r.coverUrl || '', url:r.url || '', controlUrl:r.controlUrl || '',
        serverName:r.serverName || '', objectId:r.objectId || '',
        albumArtist:r.albumArtist || r.displayAlbumArtist || '',
        isCompilation:!!r.isCompilation, origPath:r.path || '' });
    }
  }
  const haveRef = new Set(tracks.map(t => t.path));
  if (kindOf) for (const [ref, m] of Object.entries(meta)) {
    const p = parseServerRef(ref);
    if (!p || p.kind !== kindOf || haveRef.has(ref)) continue;
    tracks.push({ path:ref, title:m.title || '(제목 없음)', artist:m.artist || '',
      album:m.album || '', genre:m.genre || '', year:m.year || 0, size:m.size || 0,
      duration:m.duration || 0, track_no:m.track_no || 0, coverArt:m.coverArt||'', albumId:m.albumId||'', serverRef:true,
      suffix:m.suffix || '', contentType:m.contentType || '', starred:m.starred || '',
      coverUrl:m.coverUrl || '', url:m.url || '', controlUrl:m.controlUrl || '',
      serverName:m.serverName || '', objectId:m.objectId || '',
      albumArtist:m.albumArtist || '', isCompilation:!!m.isCompilation, origPath:m.path || '' });
  }
  // 캐시 곡과 옛 곡 정보에 같은 곡이 겹치면 한 번만 남긴다.
  // 앞에 있는 것(지금 불러온 캐시 곡)이 이긴다.
  if (kindOf) {
    const kept = [], keys = [];
    for (const t of tracks) {
      const k = window.__bpSongKeyParts(t.title, t.artist || t.albumArtist, t.duration);
      if (k.title && keys.some(x => window.__bpSameSong(x, k))) continue;
      keys.push(k); kept.push(t);
    }
    tracks = kept;
  }
  window.__tracksVer++;
};

function purgeServerState(){
  // v25: 서버는 내장 Tocata 하나만. 옛 설정 중 주소 있는 첫 칸을 Tocata로 고정해 유지한다.
  const cands=[state.server,...(Array.isArray(state.servers)?state.servers:[])].filter(c=>c&&c.url);
  const keep=cands.find(c=>/127\.0\.0\.1|localhost/.test(c.url))||cands[0]||{};
  state.server={name:'내부서버',kind:'navidrome',url:'http://127.0.0.1:4224',user:keep.user||'admin',pass:keep.pass||''};
  state.servers=[state.server]; state.serverSlot=0;
  state.serverTrackMeta=state.serverTrackMeta||{};
  state.serverCfgs=state.serverCfgs||{};
  state.queues=state.queues||{local:state.queue||[],tocata:[],vuio:[],lms:[],gonic:[]};
  for (const k of ['local','tocata','vuio','lms','gonic']) state.queues[k]=state.queues[k]||[];
  state.queuePos=state.queuePos||{};
  state.lastServer=state.lastServer||'local';
  state.queue=state.queues.local;
}
window.purgeServerState=purgeServerState;
async function playServerRef(t){
  const ref = parseServerRef(t.path);
  const cfgs = state.serverCfgs || {};
  let cfg;
  if (ref.kind === 'gonic') cfg = { kind:'gonic', ...(cfgs.gonic||{}) };
  else if (ref.kind === 'lms') cfg = { kind:'lms', ...(cfgs.lms||{}) };
  else if (ref.kind === 'dlna') cfg = { kind:'dlna' };
  else cfg = { kind:'navidrome', url:'http://127.0.0.1:4224', user:(state.server||{}).user||'admin', pass:(state.server||{}).pass||'' };
  try {
    if (ref.kind === 'dlna') {
      // DLNA 곡은 서버가 준 스트림 주소로 바로 재생한다. Sonic 리스트에서
      // 클릭한 곡도, Queue 다음 곡도 이 경로를 탄다.
      const meta = (state.serverTrackMeta || {})[t.path] || {};
      const url = t.url || meta.url || '';
      if (!url) throw new Error('DLNA 곡 주소를 찾지 못했어요. 폴더를 다시 열어 주세요.');
      audio.src = url; await audio.play(); ($('play-ic')||$('play')).textContent = '⏸';
      if (window.renderQueue) renderQueue();
      return;
    }
    if (ref.kind === 'lms') {
      await invoke('server_cmd', { reqJson:JSON.stringify({ ...cfg, action:'play',
        params:{ id:ref.trackId, trackId:ref.trackId, path:ref.trackId, queue:[ref.trackId], index:0 } }) });
      $('now-sub').textContent = [t.artist, t.album, 'LMS 플레이어 재생'].filter(Boolean).join(' · ');
      if (window.renderQueue) renderQueue();
      return;
    }
    const r = JSON.parse(await invoke('server_cmd', { reqJson:JSON.stringify({ ...cfg, action:'stream_url',
      params:{ id:ref.trackId, trackId:ref.trackId, path:ref.trackId } }) }));
    if (!r.url) throw new Error('스트림 주소를 받지 못했어요');
    audio.src = r.url; await audio.play(); ($('play-ic')||$('play')).textContent = '⏸';
    if (window.renderQueue) renderQueue();
  } catch(e) { $('now-sub').textContent = '서버 재생 실패: ' + e; }
}
function playTrack(t){ cur = tracks.indexOf(t);
  $('now').textContent = t.title;
  $('now-sub').textContent = [t.artist, t.album].filter(Boolean).join(' · ');
  if (isServerRef(t.path)) { playServerRef(t); render(); return; }
  audio.pause(); audio.removeAttribute('src'); audio.load(); audio.src = convertFileSrc(t.path); audio.load();
  audio.play().then(() => { ($('play-ic')||$('play')).textContent = '⏸'; })
    .catch(e => { $('now-sub').textContent = '재생 실패: ' + e; ($('play-ic')||$('play')).textContent = '▶'; });
  render(); }
function step(d){ if (!view.length) return; let i = view.indexOf(tracks[cur]);
  i = shuffle ? Math.floor(Math.random()*view.length) : (i + d + view.length) % view.length; playTrack(view[i]); }
const isHomeRootPath = p => /^(\/home\/[^/]+|\/Users\/[^/]+|\/|~)\/?$/.test((p||'').trim());
window.isHomeRootPath = isHomeRootPath;
async function scanFolder(auto){ const path = $('folder').value.trim(); const st = $('scan-status');
  if (!path) { if (st) st.textContent = '음악 폴더를 먼저 고르세요. 홈 전체가 아니라 음악이 들어 있는 폴더만 고르면 돼요.'; return; }
  if (isHomeRootPath(path)) {
    const msg = '홈 전체(' + path + ')는 파일이 너무 많아 스캔이 오래 걸려요. 음악이 들어 있는 폴더만 골라주세요. (예: ' + path.replace(/\/$/,'') + '/음악)';
    if (auto) { if (st) st.textContent = msg; $('count').textContent = '음악 폴더를 골라주세요'; return; }
    if (!confirm(msg + '\n그래도 홈 전체를 스캔할까요?')) { if (st) st.textContent = msg; $('folder').focus(); return; }
  }
  $('folder').value = path;
  if (!auto) window.__bpFolderChosen = true;
  if (window.__bpFolderChosen !== false) save(true).catch(()=>{});
  $('count').textContent = '디스크 파일 스캔 중…'; if (st) st.textContent = '스캔 중… 하위 폴더까지 읽고 있어요.';
  $('scan').disabled = true;
  try { const res = await invoke('scan_folder',{path}); const local = (Array.isArray(res) ? res : (res.tracks||[])).filter(t=>!isServerRef(t.path)); localTracks = local; tracks = local; if(window.mergeServerTracks)mergeServerTracks(); window.__tracksVer++; clearAllFilters(); viewName='Tracks'; selected.clear();
    if (window.__playerSetCenter) window.__playerSetCenter('list','all');
    render(); save();
    if (window.renderQueue) renderQueue();
    const folders = Array.isArray(res) ? new Set(local.map(t=>t.path.replace(/\/[^/]*$/,''))).size : (res.folders||0);
    const msg = '디스크 파일 ' + local.length + '곡 불러왔어요 (폴더 ' + folders + '개' + (!Array.isArray(res)&&res.files ? ', 전체 파일 ' + res.files + '개' : '') + (!Array.isArray(res)&&res.skipped ? ', 못 읽은 항목 ' + res.skipped + '개' : '') + '). 앨범사진을 클릭하면 바로 재생돼요.';
    if (window.__bpLog) window.__bpLog('정보', '스캔 완료: ' + path + ' — 곡 ' + local.length + '개, 폴더 ' + folders + '개' + (!Array.isArray(res) ? ', 전체 파일 ' + (res.files||0) + '개, 못 읽은 항목 ' + (res.skipped||0) + '개' : ''));
    if (st) st.textContent = local.length ? msg : '음악 파일을 찾지 못했어요. 폴더 경로와 파일 형식을 확인하세요.';
    $('count').textContent = local.length + '곡 · 선택 0';
  } catch(e){ $('count').textContent = '스캔 실패'; if (st) st.textContent = '스캔 실패: ' + e; }
  finally { $('scan').disabled = false; } }
$('scan').onclick = scanFolder;
if ($('folder-pick')) $('folder-pick').onclick = async () => {
  try { const picked = await invoke('pick_folder'); if (picked) { $('folder').value = picked; window.__bpFolderChosen = true; await save(true).catch(()=>{}); scanFolder(); } }
  catch(e){ const st=$('scan-status'); if (st) st.textContent = e + ' 경로를 직접 적어주세요.'; }
};
if ($('disk-open')) $('disk-open').onclick = () => {
  if (window.showServerTab) window.showServerTab('local'); if (window.openSettingsPopup) window.openSettingsPopup('local');
  if (window.__playerSetCenter) window.__playerSetCenter('list','all');
  clearAllFilters(); viewName='Tracks'; render();
};
audio.onerror = () => { if (audio.src) { $('now-sub').textContent = '재생 실패: GStreamer 플러그인(plugins-base/good/libav)이 없거나 지원하지 않는 형식이에요.'; ($('play-ic')||$('play')).textContent='▶'; } };
let qTimer = null;
$('q').oninput = () => { if (window.__bpApplySearch) return;
  clearTimeout(qTimer); qTimer = setTimeout(render, 130); };
$('sort').onchange = () => { const py=$('pill-year'); if(py) py.classList.toggle('on', $('sort').value==='year');
  render();
  if (pl && window.__bpSyncQueueToPlaylist)
    window.__bpSyncQueueToPlaylist(tracks[cur] ? tracks[cur].path : '');
  if (window.__bpApplySvSort) window.__bpApplySvSort($('sort').value); };
async function addPathsToPlaylist(paths){
  if (!paths.length) return alert('선택된 곡이 없어요. 체크박스로 곡을 고르세요.');
  // v0.19.0: 브라우저 기본 prompt 대신 스마트리스트와 같은 디자인 팝업.
  // 기존 플레이리스트를 누르거나, 새 이름을 적고 [넣기]를 누른다.
  const names = Object.keys(state.playlists);
  const r = await window.__bpListDialog({
    title: '📃 플레이리스트에 추가',
    hint: names.length ? '넣을 플레이리스트를 누르세요. 새 이름을 적으면 새로 만들어 넣어요.'
                       : '플레이리스트가 없어요. 새 이름을 적어 주세요.',
    okLabel: '넣기',
    fields: [{ key:'name', label:'새 플레이리스트 이름', placeholder:'예: 저녁 드라이브' }],
    pick: names.length ? names : undefined });
  const name = r && (r.pick || r.name);
  if (!name) return;
  state.playlists[name] = state.playlists[name] || [];
  const have = new Set(state.playlists[name]); let added = 0;
  paths.forEach(p=>{ if (!have.has(p)) { state.playlists[name].push(p); added++; } });
  save(); render();
  if (added < paths.length) alert('"' + name + '"에 ' + added + '곡 넣었어요. 중복 ' + (paths.length-added) + '곡은 건너뛰었어요.');
}
$('newpl').onclick = async () => {
  // v0.19.0: + 새 플레이리스트도 스마트리스트 팝업과 같은 디자인으로.
  const r = await window.__bpListDialog({
    title: '📃 새 플레이리스트',
    hint: '이름을 적으면 왼쪽 플레이리스트 목록에 바로 추가돼요.',
    okLabel: '만들기',
    fields: [{ key:'name', label:'플레이리스트 이름', placeholder:'예: 저녁 드라이브' }] });
  const n = r && r.name;
  if (!n) return;
  if (state.playlists[n]) { alert('같은 이름의 플레이리스트가 이미 있어요.'); return; }
  state.playlists[n] = []; save(); render();
  if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists();
};
$('sel-queue').onclick = () => { if (!selected.size) return alert('선택된 곡이 없어요.');
  selected.forEach(p=>state.queue.push(p)); save(); if (window.renderQueue) renderQueue(); };
$('sel-pl-add').onclick = () => addPathsToPlaylist([...selected]);
$('sel-pl-remove').onclick = () => {
  if (!pl || pl==='★ 즐겨찾기') return alert('플레이리스트를 먼저 고르세요 (즐겨찾기는 ★로 빼요).');
  if (!selected.size) return alert('선택된 곡이 없어요.');
  state.playlists[pl] = (state.playlists[pl]||[]).filter(p=>!selected.has(p));
  selected.clear(); save(); render(); };
$('pl-delete').onclick = () => {
  if (!pl || pl==='★ 즐겨찾기') return alert('삭제할 플레이리스트를 먼저 고르세요.');
  if (!confirm('플레이리스트 "' + pl + '"를 삭제할까요? (곡 파일은 지워지지 않아요)')) return;
  delete state.playlists[pl];
  if (state.smart) delete state.smart[pl];
  if (state.dynamicLists) delete state.dynamicLists[pl];
  if (state.dynamic && state.dynamic.name === pl) state.dynamic = {};
  pl = null; viewName = 'All Albums'; save(); render();
  if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists(); };
$('export-csv').onclick = async () => {
  const csv = 'title,artist,album,genre,year,size,path\n' + view.map(t=>[t.title,t.artist,t.album,t.genre,t.year,t.size,t.path]
    .map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n');
  try{ alert(await invoke('export_text',{path:($('folder').value||'.')+'/buffloplayer-list.csv', content:csv})); }
  catch(e){ alert(e); } };
$('play').onclick = () => { if (!audio.src) return step(1);
  if (audio.paused){ audio.play().then(()=>{ ($('play-ic')||$('play')).textContent='⏸'; })
      .catch(e=>{ $('now-sub').textContent='재생 실패: '+e; }); }
  else { audio.pause(); ($('play-ic')||$('play')).textContent='▶'; } };
if ($('stop')) $('stop').onclick = () => { audio.pause(); audio.currentTime = 0; ($('play-ic')||$('play')).textContent='▶'; };
$('next').onclick = () => step(1); $('prev').onclick = () => step(-1);
$('shuffle').onclick = e => { shuffle = !shuffle; e.currentTarget.classList.toggle('on', shuffle); };
$('repeat').onclick = e => { repeat = (repeat+1)%3; ($('repeat-ic')||e.currentTarget).textContent = ['↻','↻¹','↻'][repeat]; e.currentTarget.classList.toggle('on', repeat>0); };
audio.onended = () => { if (repeat===1){ audio.currentTime=0; audio.play(); } else if (repeat===2 || view.indexOf(tracks[cur]) < view.length-1) step(1); };
audio.ontimeupdate = () => { if (audio.duration) $('seek').value = audio.currentTime/audio.duration*1000;
  const tc=$('time-cur'), td=$('time-dur'); if(tc) tc.textContent=fmt(audio.currentTime); if(td) td.textContent=fmt(audio.duration); };
$('seek').oninput = e => { if (audio.duration) audio.currentTime = e.target.value/1000*audio.duration; };
$('vol').oninput = e => { audio.volume = e.target.value/100; state.vol = +e.target.value;
  if (window.__bpSyncMuteIcon) window.__bpSyncMuteIcon(); // v0.20.0 키보드 +/-·음소거 버튼 경로도 아이콘 동기화
  try { localStorage.setItem('bufflosonic-vol', String(state.vol)); } catch(err){} save(); };
document.onkeydown = e => { if (['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)) return;
  if (e.code==='Space'){ e.preventDefault(); $('play').click(); }
  else if (e.key==='ArrowRight') step(1);
  else if (e.key==='ArrowLeft') step(-1);
  else if (e.key==='s'||e.key==='S') $('shuffle').click();
  else if (e.key==='r'||e.key==='R') $('repeat').click();
  else if (e.key==='f'||e.key==='F'){ const t = tracks[cur]; if (t){
    state.favorites = state.favorites.includes(t.path) ? state.favorites.filter(x=>x!==t.path) : [...state.favorites, t.path];
    save(); render(); } }
  else if (e.key==='+'||e.key==='='){ $('vol').value = Math.min(100, +$('vol').value+5); $('vol').oninput({target:$('vol')}); }
  else if (e.key==='-'){ $('vol').value = Math.max(0, +$('vol').value-5); $('vol').oninput({target:$('vol')}); } };


if ($('db-reset')) $('db-reset').onclick = async () => {
  if (!confirm('DB를 초기화할까요?\n플레이리스트·즐겨찾기·Queue·재생기록·서버 설정을 지우고, 디스크 파일만 새로 스캔해요.\n음악 파일은 지워지지 않아요.')) return;
  const keep={folder:$('folder').value, vol:+$('vol').value, theme:state.theme||'caramel'};
  state={folder:keep.folder,playlists:{},favorites:[],vol:keep.vol,server:{name:'내부서버',kind:'navidrome',url:'http://127.0.0.1:4224',user:'admin',pass:''},servers:[],serverSlot:0,queue:[],history:[],playCounts:{},smart:{},dynamicLists:{},theme:keep.theme,serverTrackMeta:{}};
  tracks=[]; view=[]; cur=-1; clearAllFilters(); selected.clear(); window.__tracksVer++;
  audio.pause(); audio.removeAttribute('src'); audio.load();
  try{ Object.keys(localStorage).filter(k=>k.startsWith('buffloplayer-')).forEach(k=>localStorage.removeItem(k)); }catch(e){}
  await invoke('reset_state').catch(()=>{});
  save(); render(); if(window.renderQueue)renderQueue();
  $('now').textContent='곡을 선택하세요'; $('now-sub').textContent='DB 초기화 완료 · 디스크 파일만 새로 스캔해요.';
  scanFolder();
};

// 서버: 내장 Tocata 하나만
$('sv-save').onclick = () => { state.server={name:'내부서버',kind:'navidrome',url:'http://127.0.0.1:4224',user:$('sv-user').value||'admin',pass:$('sv-pass').value}; state.servers=[state.server]; state.serverSlot=0; save(); $('sv-log').textContent='내부서버 연결 설정을 저장했어요.'; };
$('sv-test').onclick = async () => { $('sv-save').click(); $('sv-log').textContent='내부서버 연결 중…';
  try { const r=JSON.parse(await invoke('server_cmd',{reqJson:JSON.stringify({kind:'navidrome',url:'http://127.0.0.1:4224',user:state.server.user,pass:state.server.pass,action:'test',params:{}})}));
    $('sv-log').textContent='연결 성공: '+(r.message||'내부서버'); return true; }
  catch(e){ $('sv-log').textContent='연결 실패: '+e+' — 위 [▶ 서버 시작]을 누르면 계정 설정과 연결이 한 번에 돼요.'; return false; } };

(async () => { try { state = {...state, ...JSON.parse(await invoke('load_state'))}; } catch(e){}
  window.__stateRestored = true;
  // 확장 기본값은 복원 뒤에도 보장 (옛 설정 파일에 queue 등이 없으면 대기열이 깨짐)
  state.queue = state.queue || []; state.history = state.history || [];
  state.playCounts = state.playCounts || {}; state.smart = state.smart || {};
  state.dynamicLists = state.dynamicLists || {};
  state.playlists = state.playlists || {}; state.favorites = state.favorites || [];
  // v12: 저장된 스마트/동적리스트는 왼쪽 플레이리스트에도 같은 이름으로 나타나게 동기화
  if (window.__bpSyncSmartPlaylists) window.__bpSyncSmartPlaylists();
  purgeServerState(); if(window.mergeServerTracks)mergeServerTracks();
  // v36: 저장된 로컬 폴더를 먼저 칸에 넣는다. 예전에는 빈 칸 상태에서 save()가
  // 먼저 돌아 state.folder를 ''로 지우고, 그다음 기본값(~/음악)으로 돌아갔다.
  let savedFolder = (state.folder || '').trim();
  if (!savedFolder) { try { savedFolder = (localStorage.getItem('buffloplayer-local-folder') || '').trim(); } catch(e){} }
  if (savedFolder) state.folder = savedFolder;
  window.__bpFolderChosen = !!savedFolder;
  $('folder').value = savedFolder || await invoke('home_music');
  if (window.__bpLog) window.__bpLog('정보', savedFolder
    ? '저장된 로컬 음악 폴더 불러옴: ' + savedFolder
    : '저장된 로컬 음악 폴더 없음 · 기본 폴더 표시: ' + $('folder').value);
  if (state.server){ $('sv-name').value = state.server.name||'';
    $('sv-kind').value='navidrome'; $('sv-url').value = state.server.url||'';
    $('sv-user').value = state.server.user||''; $('sv-pass').value = state.server.pass||''; }
  // v2 볼륨 복원: localStorage(조절 즉시 저장) > state.vol > 80. 조절 직후 종료해도 남는다.
  let savedVol = null; try { savedVol = localStorage.getItem('bufflosonic-vol'); } catch(e){}
  const vol0 = savedVol !== null && savedVol !== '' && isFinite(+savedVol) ? +savedVol : (state.vol ?? 80);
  state.vol = Math.min(100, Math.max(0, vol0));
  $('vol').value = state.vol; audio.volume = state.vol/100;
  if (window.__bpSyncMuteIcon) window.__bpSyncMuteIcon(); // v0.20.0 복원 볼륨과 음소거 아이콘 동기화
  if (window.__bpLog) window.__bpLog('정보', '볼륨 복원: ' + state.vol);
  try { const t = await invoke('tool_status');
    $('tools').textContent = Object.entries(t).map(([k,v])=>k+(v?' ✓':' ✗')).join(' · '); } catch(e){}
  render();
  if (window.renderQueue) renderQueue();
  // OMA-DLNA: 시작 화면은 DLNA다. 로컬 폴더 자동 스캔은 하지 않는다
  // (수동 스캔은 일반 설정에서 그대로 가능).
  if ((window.__bpServer || 'vuio') === 'local') scanFolder(true); })();

// ---------- 오른쪽 대기열: Queue·히스토리·스마트·유사곡·커버 ----------
state.queue = state.queue || []; state.history = state.history || [];
state.playCounts = state.playCounts || {}; state.smart = state.smart || {};
let queueMode = false;
(function(){
  const aside = document.getElementById('queue-panel-body');
  if (!aside) return;
  // v0.6.0: 다음 곡 10곡 바로 아래에 스마트/동적·유사곡을 둔다 (선택 곡 정보보다 앞).
  const smartSlot = document.getElementById('queue-smart-slot') || aside;
  const smartDiv = document.createElement('div');
  smartDiv.id = 'queue-smart';
  smartDiv.innerHTML = `<h3>스마트/동적</h3><button id="smart-new">+ 스마트 플레이리스트</button><div id="smart-list"></div>
    <h3>유사곡</h3><button id="similar-btn">유사곡 20곡 Queue 추가</button>
    <div id="check-out" style="font-size:11px;white-space:pre-wrap"></div>`;
  smartSlot.appendChild(smartDiv);
  const div = document.createElement('div');
  div.innerHTML = `<h3>Queue</h3><div id="queue-list"></div>
    <button id="q-add">선택곡 Queue 추가</button><button id="q-clear">Queue 비우기</button>
    <button id="q-save">Queue를 플레이리스트로</button>`;
  aside.appendChild(div);
  const img = document.createElement('img'); img.id='now-cover';
  img.style.cssText='width:44px;height:44px;object-fit:cover;border-radius:6px;display:none';
  $('now-wrap').before(img);
  const mute = document.createElement('button'); mute.id='mute'; mute.className='zip-btn foot-btn';
  mute.innerHTML='<span class="ic">🔊</span>음소거';
  $('vol').after(mute);
  let lastVol = (() => { try { const v = +localStorage.getItem('bufflosonic-vol'); return v > 0 ? v : 80; } catch(e){ return 80; } })();
  // v0.20.0: 음소거(🔇) 모양은 소가 꺼졌을 때(볼륨 0)만 나온다.
  // 소가 켜져 있으면 일반 스피커(🔊)로 보이고, 볼륨 슬라이더·키보드 +/-·
  // 복원된 볼륨 어느 경로로 바뀌어도 아이콘이 실제 볼륨과 일치한다.
  const syncMuteIcon = () => {
    const off = +$('vol').value <= 0;
    mute.querySelector('.ic').textContent = off ? '🔇' : '🔊';
    mute.classList.toggle('muted', off);
    mute.title = off ? '음소거 해제' : '음소거';
    mute.setAttribute('aria-label', off ? '음소거 해제' : '음소거');
    mute.setAttribute('aria-pressed', off ? 'true' : 'false');
  };
  window.__bpSyncMuteIcon = syncMuteIcon;
  $('vol').addEventListener('input', syncMuteIcon);
  syncMuteIcon();
  mute.onclick = () => { if (+$('vol').value>0){ lastVol=+$('vol').value; $('vol').value=0; }
    else $('vol').value=lastVol; $('vol').oninput({target:$('vol')}); syncMuteIcon(); };

  // v12: 스마트/동적리스트를 만들거나 저장하면 왼쪽 플레이리스트 목록에도
  // 같은 이름으로 나타난다. 이름이 키라 같은 이름은 한 줄만 생기고(중복 방지),
  // 곡 경로는 Set으로 중복을 걷어낸다. 클릭하면 조건으로 다시 뽑아 연다.
  function dynamicMap(){
    state.dynamicLists = state.dynamicLists || {};
    // 옛 단일 동적리스트(state.dynamic)도 이름 붙여 이어받는다.
    const d = state.dynamic;
    if (d && (d.g || d.a || d.y1 || d.y2 || d.name)) {
      const n = d.name || '⚡ 동적리스트';
      if (!state.dynamicLists[n]) state.dynamicLists[n] = {g:d.g||'',a:d.a||'',y1:d.y1||'',y2:d.y2||'',max:d.max||100,name:n};
    }
    return state.dynamicLists;
  }
  function syncSmartPlaylists(){
    state.playlists = state.playlists || {}; state.smart = state.smart || {};
    const names = [...Object.keys(state.smart), ...Object.keys(dynamicMap())];
    for (const n of names) {
      if (!Array.isArray(state.playlists[n])) state.playlists[n] = [];
      state.playlists[n] = [...new Set(state.playlists[n])];
    }
    return names;
  }
  window.__bpSyncSmartPlaylists = syncSmartPlaylists;
  window.__bpSmartPlaylistNames = function(){
    syncSmartPlaylists();
    const seen = new Set(); const out = [];
    for (const n of Object.keys(state.smart || {})) { seen.add(n); out.push({name:n, kind:'smart'}); }
    for (const n of Object.keys(dynamicMap())) if (!seen.has(n)) out.push({name:n, kind:'dynamic'});
    return out;
  };
  function poolFor(c){
    const gs = String(c.g||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
    let pool = tracks.filter(t => (!gs.length || gs.some(g=>String(t.genre||'').toLowerCase().includes(g)))
      && (!c.a || String(t.artist||'').toLowerCase().includes(String(c.a).toLowerCase()))
      && (!c.y1 || +t.year >= +c.y1) && (!c.y2 || +t.year <= +c.y2));
    pool.sort(()=>Math.random()-0.5);
    return pool.slice(0, c.max||100);
  }
  // 같은 이름의 일반 플레이리스트가 이미 있으면 덮어쓸지 먼저 묻는다 (중복·덮어쓰기 방지).
  function confirmPlaylistName(n, kindLabel){
    const isOwn = (state.smart && state.smart[n]) || dynamicMap()[n];
    if (!isOwn && Array.isArray(state.playlists[n]) && state.playlists[n].length)
      return confirm('"' + n + '" 플레이리스트가 이미 있어요. ' + kindLabel + '로 바꿀까요?\n(기존 곡 목록은 조건으로 다시 뽑은 목록으로 교체돼요)');
    return true;
  }

  window.renderQueue = function(){
    $('queue-list').innerHTML = state.queue.length
      ? '<div class="hint">Queue ' + state.queue.length + '곡 — 위 다음 곡 10곡에서 클릭 재생 · 우클릭 메뉴에서 순서·삭제</div>'
      : '<div class="hint">Queue 비어 있음 — 곡 리스트에서 ≣로 추가하세요.</div>';
    if (window.renderQueueGrid) window.renderQueueGrid();
    if (window.renderQueueSide) window.renderQueueSide();
    syncSmartPlaylists();
    $('smart-list').innerHTML = window.__bpSmartPlaylistNames().map(it=>
      `<div data-smart="${esc(it.name)}" data-smartkind="${it.kind}"><span>${it.kind==='dynamic'?'⚡':'✦'} ${esc(it.name)}</span><button data-smartdel="${esc(it.name)}" title="삭제">✕</button></div>`).join('');
  };
  $('q-add').onclick = () => { selected.forEach(p=>state.queue.push(p)); save(); renderQueue(); };
  $('q-clear').onclick = () => { state.queue=[]; save(); renderQueue(); };
  $('q-save').onclick = async () => { if (!state.queue.length) return alert('Queue가 비어 있어요.');
    const r = await window.__bpListDialog({ title:'📃 Queue를 플레이리스트로 저장',
      hint:'로컬 플레이리스트로 저장해요. 서버곡도 같이 저장돼요.', okLabel:'저장',
      fields:[{ key:'name', label:'플레이리스트 이름', placeholder:'예: 오늘 Queue' }] });
    const n = r && r.name; if (!n) return;
    const seen=new Set(); state.playlists[n]=state.queue.filter(p=>!seen.has(p)&&seen.add(p));
    save(); render(); alert('로컬 플레이리스트 "'+n+'"에 '+state.playlists[n].length+'곡 저장했어요.'); };
  async function editList(kind, existing) {
    const prev = existing ? ((kind === 'dynamic' ? dynamicMap() : state.smart)[existing] || {}) : {};
    const label = kind === 'dynamic' ? '⚡ 동적리스트' : '✦ 스마트리스트';
    const r = await window.__bpListDialog({
      title: label + (existing ? ' 조건 수정' : ' 만들기'),
      hint: '조건에 맞는 곡을 뽑아 플레이리스트로 저장해요. 왼쪽 플레이리스트에도 같은 이름으로 추가되고, 누를 때마다 조건으로 다시 뽑아요.',
      okLabel: '저장하고 플레이리스트에 추가',
      fields: [
        { key: 'n', label: '이름', value: existing || '', placeholder: '예: 스마트 country,folk' },
        { key: 'g', label: '장르 (쉼표 구분, 비우면 전체)', value: prev.g || '', placeholder: '예: country, folk' },
        { key: 'a', label: '가수 포함 문자 (비우면 전체)', value: prev.a || '' },
        { key: 'y1', label: '연도 시작 (비우면 전체)', value: prev.y1 || '', type: 'number' },
        { key: 'y2', label: '연도 끝 (비우면 전체)', value: prev.y2 || '', type: 'number' },
        { key: 'max', label: '최대 곡수', value: prev.max || 100, type: 'number', min: 1, max: 500 },
      ] });
    if (!r) return;
    const { g, a, y1, y2 } = r; const max = +(r.max || 100);
    const n = (r.n || `스마트 ${g || a || '전체'}`).trim();
    if (!n) return;
    if (existing && existing !== n) { // 이름까지 바꾼 경우 옛 이름 정리
      delete state.smart[existing]; delete dynamicMap()[existing]; delete state.playlists[existing];
    }
    if (!confirmPlaylistName(n, kind === 'dynamic' ? '동적리스트' : '스마트리스트')) return;
    if (kind === 'dynamic') {
      dynamicMap()[n] = {g,a,y1,y2,max,name:n};
      delete state.smart[n];
      state.dynamic = {g,a,y1,y2,max,name:n};
      syncSmartPlaylists(); save(); openDynamic(n);
    } else {
      state.smart[n] = {g,a,y1,y2,max};
      delete dynamicMap()[n]; // 같은 이름은 스마트/동적 중 하나만 (중복 방지)
      syncSmartPlaylists(); save(); renderQueue(); openSmart(n);
    }
  }
  window.__bpEditList = editList;
  $('smart-new').onclick = () => editList('smart');
  function openSmart(n){ const c = state.smart[n]; if (!c) return;
    const pool = poolFor(c);
    state.playlists[n] = [...new Set(pool.map(t=>t.path))];
    clearAllFilters(); pl = n; viewName=n;
    const so=$('sort'); if (so) so.value='order';
    if (window.showBuffloTab) showBuffloTab('player');
    const now=$('view-now'), lib=$('view-lib');
    if (now) now.hidden = true; if (lib) lib.hidden = false;
    if (window.__playerSetCenter) window.__playerSetCenter('list','all');
    document.querySelectorAll('#center-tabs [data-center-tab]').forEach(b=>
      b.classList.toggle('on', b.dataset.centerTab === 'playlist'));
    save(); render();
    if (window.__bpSyncQueueToPlaylist) window.__bpSyncQueueToPlaylist();
    renderQueue();
    if (window.__bpAppendSmartPlaylists) window.__bpAppendSmartPlaylists();
    $('check-out').textContent = `스마트 "${n}" ${pool.length}곡`;
  }
  window.__bpOpenSmart = openSmart;
  function openDynamic(n){
    const c = dynamicMap()[n]; if (!c) return;
    state.dynamic = {...c, name:n};
    const pool = poolFor(c);
    showPoolAsPlaylist(n, pool,
      '동적리스트 "' + n + '" ' + pool.length + '곡 · 조건 장르=' + (c.g||'전체') +
      ' 가수=' + (c.a||'전체') + ' 연도=' + (c.y1||'') + '~' + (c.y2||''));
  }
  window.__bpOpenDynamic = openDynamic;
  $('smart-list').onclick = e => {
    if (e.target.dataset.smartdel){ const n = e.target.dataset.smartdel;
      if (!confirm('"' + n + '"를 삭제할까요? (왼쪽 플레이리스트에서도 같이 지워져요)')) return;
      delete state.smart[n]; delete dynamicMap()[n]; delete state.playlists[n];
      if (state.dynamic && state.dynamic.name === n) state.dynamic = {};
      if (pl === n) { pl = null; viewName = 'All Albums'; }
      save(); render(); renderQueue();
      if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists();
      return; }
    const d = e.target.closest('[data-smart]');
    if (d) (d.dataset.smartkind === 'dynamic' ? openDynamic : openSmart)(d.dataset.smart); };
  // v0.19.0 유사곡: 바로 실행하지 않고 기준 곡 선택/확인 팝업을 먼저 띄운다.
  // 후보는 현재 재생 곡 / 선택한 곡 / 목록 첫 곡. 하나뿐이어도 확인 팝업은 나온다.
  async function pickSimilarBase(){
    const cands = [];
    const add = (label, t) => { if (t && !cands.some(c => c.track.path === t.path))
      cands.push({ label, track:t }); };
    add('🎵 현재 재생 곡', tracks[cur]);
    const selPath = [...selected][0];
    add('☑ 선택한 곡', selPath ? tracks.find(t => t.path === selPath) : null);
    add('☰ 목록 첫 곡', view[0]);
    if (!cands.length) { alert('기준 곡이 없어요. 먼저 곡을 재생하거나 목록에서 골라 주세요.'); return null; }
    const r = await window.__bpListDialog({
      title: '◎ 유사곡',
      hint: '기준 곡을 고르면 같은 가수·장르·앨범·비슷한 연도 곡을 찾아요.',
      pick: cands.map(c => c.label + ' — ' + (c.track.artist || '') +
        (c.track.artist && c.track.title ? ' - ' : '') + (c.track.title || '')) });
    if (!r || !r.pick) return null;
    const i = cands.findIndex(c => r.pick.startsWith(c.label));
    return i >= 0 ? cands[i].track : cands[0].track;
  }
  function similarPool(base, limit){
    const score = t => (t.artist===base.artist?3:0)+(t.genre&&t.genre===base.genre?2:0)
      +(t.album&&t.album===base.album?2:0)+(t.year&&base.year&&Math.abs((+t.year||0)-(+base.year||0))<=3?1:0);
    return tracks.filter(t=>t!==base).map(t=>[score(t),t]).filter(x=>x[0]>0)
      .sort((a,b)=>b[0]-a[0]).slice(0,limit).map(x=>x[1]);
  }
  window.__bpSimilarDialog = async function(mode){
    const base = await pickSimilarBase(); if (!base) return;
    if (mode === 'queue') {
      const sim = similarPool(base, 20);
      if (!sim.length) { alert('비슷한 곡이 없어요. 같은 가수·장르·앨범 곡이 목록에 있어야 해요.'); return; }
      sim.forEach(t=>state.queue.push(t.path)); save(); renderQueue();
      $('check-out').textContent = `유사곡 ${sim.length}곡 Queue 추가 · 기준: ${base.artist||''} - ${base.title||''}`;
      return;
    }
    const sim = similarPool(base, 50);
    showPoolAsPlaylist('◎ 유사곡', sim,
      '유사곡 ' + sim.length + '곡 · 기준: ' + (base.artist||'') + ' - ' + (base.title||''));
  };
  $('similar-btn').onclick = () => window.__bpSimilarDialog('queue');
  // v0.8.0 왼쪽 스마트 메뉴: 스마트리스트 / 동적리스트 / 유사곡
  // 셋 다 가운데 작은 리스트로 결과를 보여준다 (기본 보기 유지).
  function showPoolAsPlaylist(name, pool, note){
    state.playlists[name] = [...new Set(pool.map(t=>t.path))];
    syncSmartPlaylists();
    clearAllFilters(); pl = name; viewName = name;
    const so2=$('sort'); if (so2) so2.value='order';
    if (window.showBuffloTab) showBuffloTab('player');
    const now=$('view-now'), lib=$('view-lib');
    if (now) now.hidden = true; if (lib) lib.hidden = false;
    if (window.__playerSetCenter) window.__playerSetCenter('list','all');
    document.querySelectorAll('#center-tabs [data-center-tab]').forEach(b=>
      b.classList.toggle('on', b.dataset.centerTab === 'playlist'));
    save(); render();
    if (window.__bpSyncQueueToPlaylist) window.__bpSyncQueueToPlaylist();
    renderQueue();
    if (window.__bpAppendSmartPlaylists) window.__bpAppendSmartPlaylists();
    $('check-out').textContent = note || (name + ' ' + pool.length + '곡');
    const c=$('count'); if (c) c.textContent = name + ' · ' + pool.length + '곡 (작은 리스트)';
  }
  window.__bpSmartMenu = function(kind){
    if (kind === 'smart') {
      const names = Object.keys(state.smart||{});
      if (!names.length) { editList('smart'); return; }
      // v0.19.0: 1개뿐이어도 바로 열지 않고 고르기 팝업을 띄운다.
      window.__bpListDialog({ title: '✦ 스마트리스트 고르기',
        hint: '고를 때마다 조건으로 다시 뽑아 열어요. 새로 만들려면 아래 버튼을 누르세요.',
        pick: [...names, '＋ 새 스마트리스트 만들기'] }).then(r => {
          if (!r) return;
          if (r.pick === '＋ 새 스마트리스트 만들기') editList('smart');
          else if (state.smart[r.pick]) openSmart(r.pick);
        });
      return;
    }
    if (kind === 'dynamic') { editList('dynamic'); return; }
    if (kind === 'similar') {
      // v0.19.0: 기준 곡 선택/확인 팝업 뒤에 유사곡 리스트를 연다.
      if (window.__bpSimilarDialog) window.__bpSimilarDialog('list');
      return;
    }
  };
  const origPlay = playTrack;
  playTrack = function(t){ origPlay(t);
    // v38: Queue에서 재생한 위치를 서버별로 저장 (재시작 시 그 자리부터 표시)
    const qi = (state.queue || []).indexOf(t.path);
    if (qi >= 0) { state.queuePos = state.queuePos || {};
      state.queuePos[window.__bpServer || 'local'] = qi; }
    state.playCounts[t.path]=(state.playCounts[t.path]||0)+1;
    state.history.unshift({path:t.path,at:Date.now()}); state.history=state.history.slice(0,5000);
    save(); renderQueue();
    if (isServerRef(t.path)) { const i=$('now-cover'); i.style.display=''; window.bindCover(i,t.path); return; }
    const coverPath=t.path; $('now-cover').dataset.path=coverPath;
    const i=$('now-cover'); i.style.display=''; window.bindCover(i, coverPath);
    invoke('track_meta',{path:t.path}).then(raw=>{ try{
      const m = JSON.parse(raw), f = m.format||{}, st = (m.streams||[])[0]||{};
      const bits = [st.codec_name && st.codec_name.toUpperCase(),
        f.bit_rate ? Math.round(f.bit_rate/1000)+' kbps' : '',
        st.sample_rate ? (st.sample_rate/1000)+' kHz' : '',
        f.duration ? fmt(+f.duration) : ''].filter(Boolean);
      const n = $('hero-meta'); if (n) n.textContent = bits.join(' · ');
    }catch(e){} }).catch(()=>{});
  };
  const origStep = step;
  step = function(d){
    if (state.queue.length){
      const i = state.queue.indexOf(tracks[cur]?.path);
      const savedPos = Math.min(Math.max((state.queuePos || {})[window.__bpServer || 'local'] || 0, 0), state.queue.length - 1);
      const j = i < 0 ? (d > 0 ? savedPos : Math.max(savedPos - 1, 0)) : i + d;
      if (j >= 0 && j < state.queue.length){
        const t = (window.findTrackByPath ? window.findTrackByPath(state.queue[j])
          : tracks.find(x=>x.path===state.queue[j]));
        if (t) return playTrack(t);
      }
      if (i >= 0) return;   // Queue 끝에서는 목록으로 넘어가지 않음
    }
    origStep(d);
  };
  setTimeout(renderQueue, 500);
})();

// ===== v0.19.0: 디자인된 팝업 (스마트/유사곡/새 플레이리스트 공통) + 플레이리스트 우클릭 =====
// 브라우저 기본 prompt() 줄줄이는 쓰지 않는다. 테마 색을 쓰는 한 장 팝업으로 받는다.
window.__bpListDialog = function (opts) {
  return new Promise(resolve => {
    const back = document.createElement('div'); back.className = 'bp-dialog-back';
    const box = document.createElement('div'); box.className = 'bp-dialog';
    const head = document.createElement('div'); head.className = 'bp-dialog-head';
    const h = document.createElement('h2'); h.textContent = opts.title;
    const x = document.createElement('button'); x.type = 'button'; x.textContent = '✕'; x.className = 'bp-dialog-x';
    head.append(h, x); box.appendChild(head);
    if (opts.hint) { const p = document.createElement('p'); p.className = 'bp-dialog-hint'; p.textContent = opts.hint; box.appendChild(p); }
    const inputs = {};
    const form = document.createElement('div'); form.className = 'bp-dialog-form';
    for (const f of opts.fields || []) {
      const lab = document.createElement('label'); lab.textContent = f.label;
      const inp = document.createElement('input');
      inp.type = f.type || 'text'; inp.value = f.value ?? ''; inp.placeholder = f.placeholder || '';
      if (f.min != null) inp.min = f.min; if (f.max != null) inp.max = f.max;
      inputs[f.key] = inp; lab.appendChild(inp); form.appendChild(lab);
    }
    if (opts.pick) {
      const list = document.createElement('div'); list.className = 'bp-dialog-pick';
      for (const name of opts.pick) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
        b.onclick = () => { cleanup(); resolve({ pick: name }); };
        list.appendChild(b);
      }
      form.appendChild(list);
    }
    box.appendChild(form);
    const foot = document.createElement('div'); foot.className = 'bp-dialog-foot';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '취소'; cancel.className = 'bp-dialog-btn';
    const ok = document.createElement('button'); ok.type = 'button'; ok.textContent = opts.okLabel || '저장'; ok.className = 'bp-dialog-btn primary';
    if (!opts.pick || (opts.fields && opts.fields.length)) foot.append(cancel, ok); else foot.append(cancel);
    box.appendChild(foot); back.appendChild(box); document.body.appendChild(back);
    const cleanup = () => back.remove();
    const done = v => { cleanup(); resolve(v); };
    x.onclick = () => done(null); cancel.onclick = () => done(null);
    back.addEventListener('mousedown', e => { if (e.target === back) done(null); });
    ok.onclick = () => { const out = {}; for (const k in inputs) out[k] = inputs[k].value.trim(); done(out); };
    back.addEventListener('keydown', e => {
      if (e.key === 'Escape') done(null);
      if (e.key === 'Enter' && opts.fields && opts.fields.length && !e.isComposing) ok.click();
    });
    const first = box.querySelector('input'); if (first) { first.focus(); first.select(); }
  });
};
window.__bpPlaylistMenu = function (row, ev, onPick) {
  if (!window.__bpShowMenu) return;
  const name = row.key, label = row.name || name;
  const isSmart = state.smart && state.smart[name];
  const isDyn = state.dynamicLists && state.dynamicLists[name];
  const paths = () => name === '★ 즐겨찾기' ? [...state.favorites]
    : !name ? tracks.map(t => t.path) : [...(state.playlists[name] || [])];
  const playPaths = list => {
    if (!list.length) { alert('곡이 없어요.'); return; }
    state.queue = list;
    const t = (window.__bpQueueTrack ? window.__bpQueueTrack(list[0]) : findTrack(list[0]));
    if (t) playTrack(t);
    if (window.renderQueue) renderQueue();
  };
  const items = [
    ['▶ 지금재생', () => { onPick(row); playPaths(paths()); }],
    ['🔀 랜덤재생', () => { onPick(row); playPaths(paths().sort(() => Math.random() - 0.5)); }],
    ['≣ Queue에 추가', () => { state.queue.push(...paths()); save(); if (window.renderQueue) renderQueue(); }],
    ['📂 열기', () => onPick(row)],
  ];
  if (isSmart || isDyn) items.push('-',
    [(isDyn ? '⚡ 동적리스트' : '✦ 스마트리스트') + ' 조건 수정', () => {
      if (window.__bpEditList) window.__bpEditList(isDyn ? 'dynamic' : 'smart', name);
    }]);
  if (row.deletable) items.push('-',
    ['✏ 이름변경', async () => {
      const r = await window.__bpListDialog({ title: '✏ 플레이리스트 이름변경', okLabel: '변경',
        fields: [{ key: 'name', label: '새 이름', value: name }] });
      const n = r && r.name; if (!n || n === name) return;
      if (state.playlists[n]) { alert('같은 이름이 이미 있어요.'); return; }
      state.playlists[n] = state.playlists[name]; delete state.playlists[name];
      if (state.smart && state.smart[name]) { state.smart[n] = state.smart[name]; delete state.smart[name]; }
      if (state.dynamicLists && state.dynamicLists[name]) {
        state.dynamicLists[n] = state.dynamicLists[name]; delete state.dynamicLists[name]; }
      if (pl === name) { pl = n; viewName = n; }
      save(); render(); if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists();
    }],
    ['🗑 플레이리스트 삭제', () => {
      if (!confirm('플레이리스트 "' + label + '"를 삭제할까요? (곡 파일은 지워지지 않아요)')) return;
      delete state.playlists[name];
      if (state.smart) delete state.smart[name];
      if (state.dynamicLists) delete state.dynamicLists[name];
      if (pl === name) pl = null;
      save(); render(); if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists();
    }]);
  window.__bpShowMenu(items, ev);
};
