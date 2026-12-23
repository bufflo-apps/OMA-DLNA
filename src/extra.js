// BuffloPlayer v0.5.0 — 테마 + 뮤직서버 3군데 (다운로드/파일관리 화면 없음)
// app.js 뒤에 로드, app.js 전역(tracks/view/selected/state/audio/save/render) 사용
(() => {
'use strict';
const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
const el = id => document.getElementById(id);
const val = id => String(el(id) && el(id).value != null ? el(id).value : '').trim();
const parse = v => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (e) { return v; } };
const pretty = v => { const p = parse(v); return typeof p === 'string' ? p : JSON.stringify(p, null, 2); };
const errText = e => typeof e === 'string' ? e : (e && e.message) || JSON.stringify(e);
const str = v => v === null || v === undefined ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
function log(id, msg) { const n = el(id); if (!n) return; n.textContent += (n.textContent ? '\n' : '') + msg; n.scrollTop = n.scrollHeight; }
function field(row, names) { if (!row || typeof row !== 'object') return ''; for (const n of names) if (row[n] !== undefined && row[n] !== null && row[n] !== '') return row[n]; return ''; }
function rowsOf(v) {
  const p = parse(v);
  if (Array.isArray(p)) return p;
  if (p && typeof p === 'object') {
    for (const k of ['rows', 'results', 'items', 'tracks', 'songs', 'files', 'data', 'list', 'preview', 'candidates', 'entries'])
      if (Array.isArray(p[k])) return p[k];
    return [p];
  }
  return [];
}

// ---------- 테마 · 서버 설정 동기화 ----------
let restored = false;
const restoredTimer = setInterval(() => {
  if (window.__stateRestored) { restored = true; clearInterval(restoredTimer); }
}, 100);
setTimeout(() => { restored = true; clearInterval(restoredTimer); }, 8000);
let themeTouched = false;
// v12 공통 테마 8종 (색상 기반 이름): 차분한 카페 카라멜(기본)·연한그레이·슬레이트 블루 /
// 어두운 딥네이비 크림·검정·초록·다크그린·곤색·다크그레이.
// 아래 마이그레이션 표의 옛 키는 v11 이하 저장값을 이어받기 위한 것뿐이라 화면·문서에 표기하지 않는다.
const BP_THEMES = ['caramel','light-gray','slate','deep-navy','onyx-green','dark-green','navy','dark-gray'];
const BP_THEME_MIGRATE = { psysonic:'deep-navy', spotify:'onyx-green', psy:'deep-navy',
  'black-green':'dark-green', 'dark-red':'dark-gray', sage:'light-gray' };
const BP_THEME_DEFAULT = 'caramel';
function normTheme(name) {
  const n = BP_THEME_MIGRATE[name] || name;
  return BP_THEMES.includes(n) ? n : BP_THEME_DEFAULT;
}
function applyTheme(name, persist) {
  const theme = normTheme(name);
  document.documentElement.dataset.theme = theme;
  for (const id of ['theme-select','theme-select-top']) {
    const sel = el(id);
    if (sel && sel.value !== theme) sel.value = theme;
  }
  if (persist !== false) {
    try { localStorage.setItem('bufflosonic-theme', theme); } catch (e) {}
  }
  return theme;
}
window.__bpApplyTheme = applyTheme;
const keep = (inputVal, oldVal) => inputVal || (restored ? '' : (oldVal || ''));
function syncState(saveIt) {
  // 테마는 고른 값/저장된 값만 반영한다. 시작 직후 기본값으로 덮지 않는다.
  let lsTheme = '';
  try { lsTheme = localStorage.getItem('bufflosonic-theme') || ''; } catch (e) {}
  state.theme = normTheme(themeTouched ? (val('theme-select-top') || val('theme-select')) : (lsTheme || state.theme || val('theme-select-top')));
  if (document.documentElement.dataset.theme !== state.theme) applyTheme(state.theme);
  const oldSv = state.server || {};
  state.server = { name:'내부서버', kind:'navidrome',
    url:'http://127.0.0.1:4224', user: keep(val('sv-user'), oldSv.user)||'admin',
    pass: keep(val('sv-pass'), oldSv.pass) };
  if (saveIt) { try { const r = save(); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
}
function restoreTheme() {
  if (themeTouched) return;
  let saved = '';
  try { saved = localStorage.getItem('bufflosonic-theme') || ''; } catch (e) {}
  if (saved) { state.theme = applyTheme(saved); return; }
  // 저장값이 아직 복원 전이면 기본 카라멜로만 보여주고 저장하지 않는다.
  // 그래야 상태 파일에 저장된 기존 테마를 기본값이 덮어쓰지 않는다.
  if (!window.__stateRestored) { applyTheme(BP_THEME_DEFAULT, false); return; }
  state.theme = applyTheme(state.theme || BP_THEME_DEFAULT);
}

// ---------- 서버 확장 (장르·플레이리스트·폴더·설정·재생 제어) ----------
function svCfg() {
  const cur = window.__bpServer || 'tocata';
  const cfgs = state.serverCfgs || {};
  if (cur === 'gonic') return { kind:'gonic', url:(cfgs.gonic||{}).url||'', user:(cfgs.gonic||{}).user||'', pass:(cfgs.gonic||{}).pass||'' };
  if (cur === 'lms') return { kind:'lms', url:(cfgs.lms||{}).url||'', user:(cfgs.lms||{}).user||'', pass:(cfgs.lms||{}).pass||'' };
  if (cur === 'vuio') return { kind:'dlna', url:'', user:'', pass:'' }; // DLNA는 곡별 스트림 주소로 재생, 서버 명령 없음
  return { kind:'navidrome', url:'http://127.0.0.1:4224', user: val('sv-user')||'admin', pass: val('sv-pass') };
}
window.__bpSvCfg = svCfg;
async function serverCmdCfg(cfg, action, extra) {
  const map = { playlist_create:'create_playlist', playlist_delete:'delete_playlist',
    playlist_add:'add_to_playlist', playlist_rename:'rename_playlist', previous:'prev', favorite:'set_favorite' };
  const params = Object.assign({}, extra || {});
  if (action === 'favorite') { params.trackId = params.trackId || params.id; params.on = true; }
  if (action === 'playlist_add') { params.id = params.playlistId || params.id; params.trackIds = [params.trackId || params.path]; }
  if (action === 'play' && (params.id || params.path)) { params.queue = [params.path || params.id]; params.index = 0; }
  const req = Object.assign({ action: map[action] || action, params: params }, cfg);
  return inv('server_cmd', { reqJson: JSON.stringify(req) });
}
async function serverCmd(action, extra) {
  syncState(true);
  return serverCmdCfg(svCfg(), action, extra);
}
let svRows = [], svPlRows = [], svGenreRows = [], svFolderRows = [], svPlTrackRows = [];
// 페이지 로딩: 한 번에 전부 받지 않고 내부 페이지 단위로, 스크롤 끝에서 다음 페이지를 이어 붙인다. (페이지 크기는 화면에 표기하지 않음)
const SV_PAGE = 200;
let libPage = { offset: 0, hasMore: false, loading: false, mode: 'library', query: '', pendingReset: false };
let svGenres = [], svFolders = [], svFolderStack = [], svCurrentPl = null;
const svArrays = { library: () => svRows, genre: () => svGenreRows, folder: () => svFolderRows, playlist: () => svPlTrackRows };
const svId = r => str(field(r, ['id', 'trackId', 'path', 'file']));
// ---------- 선택곡 모으기 → 서버/로컬 플레이리스트 저장 ----------
// v3까지는 곡 행 ＋가 곡 ID를 입력칸에 채울 뿐이라 한 곡씩 옮겨야 했다.
// 이제 체크한 곡이 여기 모이고, 저장 버튼 한 번으로 통째로 저장한다.
const svSelected = new Map();   // key -> {orig, slot, kind, cfg, source}
const svGridApis = {};          // containerId -> ag-grid api
const svSlotNow = () => ({tocata:0,gonic:1,lms:2,vuio:3,local:4}[window.__bpServer||'tocata'] ?? 0);
const svKey = (slot, kind, id) => slot + '|' + kind + '|' + id;
function svEntry(orig, source) {
  const cfg = Object.assign({ name: val('sv-name') }, svCfg());
  return { orig, slot: svSlotNow(), kind: cfg.kind, cfg, source: source || '' };
}
function updateSelBar() {
  const n = el('sv-sel-count');
  if (n) n.textContent = '선택 ' + svSelected.size + '곡';
  const c = el('sv-list-count');
  if (c) c.textContent = (svRows.length ? svRows.length + '곡' : '') +
    (svSelected.size ? ' · 선택 ' + svSelected.size + '곡' : '');
}
function setSelectionFromGrid(source, rows) {
  for (const [k, v] of [...svSelected]) if (v.source === source) svSelected.delete(k);
  for (const row of rows || []) {
    const e = svEntry(row._orig, source);
    svSelected.set(svKey(e.slot, e.kind, svId(e.orig)), e);
  }
  updateSelBar();
}
// ---------- 서버별 화면 따로 (원본 switchMode: 로컬/Gonic/MPD/LMS 화면 분리 이식) ----------
// 서버 1·2·3마다 라이브러리/장르/플레이리스트/폴더/선택을 따로 보관한다.
// Queue는 오른쪽 패널 하나로 모아서 서버가 달라도 이어서 재생한다.
const svScreens = {};
let svScreenSlot = 'tocata';
function snapshotScreen() {
  svScreens[svScreenSlot] = {
    rows: svRows, plRows: svPlRows, genreRows: svGenreRows, folderRows: svFolderRows,
    plTrackRows: svPlTrackRows, genres: svGenres, folders: svFolders,
    folderStack: svFolderStack, currentPl: svCurrentPl,
    selected: [...svSelected.values()], libQ: val('sv-lib-q'), libPage: { ...libPage, loading: false },
    genreTitle: el('sv-genre-title') ? el('sv-genre-title').textContent : '',
    plTitle: el('sv-pl-title') ? el('sv-pl-title').textContent : ''
  };
}
function restoreScreen(slot) {
  const prevSlot = svScreenSlot;
  svScreenSlot = slot;
  const sc = svScreens[slot];
  if (!sc && slot === 'tocata' && svRows.length) { snapshotScreen(); return; }
  svRows = sc ? sc.rows : []; svPlRows = sc ? sc.plRows : [];
  svGenreRows = sc ? sc.genreRows : []; svFolderRows = sc ? sc.folderRows : [];
  svPlTrackRows = sc ? sc.plTrackRows : []; svGenres = sc ? sc.genres : [];
  svFolders = sc ? sc.folders : []; svFolderStack = sc ? sc.folderStack : [];
  svCurrentPl = sc ? sc.currentPl : null;
  libPage = sc && sc.libPage ? { ...sc.libPage, loading: false }
    : { offset: svRows.length, hasMore: false, loading: false, mode: 'library', query: '' };
  svSelected.clear();
  if (sc) for (const e of sc.selected) svSelected.set(svKey(e.slot, e.kind, svId(e.orig)), e);
  if (el('sv-lib-q')) el('sv-lib-q').value = sc ? sc.libQ : '';
  if (el('q')) el('q').value = sc ? sc.libQ : '';
  if (el('sv-genre-title')) el('sv-genre-title').textContent = sc ? sc.genreTitle : '장르 곡';
  if (el('sv-pl-title')) el('sv-pl-title').textContent = sc ? sc.plTitle : '플레이리스트 곡';
  renderSvLib(); renderGenres(); renderServerPlaylists();
  setSvTracks('sv-genre-tracks', svGenreRows, 'genre');
  setSvTracks('sv-pl-tracks', svPlTrackRows, 'playlist');
  setSvTracks('sv-folder-tracks', svFolderRows, 'folder');
  updateSelBar();
  log('sv-log', slot + ' 화면으로 바꿨어요.');
}
window.__bpSnapshotSv = () => snapshotScreen();
window.__bpRestoreSv = name => restoreScreen(name);
window.__bpSvRowCount = () => svRows.length;
window.__bpSvCurrentPl = () => svCurrentPl;
window.__bpSvPlTrackCount = () => svPlTrackRows.length;
el('sv-slots').addEventListener('click', e => {
  const slot = e.target && e.target.dataset ? e.target.dataset.svslot : undefined;
  if (slot === undefined) return;
  const next = +slot;
  if (next === svScreenSlot) return;
  snapshotScreen();
  svScreenSlot = next;
  setTimeout(() => restoreScreen(next), 0);
}, true);
function addToSelection(orig, source) {
  const e = svEntry(orig, source || 'manual');
  svSelected.set(svKey(e.slot, e.kind, svId(e.orig)), e);
  updateSelBar();
  return e;
}
function clearSelection() {
  svSelected.clear();
  Object.values(svGridApis).forEach(api => { try { api.deselectAll(); } catch (e) {} });
  updateSelBar();
}
const svRefOf = e => 'svref://' + e.slot + '/' + e.kind + '/' + encodeURIComponent(svId(e.orig));
function registerServerMeta(entries) {
  state.serverTrackMeta = state.serverTrackMeta || {};
  const refs = [];
  for (const e of entries) {
    const ref = svRefOf(e), r = e.orig;
    const prevMeta = state.serverTrackMeta[ref] || {};
    state.serverTrackMeta[ref] = {
      slot: e.slot, kind: e.kind, trackId: svId(r),
      title: str(field(r, ['title', 'name'])), artist: str(field(r, ['artist'])),
      album: str(field(r, ['album'])), genre: str(field(r, ['genre'])),
      year: +field(r, ['year']) || 0, duration: +field(r, ['duration']) || +prevMeta.duration || 0, coverArt: str(field(r,['coverArt','cover_art'])), albumId: str(field(r,['albumId','album_id'])),
      // v0.19.0: 즐겨찾기/무손실/컴필레이션 판정용 메타 유지
      suffix: str(field(r, ['suffix', 'codec'])), contentType: str(field(r, ['contentType'])),
      starred: field(r, ['starred', 'favorite', 'favourite']) ||
      ((state.favorites || []).includes(ref) ? '1' : ''),
      albumArtist: str(field(r, ['albumArtist', 'displayAlbumArtist'])),
      isCompilation: !!(r && (r.isCompilation === true || r.isCompilation === 'true')),
      size: +field(r, ['size']) || 0,
      // DLNA: 스트림·표지 주소를 메타에 남겨야 Queue/플레이리스트/
      // 재시작 뒤에도 Sonic 리스트와 같은 표지·재생이 된다.
      url: str(field(r, ['url'])), coverUrl: str(field(r, ['coverUrl'])),
      controlUrl: str(field(r, ['controlUrl'])), serverName: str(field(r, ['serverName'])),
      objectId: str(field(r, ['objectId'])), track_no: +field(r, ['track_no', 'track']) || 0,
      path: str(field(r, ['path', 'file']))
    };
    refs.push(ref);
  }
  // 같은 곡의 옛 곡 정보를 지우고 참조를 새 ref로 옮긴다. DLNA는 VuIO
  // 포트/주소가 바뀔 때마다 같은 곡이 새 ref로 등록돼 옛 정보가 쌓였고,
  // 그게 가운데 목록 중복 5개의 원인이었다. 플레이리스트·즐겨찾기·Queue에
  // 든 옛 ref는 새 ref로 바꿔 재생이 끊기지 않게 한다 (BuffloMusic v40).
  if (window.__bpSongKeyParts && window.__bpSameSong) {
    const remap = new Map();
    const byTitle = new Map();
    for (const [oldRef, om] of Object.entries(state.serverTrackMeta)) {
      if (!om) continue;
      const ok = window.__bpSongKeyParts(om.title, om.artist || om.albumArtist, om.duration);
      if (!ok.title) continue;
      const gk = om.kind + '|' + ok.title;
      if (!byTitle.has(gk)) byTitle.set(gk, []);
      byTitle.get(gk).push([oldRef, ok]);
    }
    const refSet = new Set(refs);
    for (const ref of refs) {
      const m = state.serverTrackMeta[ref];
      if (!m) continue;
      const k = window.__bpSongKeyParts(m.title, m.artist || m.albumArtist, m.duration);
      if (!k.title) continue;
      for (const [oldRef, ok] of byTitle.get(m.kind + '|' + k.title) || []) {
        if (refSet.has(oldRef) || remap.has(oldRef)) continue;
        if (window.__bpSameSong(k, ok)) { remap.set(oldRef, ref); delete state.serverTrackMeta[oldRef]; }
      }
    }
    if (remap.size) {
      const fix = arr => Array.isArray(arr)
        ? [...new Set(arr.map(x => remap.get(x) || x))] : arr;
      state.favorites = fix(state.favorites);
      state.queue = fix(state.queue);
      for (const n of Object.keys(state.playlists || {}))
        state.playlists[n] = fix(state.playlists[n]);
      for (const n of Object.keys(state.queues || {}))
        state.queues[n] = fix(state.queues[n]);
      if (window.__bpLog) window.__bpLog('정보',
        '같은 곡 옛 정보 ' + remap.size + '개 정리 (중복 제거)');
    }
  }
  if (window.mergeServerTracks) window.mergeServerTracks();
  return refs;
}
// 원본 frontend/dist/app.js openPlaylistPicker 이식: 기존 목록에서 고르거나 새로 만들어 저장
function openPlaylistPicker(title, names) {
  return new Promise(resolve => {
    const box = el('sv-picker'), list = el('sv-picker-list'), input = el('sv-picker-new');
    el('sv-picker-title').textContent = title;
    input.value = '';
    list.innerHTML = '';
    if (!names.length) {
      const d = document.createElement('p');
      d.className = 'hint';
      d.textContent = '플레이리스트가 없습니다. 아래에서 새로 만들 수 있습니다.';
      list.appendChild(d);
    }
    const done = v => { box.hidden = true; resolve(v); };
    for (const name of names) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = '📃 ' + name;
      b.onclick = () => done(name);
      list.appendChild(b);
    }
    el('sv-picker-create').onclick = () => {
      const n = input.value.trim();
      if (!n) { input.focus(); return; }
      done(n);
    };
    el('sv-picker-cancel').onclick = () => done(null);
    box.onclick = e => { if (e.target === box) done(null); };
    input.onkeydown = e => {
      if (e.key === 'Enter') el('sv-picker-create').click();
      else if (e.key === 'Escape') done(null);
    };
    box.hidden = false;
    setTimeout(() => input.focus(), 0);
  });
}
async function saveEntriesToServer(entries, what) {
  if (!entries.length) { alert('선택된 서버 곡이 없어요. 곡을 클릭해 고르세요. (Ctrl/Shift로 여러 곡)'); return false; }
  // DLNA 서버에는 플레이리스트 저장 기능이 없다. Sonic과 같은 우클릭 메뉴를
  // 쓰되, 저장은 로컬 플레이리스트로 간다 (곡 주소·표지도 같이 저장).
  if (entries.some(e => e.kind === 'dlna')) return saveEntriesToLocal(entries, what);
  const groups = new Map();
  for (const e of entries) {
    const gk = e.slot + '|' + e.kind;
    if (!groups.has(gk)) groups.set(gk, { cfg: e.cfg, slot: e.slot, kind: e.kind, list: [] });
    groups.get(gk).list.push(e);
  }
  let existingNames = [];
  try {
    const first = [...groups.values()][0];
    const r = parse(await serverCmdCfg(first.cfg, 'playlists', {}));
    existingNames = (r && Array.isArray(r.playlists) ? r.playlists : []).map(pl => str(field(pl, ['name', 'title'])));
  } catch (e) { /* 목록을 못 읽어도 새 이름으로는 만들 수 있다 */ }
  const name = await openPlaylistPicker(
    (what || '선택곡') + ' ' + entries.length + '곡을 서버 플레이리스트에 추가 (중복 곡은 건너뜀)',
    existingNames);
  if (!name || !name.trim()) return false;
  const plName = name.trim();
  const lines = [];
  let anyOk = false, savedPlaylist = null;
  for (const g of groups.values()) {
    const label = '서버 ' + (g.slot + 1) + '(' + (g.cfg.name || g.kind) + ')';
    try {
      const ids = [...new Set(g.list.map(e => svId(e.orig)).filter(Boolean))];
      const dupIn = g.list.length - ids.length;
      const r = parse(await serverCmdCfg(g.cfg, 'playlists', {}));
      const pls = (r && Array.isArray(r.playlists)) ? r.playlists : [];
      const found = pls.find(pl => str(field(pl, ['name', 'title'])).toLowerCase() === plName.toLowerCase());
      let pid = found ? (str(field(found, ['id', 'playlistId'])) || plName) : '';
      let before = new Set();
      if (found) {
        try {
          const tr = parse(await serverCmdCfg(g.cfg, 'playlist_tracks', { id: pid, playlistId: pid, name: plName }));
          before = new Set(rowsOf(tr).map(t => svId(t)));
        } catch (e) {}
      } else {
        const cr = parse(await serverCmdCfg(g.cfg, 'create_playlist', { name: plName, trackIds: [] }));
        pid = (cr && cr.id) || plName;
      }
      const wanted = ids.filter(id => !before.has(id));
      // 한 번에 다 보내면 GET URL이 길어져 일부만 저장될 수 있어 100곡씩 나눠 넣는다
      for (let i = 0; i < wanted.length; i += 100) {
        await serverCmdCfg(g.cfg, 'add_to_playlist',
          { id: pid, playlistId: pid, name: plName, trackIds: wanted.slice(i, i + 100) });
      }
      // 실제로 저장됐는지 다시 읽어 확인하고, 빠진 곡은 한 번 더 넣는다
      let after = new Set();
      try {
        const tr = parse(await serverCmdCfg(g.cfg, 'playlist_tracks', { id: pid, playlistId: pid, name: plName }));
        after = new Set(rowsOf(tr).map(t => svId(t)));
      } catch (e) {}
      const missing = wanted.filter(id => !after.has(id));
      if (missing.length) {
        for (let i = 0; i < missing.length; i += 100) {
          await serverCmdCfg(g.cfg, 'add_to_playlist',
            { id: pid, playlistId: pid, name: plName, trackIds: missing.slice(i, i + 100) });
        }
        try {
          const tr = parse(await serverCmdCfg(g.cfg, 'playlist_tracks', { id: pid, playlistId: pid, name: plName }));
          after = new Set(rowsOf(tr).map(t => svId(t)));
        } catch (e) {}
      }
      const added = wanted.filter(id => after.has(id)).length;
      const skipped = dupIn + (ids.length - wanted.length);
      const failed = wanted.length - added;
      lines.push(label + ' "' + plName + '"에 ' + added + '곡 저장 확인' +
        (skipped ? ', 중복 ' + skipped + '곡 건너뜀' : '') +
        (failed ? ', ' + failed + '곡은 서버에 안 들어갔어요' : '') +
        ' (플레이리스트 전체 ' + after.size + '곡)');
      if (added > 0 || after.size > 0) { anyOk = true; savedPlaylist = { id: pid, name: plName }; }
    } catch (err) {
      lines.push(label + ' 저장 실패: ' + errText(err));
    }
  }
  lines.forEach(l => log('sv-log', l));
  alert(lines.join('\n'));
  if (anyOk) {
    clearSelection();
    // 저장한 플레이리스트를 바로 보여준다 (예전에는 라이브러리 화면에 남아 안 보였다)
    showSvView('playlists');
    if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists();
    try {
      await loadServerPlaylists();
      if (savedPlaylist) await loadPlaylistTracks(savedPlaylist.id, savedPlaylist.name);
    } catch (e) { log('sv-log', '플레이리스트 목록 새로고침 실패: ' + errText(e)); }
  }
  return anyOk;
}
async function saveEntriesToLocal(entries, what) {
  if (!entries.length) { alert('선택된 서버 곡이 없어요. 곡을 클릭해 고르세요. (Ctrl/Shift로 여러 곡)'); return false; }
  const names = Object.keys(state.playlists || {});
  const name = await openPlaylistPicker(
    (what || '선택곡') + ' ' + entries.length + '곡을 로컬 플레이리스트에 추가 (서버 번호+곡 id 저장, 재시작 후에도 재생)',
    names);
  if (!name || !name.trim()) return false;
  const plName = name.trim();
  const refs = registerServerMeta(entries);
  state.playlists[plName] = state.playlists[plName] || [];
  const have = new Set(state.playlists[plName]);
  let added = 0;
  for (const ref of refs) if (!have.has(ref)) { state.playlists[plName].push(ref); have.add(ref); added++; }
  save();
  if ((window.__bpServer||'local') === 'vuio') {
    if (window.render) render();
    if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists();
  }
  if ((window.__bpServer||'local') === 'local') {
    pl = plName; genre = ''; albumKey = ''; artistKey = '';
    const so = el('sort'); if (so) so.value = 'order';
    if (window.__playerShowLibKeep) window.__playerShowLibKeep(); else render();
    if (window.__bpSyncQueueToPlaylist) window.__bpSyncQueueToPlaylist();
  }
  const msg = '로컬 플레이리스트 "' + plName + '"에 ' + added + '곡 저장했어요' +
    (refs.length - added ? ' (중복 ' + (refs.length - added) + '곡 건너뜀)' : '') +
    '. 왼쪽 플레이리스트에서 바로 볼 수 있어요.';
  log('sv-log', msg); alert(msg);
  clearSelection();
  return true;
}
function queueEntries(entries) {
  if (!entries.length) { alert('선택된 서버 곡이 없어요.'); return; }
  const refs = registerServerMeta(entries);
  state.queue = (state.queue || []).concat(refs);
  save(); if (window.renderQueue) renderQueue();
  log('sv-log', 'Queue에 서버 곡 ' + refs.length + '곡 추가했어요.');
  return refs;
}
function queueEntriesNext(entries) {
  if (!entries.length) { alert('선택된 서버 곡이 없어요.'); return; }
  const refs = registerServerMeta(entries);
  state.queue = state.queue || [];
  const curPath = (typeof tracks !== 'undefined' && tracks[cur]) ? tracks[cur].path : '';
  let i = curPath ? state.queue.indexOf(curPath) : -1;
  if (i < 0) i = window.__bpQueuePos ? window.__bpQueuePos() : -1;
  state.queue.splice(i + 1, 0, ...refs);
  save(); if (window.renderQueue) renderQueue();
  log('sv-log', '재생중인 곡 다음에 서버 곡 ' + refs.length + '곡 추가했어요.');
  return refs;
}
window.__bpQueueEntriesNext = queueEntriesNext;
window.__bpStopServer = () => {
  // LMS는 소리가 LMS 플레이어로 나가므로 정지 명령도 같이 보낸다
  if ((window.__bpServer || '') === 'lms') {
    serverCmd('stop', {}).catch(err => log('sv-log', 'LMS 정지 실패: ' + errText(err)));
  }
};
el('sv-sel-server').onclick = () => saveEntriesToServer([...svSelected.values()], '선택곡');
if (el('sv-pl-add-selected')) el('sv-pl-add-selected').onclick = () => {
  if (!svSelected.size) { alert('곡을 먼저 클릭해 선택하세요. (Ctrl/Shift로 여러 곡)'); return; }
  saveEntriesToServer([...svSelected.values()], '선택곡');
};
el('sv-sel-local').onclick = () => saveEntriesToLocal([...svSelected.values()], '선택곡');
el('sv-sel-queue').onclick = () => queueEntries([...svSelected.values()]);
el('sv-sel-clear').onclick = clearSelection;
// 원본 addSelectedToQueueAndPlay: 선택곡을 Queue 뒤에 모으고 추가곡부터 재생
el('sv-sel-queue-play').onclick = () => {
  const entries = [...svSelected.values()];
  if (!entries.length) { alert('선택된 서버 곡이 없어요. 곡을 클릭해 고르세요. (Ctrl/Shift로 여러 곡)'); return; }
  const refs = queueEntries(entries);
  const t = tracks.find(x => x.path === refs[0]);
  if (t) playTrack(t);
};
// 원본 saveVisibleAsPlaylist: 지금 보이는 라이브러리 곡 전체를 플레이리스트로 저장
el('sv-save-visible').onclick = () => {
  const rows = displayedSvRows(svRows);
  if (!rows.length) { alert('보이는 곡이 없어요. 먼저 라이브러리를 불러오세요.'); return; }
  saveEntriesToServer(rows.map(r => svEntry(r, 'visible')), '보이는 곡');
};
if (el('q-save-server')) el('q-save-server').onclick = () => {
  const entries = [];
  for (const ref of state.queue || []) {
    const m = (state.serverTrackMeta || {})[ref];
    const parsed = window.parseServerRef ? window.parseServerRef(ref) : null;
    if (!parsed) continue;
    const cfgs = state.serverCfgs || {};
    const cfg = parsed.kind === 'gonic' ? { kind:'gonic', ...(cfgs.gonic||{}) }
      : parsed.kind === 'lms' ? { kind:'lms', ...(cfgs.lms||{}) }
      : parsed.kind === 'dlna' ? { kind:'dlna' }
      : { kind:'navidrome', url:'http://127.0.0.1:4224', user:(state.server||{}).user||'admin', pass:(state.server||{}).pass||'' };
    if (parsed.kind !== 'dlna' && !cfg.url) { alert(parsed.kind + ' 설정이 없어요. ⚙ 설정 팝업에서 주소를 저장하세요.'); return; }
    entries.push({ slot: parsed.slot, kind: parsed.kind, cfg,
      // 메타 전체를 넘긴다. 제목만 넘기면 DLNA 스트림·표지 주소가 지워진다.
      orig: { ...(m || {}), id: parsed.trackId, title: (m && m.title) || parsed.trackId,
              artist: (m && m.artist) || '', album: (m && m.album) || '' } });
  }
  if (!entries.length) { alert('Queue에 서버 곡이 없어요. 로컬 곡은 ☰ 버튼으로 로컬 플레이리스트에 저장하세요.'); return; }
  saveEntriesToServer(entries, 'Queue 서버곡');
};
updateSelBar();
async function svHandlersFav(containerId, row) {
  const orig = row._orig;
  if (svCfg().kind === 'dlna') {
    // DLNA 즐겨찾기는 로컬 즐겨찾기에 저장한다 (Sonic과 같은 ★ 동작).
    const ref = registerServerMeta([svEntry(orig, containerId)])[0];
    state.favorites = state.favorites || [];
    const i = state.favorites.indexOf(ref);
    if (i >= 0) state.favorites.splice(i, 1); else state.favorites.push(ref);
    row._fav = i < 0;
    save(); renderSvLib();
    if (window.render) render();
    log('sv-log', '즐겨찾기 ' + (row._fav ? '추가' : '해제') + ': ' + row.title);
    return;
  }
  try {
    await serverCmd('favorite', { id: svId(orig), trackId: svId(orig), path: str(field(orig, ['path', 'file'])) });
    row._fav = !row._fav;
    log('sv-log', '즐겨찾기 토글: ' + row.title);
  } catch (err) { log('sv-log', '즐겨찾기 실패: ' + errText(err)); }
}
// v0.15.0 서버 리스트 정렬·검색: 상단 정렬 선택/연도순 버튼과 검색이 서버 리스트에도 적용된다.
// 연도순은 최신 먼저, 연도 없는 곡은 뒤로. 'order'는 불러온/플레이리스트 원래 순서.
let svSortKey = 'order';
function svRowText(r) {
  return (str(field(r, ['title', 'name'])) + ' ' + str(field(r, ['artist'])) + ' ' +
    str(field(r, ['album'])) + ' ' + str(field(r, ['genre'])) + ' ' +
    str(field(r, ['year']))).toLowerCase();
}
function svRowAsTrack(r) {
  // 서버 행을 공통 필터 판정(app.js __bpTrackFilter)이 읽는 모양으로 맞춘다.
  const kind = svCfg().kind;
  return { path: 'svref://' + svSlotNow() + '/' + kind + '/' + encodeURIComponent(svId(r)),
    origPath: str(field(r, ['path', 'file'])),
    artist: str(field(r, ['artist'])), album: str(field(r, ['album'])),
    suffix: str(field(r, ['suffix', 'codec'])), contentType: str(field(r, ['contentType'])),
    starred: field(r, ['starred', 'favorite', 'favourite']) || '',
    albumArtist: str(field(r, ['albumArtist', 'displayAlbumArtist'])),
    isCompilation: !!(r && (r.isCompilation === true || r.isCompilation === 'true')) };
}
function displayedSvRows(rows) {
  const q = (val('sv-lib-q') || (el('q') ? el('q').value.trim() : '')).toLowerCase();
  // v0.19.0: 즐겨찾기/무손실/컴필레이션 토글이 서버 리스트(내부/외부)에도 적용된다.
  const F = window.__bpTrackFilter;
  const useFav = typeof favOnly !== 'undefined' && favOnly;
  const useLossless = typeof losslessOnly !== 'undefined' && losslessOnly;
  const useComp = typeof compilationOnly !== 'undefined' && compilationOnly;
  let out = (rows || []).filter(r => {
    if (q && !svRowText(r).includes(q)) return false;
    if (F && (useFav || useLossless || useComp)) {
      const t = svRowAsTrack(r);
      if (useFav && !F.isFavTrack(t)) return false;
      if (useLossless && !F.isLosslessTrack(t)) return false;
      if (useComp && !F.isCompilationTrack(t)) return false;
    }
    return true;
  });
  if (svSortKey && svSortKey !== 'order') {
    const titleOf = r => str(field(r, ['title', 'name']));
    out = [...out].sort((a, b) => {
      if (svSortKey === 'year') {
        const ya = +field(a, ['year']) || 0, yb = +field(b, ['year']) || 0;
        if (!ya && !yb) return titleOf(a).localeCompare(titleOf(b), 'ko');
        if (!ya) return 1;          // 연도 없는 곡은 뒤로
        if (!yb) return -1;
        return (yb - ya) || titleOf(a).localeCompare(titleOf(b), 'ko');
      }
      if (svSortKey === 'plays')
        return (+field(b, ['playCount', 'plays']) || 0) - (+field(a, ['playCount', 'plays']) || 0);
      if (svSortKey === 'size')
        return (+field(b, ['size']) || 0) - (+field(a, ['size']) || 0);
      if (svSortKey === 'recent')
        return str(field(b, ['played', 'lastPlayed'])).localeCompare(str(field(a, ['played', 'lastPlayed'])));
      const keyOf = r => svSortKey === 'title' ? titleOf(r) : str(field(r, [svSortKey]));
      return keyOf(a).localeCompare(keyOf(b), 'ko', { numeric: true }) ||
        titleOf(a).localeCompare(titleOf(b), 'ko');
    });
  }
  return out;
}
function syncSortUi() {
  const main = el('sort'), sv = el('sv-sort');
  if (sv && sv.value !== svSortKey && [...sv.options].some(o => o.value === svSortKey))
    sv.value = svSortKey;
  if (main && main.value !== svSortKey && [...main.options].some(o => o.value === svSortKey))
    main.value = svSortKey;
  for (const id of ['pill-year', 'sv-pill-year']) {
    const p = el(id); if (p) p.classList.toggle('on', svSortKey === 'year');
  }
}
function refreshSvTrackViews() {
  if (svGenreRows.length) setSvTracks('sv-genre-tracks', svGenreRows, 'genre');
  if (svPlTrackRows.length) setSvTracks('sv-pl-tracks', svPlTrackRows, 'playlist');
  if (svFolderRows.length) setSvTracks('sv-folder-tracks', svFolderRows, 'folder');
}
// v0.15.0 서버 재생목록 <-> Queue 일치: 열거나 재생하면 Queue 전체가 보이는 순서로 교체되고
// 현재곡 위치도 맞춘다. Queue 순서 변경은 재생목록 표시 순서에도 반영한다.
function syncQueueToServerRows(rows, currentOrig, sourceName) {
  if (!rows || !rows.length) return false;
  const curPath = (typeof tracks !== 'undefined' && tracks[cur]) ? tracks[cur].path : '';
  const refs = registerServerMeta(rows.map(r => svEntry(r, 'playlist')));
  state.queue = refs;
  state.queueSource = { type: 'server-playlist',
    id: svCurrentPl ? svCurrentPl.id : '',
    name: sourceName || (svCurrentPl && svCurrentPl.name) || '' };
  let pos = currentOrig ? rows.findIndex(r => svId(r) === svId(currentOrig)) : -1;
  if (pos < 0 && curPath) pos = refs.indexOf(curPath);
  if (pos < 0) pos = 0;
  state.queuePos = state.queuePos || {};
  state.queuePos[window.__bpServer || 'tocata'] = pos;
  save(); if (window.renderQueue) renderQueue();
  return true;
}
window.__bpSyncSvPlaylistQueue = function () {
  return svPlTrackRows.length
    ? syncQueueToServerRows(displayedSvRows(svPlTrackRows)) : false;
};
window.__bpSyncSvPlaylistDisplayFromQueue = function () {
  if (!svPlTrackRows.length) return;
  const order = new Map();
  (state.queue || []).forEach((p, i) => {
    const m = (state.serverTrackMeta || {})[p];
    if (m && m.trackId != null) order.set(String(m.trackId), i);
  });
  svPlTrackRows = [...svPlTrackRows].sort((a, b) =>
    ((order.has(svId(a)) ? order.get(svId(a)) : 1e9) -
     (order.has(svId(b)) ? order.get(svId(b)) : 1e9)));
  svSortKey = 'order'; syncSortUi();
  setSvTracks('sv-pl-tracks', svPlTrackRows, 'playlist');
};
window.__bpApplySvSort = function (key) {
  svSortKey = key || 'order';
  syncSortUi();
  renderSvLib();
  refreshSvTrackViews();
  // 재생목록이 Queue 출처면 정렬된 표시 순서로 Queue도 맞춘다 (현재곡 위치 유지)
  const src = state.queueSource;
  if (src && src.type === 'server-playlist' && svPlTrackRows.length)
    syncQueueToServerRows(displayedSvRows(svPlTrackRows));
};
function setSvTracks(containerId, rows, kind, sourceRows) {
  const box = el(containerId);
  const displayed = displayedSvRows(rows);
  if (!displayed.length) {
    box.innerHTML = '<p class="hint">' + (rows.length ? '검색 결과가 없어요.' : '곡 없음') + '</p>';
    return;
  }
  const src = sourceRows || rows;
  const idxOf = new Map(src.map((r, i) => [r, i]));
  const norm = displayed.map(r => ({
    _orig: r, _idx: idxOf.get(r) ?? 0, _rowKey: kind + ':' + (idxOf.get(r) ?? 0) + ':' + svId(r),
    title: str(field(r, ['title', 'name'])), artist: str(field(r, ['artist'])),
    album: str(field(r, ['album'])), genre: str(field(r, ['genre'])),
    year: +field(r, ['year']) || 0,
    _duration: +field(r, ['duration']) || 0,
    _fav: !!field(r, ['starred', 'favorite', 'favourite'])
  }));
  if (!el(containerId + '-grid'))
    box.innerHTML = '<div id="' + containerId + '-grid" class="sv-ag-grid"></div>';
  const ok = window.renderServerTrackGrid && window.renderServerTrackGrid(containerId + '-grid', norm, kind, {
    onPlay: row => {
      if (kind === 'playlist') syncQueueToServerRows(displayed, row._orig);
      playServerTrack(row._orig);
    },
    onSelection: rows => setSelectionFromGrid(containerId, rows),
    onContextMenu: (row, ev) => {
      // v0.11.0 서버 리스트 우클릭도 같은 메뉴 (오른쪽 버튼 누르는 순간 즉시):
      // 지금재생 / 랜덤재생 / 다음재생 / 큐에추가 / 앨범보기 / 아티스트보기 / 유사노래듣기
      const orig = row._orig;
      const entry = () => svEntry(orig, containerId);
      const ref = () => registerServerMeta([entry()])[0];
      const qi = () => (state.queue || []).indexOf(ref());
      const moveQueue = d => {
        const q = state.queue || []; const i = qi(); const j = i + d;
        if (i < 0 || j < 0 || j >= q.length) return;
        [q[i], q[j]] = [q[j], q[i]]; save();
        if (window.__bpQueueChanged) window.__bpQueueChanged();
        if (window.renderQueue) renderQueue();
      };
      const inQueue = (state.queue || []).some(p => {
        const m = (state.serverTrackMeta || {})[p];
        return m && String(m.trackId) === String(svId(orig)) && m.kind === svCfg().kind;
      });
      // 앨범/아티스트/유사곡은 지금까지 불러온 서버 곡(라이브러리·플레이리스트·장르·폴더)에서 찾는다.
      const knownRows = () => {
        const seen = new Set(), out = [];
        for (const list of [svRows, svPlTrackRows, svGenreRows, svFolderRows])
          for (const r of list || []) {
            const id = svId(r);
            if (!id || seen.has(id)) continue;
            seen.add(id); out.push(r);
          }
        return out;
      };
      const showFiltered = kind => {
        const matched = knownRows().filter(r => kind === 'album'
          ? str(field(r, ['album'])) === row.album && str(field(r, ['artist'])) === row.artist
          : str(field(r, ['artist'])) === row.artist);
        if (!matched.length) { alert('불러온 곡 중에 같은 ' + (kind === 'album' ? '앨범' : '아티스트') + ' 곡이 없어요.'); return; }
        registerServerMeta(matched.map(r => svEntry(r, containerId)));
        if (window.mergeServerTracks) window.mergeServerTracks();
        const t = { album: row.album, artist: row.artist };
        if (window.__bpShowFilteredList) window.__bpShowFilteredList(kind, t);
        log('sv-log', (kind === 'album' ? '앨범보기: ' + row.album : '아티스트보기: ' + row.artist) +
          ' — 불러온 곡 중 ' + matched.length + '곡');
      };
      const playSimilarServer = () => {
        const score = r => (str(field(r, ['artist'])) && str(field(r, ['artist'])) === row.artist ? 3 : 0)
          + (str(field(r, ['genre'])) && str(field(r, ['genre'])) === row.genre ? 2 : 0)
          + (str(field(r, ['album'])) && str(field(r, ['album'])) === row.album ? 2 : 0)
          + ((+field(r, ['year']) || 0) && row.year &&
             Math.abs((+field(r, ['year']) || 0) - row.year) <= 3 ? 1 : 0);
        const sim = knownRows().filter(r => svId(r) !== svId(orig))
          .map(r => [score(r), r]).filter(x => x[0] > 0)
          .sort((a, b) => b[0] - a[0]).slice(0, 20).map(x => x[1]);
        if (!sim.length) {
          alert('비슷한 곡이 없어요. 스크롤로 곡을 더 불러온 뒤 다시 해 보세요.');
          return;
        }
        queueEntriesNext(sim.map(r => svEntry(r, containerId)));
        playServerTrack(sim[0]);
        log('sv-log', '유사노래듣기: ' + sim.length + '곡을 다음 곡으로 줄 세우고 재생해요. (불러온 곡 기준)');
      };
      const playRandomServer = () => {
        // v0.11.0 랜덤재생(서버): 우클릭한 곡부터 재생하고, 지금까지 불러온 곡의
        // 나머지를 무작위 순서로 Queue에 줄 세운다 (지금까지 불러온 곡 기준).
        const rest = knownRows().filter(r => svId(r) !== svId(orig));
        for (let i = rest.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [rest[i], rest[j]] = [rest[j], rest[i]];
        }
        const refs = registerServerMeta([entry(), ...rest.map(r => svEntry(r, containerId))]);
        state.queue = refs; state.queueSource = null;
        state.queuePos = state.queuePos || {};
        state.queuePos[window.__bpServer || 'tocata'] = 0;
        save(); if (window.renderQueue) renderQueue();
        playServerTrack(orig);
        log('sv-log', '랜덤재생: ' + row.title + '부터 ' + refs.length + '곡 무작위 순서 (불러온 곡 기준)');
      };
      // v0.16.0: 체크박스 열·선택버튼줄이 사라져도 기능은 우클릭으로 유지한다.
      // Ctrl/Shift로 여러 곡을 선택한 뒤 그중 한 곡을 우클릭하면 선택곡 전체가 대상이다.
      const selRows = (() => {
        try {
          const api = svGridApis[containerId];
          const rows = api && api.getSelectedRows ? api.getSelectedRows() : [];
          return rows.length > 1 && rows.some(r => svId(r._orig) === svId(orig)) ? rows : null;
        } catch (e) { return null; }
      })();
      const menuEntries = () => selRows
        ? selRows.map(r => svEntry(r._orig, containerId)) : [entry()];
      const nSel = selRows ? ' (' + selRows.length + '곡)' : '';
      const items = [
        ['▶ 지금재생', () => {
          if (kind === 'playlist') syncQueueToServerRows(displayed, orig);
          playServerTrack(orig);
        }],
        ['🔀 랜덤재생', () => playRandomServer()],
        ['⏭ 다음재생' + nSel, () => queueEntriesNext(menuEntries())],
        ['≣ 큐에추가' + nSel, () => queueEntries(menuEntries())],
        ['💿 앨범보기', () => showFiltered('album'), !row.album],
        ['🎤 아티스트보기', () => showFiltered('artist'), !row.artist],
        ['◎ 유사노래듣기', () => playSimilarServer()],
        '-',
        ['⏹ 정지', () => { if (window.__bpStopPlayback) window.__bpStopPlayback(); }],
        ['⬆ Queue에서 위로', () => moveQueue(-1), !inQueue],
        ['⬇ Queue에서 아래로', () => moveQueue(1), !inQueue],
        ['＋ 플레이리스트에 추가' + nSel, () => { el('sv-pl-track').value = svId(orig); saveEntriesToServer(menuEntries(), selRows ? '선택곡' : '곡'); }],
        ['💾 로컬 플레이리스트에 추가' + nSel, () => saveEntriesToLocal(menuEntries(), selRows ? '선택곡' : '곡')],
        ['📃 보이는 곡 플레이리스트로 저장', () => {
          const rows = displayedSvRows(kind === 'playlist' ? svPlTrackRows
            : kind === 'genre' ? svGenreRows : kind === 'folder' ? svFolderRows : svRows);
          if (!rows.length) { alert('보이는 곡이 없어요. 먼저 라이브러리를 불러오세요.'); return; }
          saveEntriesToServer(rows.map(r => svEntry(r, containerId)), '보이는 곡');
        }],
        [(row._fav ? '★ 즐겨찾기 해제' : '☆ 즐겨찾기'),
          () => svHandlersFav(containerId, row)],
      ];
      if (kind === 'playlist') {
        items.push('-', ['✕ 플레이리스트에서 빼기', async () => {
          const pid = svCurrentPl ? svCurrentPl.id : val('sv-pl-id');
          if (!pid) { log('sv-log', '플레이리스트를 먼저 선택하세요.'); return; }
          if (!confirm('"' + row.title + '"를 플레이리스트에서 뺄까요?')) return;
          try {
            await serverCmd('remove_from_playlist', { id: pid, playlistId: pid, index: row._idx });
            await loadPlaylistTracks(pid, svCurrentPl && svCurrentPl.name);
          } catch (err) { log('sv-log', '빼기 실패: ' + errText(err)); }
        }]);
      }
      if (window.__bpShowMenu) window.__bpShowMenu(items, ev);
    },
    onAction: async (action, row, btnEl) => {
      const orig = row._orig;
      if (action === 'fav') {
        try {
          const r = await serverCmd('favorite', { id: svId(orig), trackId: svId(orig), path: str(field(orig, ['path', 'file'])) });
          if (btnEl) { btnEl.textContent = btnEl.textContent === '★' ? '☆' : '★'; btnEl.classList.toggle('on', btnEl.textContent === '★'); }
          log('sv-log', '즐겨찾기 토글: ' + row.title + ' ' + pretty(r));
        } catch (err) { log('sv-log', '즐겨찾기 실패: ' + errText(err)); }
      } else if (action === 'add') {
        el('sv-pl-track').value = svId(orig);
        saveEntriesToServer([svEntry(orig, containerId)], '곡');
      } else if (action === 'queue') {
        queueEntries([svEntry(orig, containerId)]);
      } else if (action === 'remove') {
        const pid = svCurrentPl ? svCurrentPl.id : val('sv-pl-id');
        if (!pid) { log('sv-log', '플레이리스트를 먼저 선택하세요.'); return; }
        if (!confirm('"' + row.title + '"를 플레이리스트에서 뺄까요?')) return;
        try {
          await serverCmd('remove_from_playlist', { id: pid, playlistId: pid, index: row._idx });
          log('sv-log', '플레이리스트에서 뺐어요: ' + row.title);
          await loadPlaylistTracks(pid, svCurrentPl && svCurrentPl.name);
        } catch (err) { log('sv-log', '빼기 실패: ' + errText(err)); }
      }
    }
  });
  if (ok && ok.setGridOption) svGridApis[containerId] = ok;
  if (!ok) box.innerHTML = '<p class="hint">ag-grid를 불러오지 못했어요.</p>';
}
function syncServerRowsCache() {
  if (!window.__bpServerRowsCache) window.__bpServerRowsCache = { tocata: [], gonic: [], lms: [], vuio: [] };
  if (svScreenSlot === 'tocata' || svScreenSlot === 'gonic' || svScreenSlot === 'lms' || svScreenSlot === 'vuio')
    window.__bpServerRowsCache[svScreenSlot] = svRows;
  if (window.mergeServerTracks) window.mergeServerTracks();
}
function updateLibPageUi() {
  const info = el('sv-lib-page');
  if (info) info.textContent = svRows.length
    ? svRows.length + '곡 불러옴' + (libPage.loading ? ' · 불러오는 중…'
      : libPage.hasMore ? ' · 아래로 스크롤하면 더 불러와요' : ' · 끝까지 불러왔어요')
    : (libPage.loading ? '불러오는 중…' : '');
}
function maybeLoadMore() {
  if (libPage.loading || !libPage.hasMore) return;   // 중복 로드 방지
  const srv = window.__bpServer || 'tocata';
  if (srv !== 'tocata' && srv !== 'gonic') return;
  loadLibraryPage(false);
}
function attachLibScroll() {
  // v0.15.0 '더 불러오기' 버튼 없이 스크롤로 다음 페이지를 자동 로드한다.
  // ag-grid 내부 스크롤은 버블링되지 않으므로 document 캡처 단계에서 잡고,
  // 가운데 컨테이너 스크롤도 같은 핸들러로 감지한다.
  if (document.documentElement.dataset.bpPageScroll) return;
  document.documentElement.dataset.bpPageScroll = '1';
  const near = node => node && node.scrollHeight &&
    node.scrollTop + node.clientHeight >= node.scrollHeight - 320;
  document.addEventListener('scroll', e => {
    const t = e.target;
    if (!t || t === document || !t.closest) return;
    if (!t.closest('#sv-lib-results, #track-grid, #center, #tab-server')) return;
    if (near(t)) maybeLoadMore();
  }, { capture: true, passive: true });
  // 이미 바닥에 닿아 있어 스크롤 이벤트가 더 안 생길 때 휠로도 이어 불러온다
  document.addEventListener('wheel', e => {
    if (e.deltaY <= 0) return;
    const vp = document.querySelector('#sv-lib-results .ag-body-viewport') ||
      document.querySelector('#track-grid .ag-body-viewport');
    if (vp && near(vp)) maybeLoadMore();
  }, { capture: true, passive: true });
}
function autoFillLibrary() {
  // 첫 페이지가 화면을 다 못 채워 스크롤이 안 생기면 다음 페이지를 이어 불러온다
  if (libPage.loading || !libPage.hasMore || !svRows.length) return;
  const libView = el('sv-view-library'), tabServer = el('tab-server');
  const vp = document.querySelector('#sv-lib-results .ag-body-viewport');
  if (vp && tabServer && tabServer.classList.contains('on') &&
      libView && !libView.hidden && vp.scrollHeight <= vp.clientHeight + 40) {
    maybeLoadMore();
  }
}
async function loadLibraryPage(reset) {
  if ((window.__bpServer || '') === 'vuio') {
    // DLNA 라이브러리는 서버 명령이 아니라 한 번에 연결 흐름으로 불러온다.
    if (window.__bpDlnaConnectOnce) window.__bpDlnaConnectOnce();
    return;
  }
  if (libPage.loading) { if (reset) libPage.pendingReset = true; return; }
  if (reset) { libPage.offset = 0; libPage.hasMore = true; svRows = []; }
  else if (!libPage.hasMore) return;
  libPage.loading = true; updateLibPageUi();
  const mode = libPage.mode, query = libPage.query, offset = libPage.offset, slotAtStart = svScreenSlot;
  try {
    const r = mode === 'search'
      ? await serverCmd('search', { query, q: query, offset, limit: SV_PAGE })
      : await serverCmd('library', { offset, limit: SV_PAGE });
    if (svScreenSlot !== slotAtStart) return; // 서버를 바꾼 뒤 도착한 페이지는 버린다
    const p = parse(r) || {};
    const got = rowsOf(r);
    const seen = new Set(svRows.map(x => svId(x)));
    for (const row of got) if (!seen.has(svId(row))) { svRows.push(row); seen.add(svId(row)); }
    libPage.offset = (typeof p.nextOffset === 'number') ? p.nextOffset : offset + got.length;
    libPage.hasMore = typeof p.hasMore === 'boolean' ? p.hasMore : got.length >= SV_PAGE;
    if (!got.length) libPage.hasMore = false;
    syncServerRowsCache();
    renderSvLib();
    log('sv-log', (mode === 'search' ? '서버 검색 "' + query + '" ' : '라이브러리 ') +
      svRows.length + '곡 불러옴' + (libPage.hasMore ? ' (스크롤하면 더 불러와요)' : ' (끝)'));
    // 가운데 곡 리스트가 열려 있으면 새 곡까지 반영 (앨범 그리드는 스크롤이 튀어서 다음 클릭 때 반영)
    const tp = el('tab-player'), ag = el('album-grid');
    if (tp && tp.classList.contains('on') && ag && ag.hidden && window.render) render();
  } catch (e) {
    log('sv-log', '불러오기 실패: ' + errText(e));
    if (reset) renderSvLib();
  } finally {
    libPage.loading = false; updateLibPageUi(); attachLibScroll();
    if (libPage.pendingReset) { libPage.pendingReset = false; loadLibraryPage(true); }
    else setTimeout(autoFillLibrary, 120);
  }
}
window.__bpLoadLibraryPage = loadLibraryPage;
// DLNA 폴더 곡을 Sonic과 같은 서버 리스트(#sv-lib-results)에 넣는다.
// 앨범사진·가수·곡·연도·장르·체크박스·우클릭·Queue가 전부 같은 코드다.
window.__bpSetDlnaRows = function (rows) {
  if (window.__bpServer !== 'vuio') return; // 다른 화면을 건드리지 않는다
  svScreenSlot = 'vuio';
  // 서버 리스트 자체도 같은 곡 한 번만 (browse 중복 제거의 마지막 방어)
  svRows = [];
  const keys = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const k = window.__bpSongKeyParts
      ? window.__bpSongKeyParts(r.title, r.artist || r.albumArtist, r.duration) : null;
    if (k && k.title && keys.some(x => window.__bpSameSong(x, k))) continue;
    if (k) keys.push(k);
    svRows.push(r);
  }
  svPlTrackRows = []; svCurrentPl = null;
  libPage = { offset: svRows.length, hasMore: false, loading: false, mode: 'library', query: '', pendingReset: false };
  if (svRows.length) registerServerMeta(svRows.map(r => svEntry(r, 'dlna')));
  syncServerRowsCache();
  renderSvLib();
  loadGenres();
  if (window.render) render();
  if (window.__bpRefreshGenres) window.__bpRefreshGenres(true);
};
window.__bpDlnaRows = () => svRows;
function renderSvLib() {
  const rows = displayedSvRows(svRows);
  if (rows.length) setSvTracks('sv-lib-results', svRows, 'library', svRows);
  else el('sv-lib-results').innerHTML = '<p class="hint">' +
    (svRows.length ? '조건에 맞는 곡이 없어요. 검색어나 즐겨찾기/무손실/컴필레이션 버튼을 확인하세요.'
                   : '곡 없음 — 오른쪽 위 ⚙ 설정에서 서버 시작·연결을 확인하세요.') + '</p>';
  updateSelBar(); updateLibPageUi(); attachLibScroll();
}
// v0.15.0 상단 검색(#q)이 안 되던 원인: #q는 로컬 플레이어 목록(render)만 필터하는데
// 기본 화면은 서버 목록이라, 서버 목록을 필터하는 #sv-lib-q와 연결이 없었다.
// 이제 두 검색칸이 서로 동기화되고, 지금 보이는 목록(서버/로컬/재생목록)을 같이 필터한다.
let searchTimer = null;
function applySearch(value, sourceId) {
  const q = el('q'), sq = el('sv-lib-q');
  if (q && sourceId !== 'q' && q.value !== value) q.value = value;
  if (sq && sourceId !== 'sv-lib-q' && sq.value !== value) sq.value = value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (window.render) render();          // 가운데 로컬/재생목록 리스트
    renderSvLib();                        // 서버 라이브러리 리스트
    refreshSvTrackViews();                // 서버 장르/플레이리스트/폴더 리스트
  }, 130);
}
window.__bpApplySearch = applySearch;
el('sv-lib-q').addEventListener('input', () => applySearch(el('sv-lib-q').value, 'sv-lib-q'));
if (el('q')) el('q').addEventListener('input', () => applySearch(el('q').value, 'q'));
// 서버 화면 정렬 컨트롤 (상단 정렬 선택과 동기화)
if (el('sv-sort')) el('sv-sort').addEventListener('change', () => {
  const key = el('sv-sort').value;
  if (window.__bpApplySvSort) window.__bpApplySvSort(key);
  if (window.render) render();
});
if (el('sv-pill-year')) el('sv-pill-year').onclick = () => {
  const key = svSortKey === 'year' ? 'order' : 'year';
  if (window.__bpApplySvSort) window.__bpApplySvSort(key);
  if (window.render) render();
};
// v0.19.0: 서버 리스트 상단 즐겨찾기/무손실/컴필레이션 (가운데 리스트 버튼과 같은 토글)
window.__bpRefreshSvFilters = function () {
  if (window.__bpSyncFilterPills) window.__bpSyncFilterPills();
  renderSvLib();
  refreshSvTrackViews();
};
for (const [id, toggle] of [
    ['sv-pill-fav', () => { favOnly = !favOnly; }],
    ['sv-pill-lossless', () => { losslessOnly = !losslessOnly; }],
    ['sv-pill-comp', () => { compilationOnly = !compilationOnly; }]]) {
  const b = el(id);
  if (b) b.onclick = () => { toggle(); window.__bpRefreshSvFilters(); if (window.render) render(); };
}
el('sv-library').onclick = () => {
  libPage.mode = 'library'; libPage.query = '';
  el('sv-log').textContent = '라이브러리 불러오는 중…';
  loadLibraryPage(true);
};
el('sv-search').onclick = () => {
  const q = val('sv-lib-q');
  if ((window.__bpServer || '') === 'vuio') {
    const box = el('dlna-search-q'); if (box) box.value = q;
    if (window.__bpDlnaSearch) window.__bpDlnaSearch();
    return;
  }
  if (!q) { log('sv-log', '검색어를 입력하세요.'); return; }
  const kind = svCfg().kind;
  if (!['gonic', 'navidrome', 'subsonic'].includes(kind)) {
    renderSvLib();
    log('sv-log', kind.toUpperCase() + '는 불러온 라이브러리 안에서만 검색해요.');
    return;
  }
  libPage.mode = 'search'; libPage.query = q;
  el('sv-log').textContent = '서버에서 검색 중…';
  loadLibraryPage(true);
};
async function playServerTrack(row) {
  const title = str(field(row, ['title', 'name'])), artist = str(field(row, ['artist']));
  const kind = svCfg().kind;
  let url = kind === 'lms' ? '' : str(field(row, ['stream_url', 'streamUrl', 'stream', 'url']));
  if (url && !/^https?:\/\//.test(url)) url = '';
  try {
    if (['gonic', 'navidrome', 'subsonic'].includes(kind) && !url) {
      const r = await serverCmd('stream_url', { id: svId(row), trackId: svId(row), path: str(field(row, ['path', 'file'])) });
      const p = parse(r);
      url = typeof p === 'string' && p.startsWith('http') ? p : str(field(p, ['url', 'streamUrl', 'stream_url']));
    }
    if (url) {
      const refs = registerServerMeta([svEntry(row, 'play')]);
      const t = tracks.find(x => x.path === refs[0]);
      if (t) { cur = tracks.indexOf(t); }
      const qi = (state.queue || []).indexOf(refs[0]);
      if (qi >= 0) { state.queuePos = state.queuePos || {};
        state.queuePos[window.__bpServer || 'tocata'] = qi; save(); }
      audio.src = url;
      await audio.play();
      el('now').textContent = title + (artist ? ' — ' + artist : '');
      el('now-sub').textContent = [artist, str(field(row, ['album']))].filter(Boolean).join(' · ');
      (el('play-ic')||el('play')).textContent = '⏸';
      if (window.renderQueue) renderQueue();
      log('sv-log', '재생 (스트림): ' + artist + ' - ' + title);
    } else {
      const r = await serverCmd('play', { id: svId(row), trackId: svId(row), path: str(field(row, ['path', 'file'])), file: str(field(row, ['path', 'file'])) });
      el('now').textContent = title + (artist ? ' — ' + artist : '');
      log('sv-log', '재생 명령 (' + kind + '): ' + artist + ' - ' + title + '\n' + pretty(r));
    }
  } catch (e) { log('sv-log', '재생 실패: ' + errText(e)); el('now-sub').textContent = '재생 실패: ' + errText(e); }
}
// 서버 탭 안쪽 보기 전환
function showSvView(v) {
  if (window.showBuffloTab) window.showBuffloTab('server');
  document.querySelectorAll('#sv-nav button').forEach(b => b.classList.toggle('on', b.dataset.svview === v));
  document.querySelectorAll('.sv-view').forEach(s2 => { s2.hidden = s2.id !== 'sv-view-' + v; });
  if (window.refreshGridSizes) setTimeout(window.refreshGridSizes, 0);
}
window.__showSvView = showSvView;
el('sv-nav').onclick = e => {
  const v = e.target.dataset.svview; if (!v) return;
  showSvView(v);
  if (v === 'genres' && !svGenres.length) loadGenres();
  if (v === 'playlists' && !svPlRows.length) loadServerPlaylists().catch(err => log('sv-log', '플레이리스트 목록 실패: ' + errText(err)));
  if (v === 'folders' && !svFolders.length && !svFolderRows.length) loadFolder('', '', true);
};

// ---------- 장르 ----------
function renderGenres() {
  const q = val('sv-genre-q').toLowerCase();
  const rows = svGenres.filter(g => !q || str(field(g, ['name'])).toLowerCase().includes(q));
  if (!rows.length) {
    el('sv-genre-list').innerHTML = '<p class="hint">장르 없음 — [장르 불러오기]를 누르세요.</p>';
    return;
  }
  el('sv-genre-list').innerHTML = '<div id="sv-genre-grid" class="sv-simple-grid"></div>';
  const norm = rows.map(g => ({ _rowKey: 'g:' + svGenres.indexOf(g), _g: g,
    name: str(field(g, ['name'])), count: +field(g, ['count']) || 0 }));
  if (!(window.renderSimpleGrid && window.renderSimpleGrid('sv-genre-grid', norm, [
    { field: 'name', headerName: '장르', flex: 1, minWidth: 160, tooltipField: 'name' },
    { field: 'count', headerName: '곡수', width: 90, valueFormatter: p => p.value || '' }
  ], row => openServerGenre(row._g)))) {
    el('sv-genre-list').innerHTML = '<p class="hint">ag-grid를 불러오지 못했어요.</p>';
  }
}
async function openServerGenre(g) {
  if (!g) return;
  const name = str(field(g, ['name']));
  el('sv-genre-title').textContent = '🏷 ' + name;
  if (window.__bpServer === 'vuio') {
    svGenreRows = svRows.filter(r =>
      str(field(r, ['genre'])).split(/[;,]/).map(x => x.trim()).includes(name));
    setSvTracks('sv-genre-tracks', svGenreRows, 'genre');
    log('sv-log', '장르 "' + name + '" ' + svGenreRows.length + '곡');
    return;
  }
  el('sv-genre-tracks').innerHTML = '<p class="hint">불러오는 중…</p>';
  try {
    const r = await serverCmd('genre_tracks', { genre: name, name: name, id: str(field(g, ['id'])) });
    svGenreRows = rowsOf(r);
    setSvTracks('sv-genre-tracks', svGenreRows, 'genre');
    log('sv-log', '장르 "' + name + '" ' + svGenreRows.length + '곡');
  } catch (err) {
    el('sv-genre-tracks').innerHTML = '<p class="hint">불러오기 실패</p>';
    log('sv-log', '장르 곡 실패: ' + errText(err));
  }
}
el('sv-genre-q').oninput = renderGenres;
async function loadGenres() {
  if (window.__bpServer === 'vuio') {
    // DLNA 장르는 지금 폴더 곡에서 센다 (서버 명령 없음).
    const counts = new Map();
    for (const r of svRows) for (const g of str(field(r, ['genre'])).split(/[;,]/).map(x => x.trim()).filter(Boolean))
      counts.set(g, (counts.get(g) || 0) + 1);
    svGenres = [...counts].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko'));
    window.__bpServerGenres = svGenres;
    renderGenres();
    if (window.__bpRefreshGenres) window.__bpRefreshGenres(true);
    return;
  }
  const slotAtStart = svScreenSlot;
  log('sv-log', '장르 불러오는 중…');
  try {
    const r = await serverCmd('genres', {});
    if (svScreenSlot !== slotAtStart) return; // 서버를 바꾼 뒤 도착한 장르는 버린다
    const p = parse(r);
    svGenres = (p && Array.isArray(p.genres)) ? p.genres : rowsOf(r);
    window.__bpServerGenres = svGenres;
    renderGenres();
    if (window.__bpRefreshGenres) window.__bpRefreshGenres(true);
    log('sv-log', '장르 ' + svGenres.length + '개');
  } catch (e) { log('sv-log', '장르 불러오기 실패: ' + errText(e)); }
}
el('sv-genres-btn').onclick = loadGenres;
window.__bpLoadGenres = loadGenres;
// ---------- 플레이리스트 ----------
async function loadServerPlaylists() {
  if (window.__bpServer === 'vuio') {
    // DLNA는 왼쪽 로컬 플레이리스트를 쓴다. 서버 플레이리스트 명령을 보내지 않는다.
    svPlRows = []; renderServerPlaylists(); return svPlRows;
  }
  const r = await serverCmd('playlists', {});
  const p = parse(r);
  svPlRows = (p && Array.isArray(p.playlists)) ? p.playlists : rowsOf(r);
  renderServerPlaylists();
  return svPlRows;
}
window.__bpLoadPlaylists = loadServerPlaylists;
function renderServerPlaylists() {
  if (!svPlRows.length) {
    el('sv-pl-list').innerHTML = '<p class="hint">플레이리스트 없음</p>';
  } else {
    el('sv-pl-list').innerHTML = '<div id="sv-pl-grid" class="sv-simple-grid"></div>';
    const norm = svPlRows.map((pl, i) => ({ _rowKey: 'pl:' + i, _i: i, _pl: pl,
      name: str(field(pl, ['name', 'title'])), id: str(field(pl, ['id', 'playlistId'])),
      count: field(pl, ['songCount', 'count', 'total']) || '' }));
    const pick = row => {
      el('sv-pl-id').value = row.id;
      svCurrentPl = { id: row.id, name: row.name };
      log('sv-log', '플레이리스트 선택: ' + row.name);
    };
    if (!(window.renderSimpleGrid && window.renderSimpleGrid('sv-pl-grid', norm, [
      { field: 'name', headerName: '플레이리스트', flex: 1, minWidth: 160, tooltipField: 'name' },
      { field: 'id', headerName: 'ID', width: 170, tooltipField: 'id' },
      { field: 'count', headerName: '곡수', width: 76 },
      { headerName: '작업', width: 190, pinned: 'right', sortable: false, filter: false,
        cellRenderer: p => window.gridActionWrap([
          window.gridBtn('선택', '선택', () => pick(p.data)),
          window.gridBtn('곡 보기', '곡 보기', () => { pick(p.data); loadPlaylistTracks(p.data.id, p.data.name); }),
          window.gridBtn('삭제', '삭제', () => deleteServerPlaylist(p.data.id, p.data.name))
        ]) }
    ], row => pick(row)))) {
      el('sv-pl-list').innerHTML = '<p class="hint">ag-grid를 불러오지 못했어요.</p>';
    }
  }
}
window.__bpLoadPlaylistTracks = (...a) => loadPlaylistTracks(...a);
// v0.11.0 왼쪽 플레이리스트 대표곡 아이콘: 플레이리스트 곡 중 무작위 한 곡의 표지를 쓴다.
// 곡 목록을 한 번만 불러와 캐시하고, 실패하면 플레이리스트 자체 표지(coverArt)로 대신한다.
const plCoverCacheSv = new Map();
let plCoverChain = Promise.resolve();
window.__bpPlaylistRandomCover = function (row) {
  const run = () => fetchPlaylistRandomCover(row);
  const p = plCoverChain.then(run, run);
  plCoverChain = p.catch(() => {});
  return p;
};
async function fetchPlaylistRandomCover(row) {
  const pid = str(field(row, ['id', 'playlistId'])) || str(field(row, ['name', 'title']));
  const count = field(row, ['songCount', 'count', 'total']) || '';
  const cacheKey = (window.__bpServer || 'tocata') + ':' + pid + ':' + count;
  if (plCoverCacheSv.has(cacheKey)) return plCoverCacheSv.get(cacheKey);
  let ref = '';
  try {
    const r = await serverCmd('playlist_tracks', { id: pid, playlistId: pid, name: str(field(row, ['name', 'title'])) });
    const rows = rowsOf(r).filter(x => svId(x));
    if (rows.length) {
      const pick = rows[Math.floor(Math.random() * rows.length)];
      ref = registerServerMeta([svEntry(pick, 'pl-cover')])[0] || '';
    }
  } catch (e) { /* 표지 실패는 아이콘 자리표시로 둔다 */ }
  if (!ref) {
    const coverArt = str(field(row, ['coverArt', 'cover_art']));
    if (coverArt) {
      // 플레이리스트 표지를 곡 표지처럼 쓰기 위해 임시 참조에 메타를 붙인다.
      const cfg = svCfg();
      ref = 'svref://' + (cfg.slot || 0) + '/' + cfg.kind + '/' + encodeURIComponent(pid);
      state.serverTrackMeta = state.serverTrackMeta || {};
      state.serverTrackMeta[ref] = { ...(state.serverTrackMeta[ref] || {}),
        slot: cfg.slot || 0, kind: cfg.kind, trackId: pid, coverArt,
        title: str(field(row, ['name', 'title'])) };
    }
  }
  plCoverCacheSv.set(cacheKey, ref);
  return ref;
};
async function loadPlaylistTracks(id, name) {
  if (!id) { log('sv-log', '플레이리스트 ID를 선택/입력하세요.'); return; }
  svCurrentPl = { id: id, name: name || '' };
  el('sv-pl-id').value = id;
  el('sv-pl-title').textContent = '📃 ' + (name || id);
  el('sv-pl-tracks').innerHTML = '<p class="hint">불러오는 중…</p>';
  try {
    const r = await serverCmd('playlist_tracks', { id: id, playlistId: id, name: name || '' });
    svPlTrackRows = rowsOf(r);
    setSvTracks('sv-pl-tracks', svPlTrackRows, 'playlist');
    syncQueueToServerRows(displayedSvRows(svPlTrackRows), null, name || id);
    log('sv-log', '플레이리스트 "' + (name || id) + '" ' + svPlTrackRows.length + '곡');
  } catch (e) {
    el('sv-pl-tracks').innerHTML = '<p class="hint">불러오기 실패</p>';
    log('sv-log', '플레이리스트 곡 실패: ' + errText(e));
  }
}
el('sv-pl-list-btn').onclick = async () => {
  try { const rows = await loadServerPlaylists(); log('sv-log', '플레이리스트 ' + rows.length + '개'); }
  catch (e) { log('sv-log', '플레이리스트 목록 실패: ' + errText(e)); }
};
el('sv-pl-create').onclick = async () => {
  const name = val('sv-pl-name');
  if (!name) { log('sv-log', '새 플레이리스트 이름을 입력하세요.'); return; }
  try {
    log('sv-log', '플레이리스트 생성 "' + name + '": ' + pretty(await serverCmd('playlist_create', { name: name })));
    el('sv-pl-name').value = '';
    await loadServerPlaylists();
  } catch (e) { log('sv-log', '생성 실패: ' + errText(e)); }
};
async function deleteServerPlaylist(id, name) {
  if (!id) { log('sv-log', '플레이리스트 ID를 선택/입력하세요.'); return; }
  if (!confirm('플레이리스트 "' + (name || id) + '"를 삭제할까요?')) return;
  try {
    log('sv-log', '플레이리스트 삭제: ' + pretty(await serverCmd('playlist_delete', { id: id, playlistId: id })));
    svPlTrackRows = []; el('sv-pl-tracks').innerHTML = '<p class="hint">삭제했어요.</p>';
    await loadServerPlaylists();
  } catch (e) { log('sv-log', '삭제 실패: ' + errText(e)); }
}
el('sv-pl-delete').onclick = () => deleteServerPlaylist(val('sv-pl-id'), svCurrentPl && svCurrentPl.name);
el('sv-pl-tracks-btn').onclick = () => loadPlaylistTracks(val('sv-pl-id'), svCurrentPl && svCurrentPl.name);
el('sv-pl-rename-btn').onclick = async () => {
  const id = val('sv-pl-id'), name = val('sv-pl-rename');
  if (!id || !name) { log('sv-log', '플레이리스트를 선택하고 새 이름을 입력하세요.'); return; }
  try {
    const r = await serverCmd('playlist_rename', { id: id, playlistId: id, name: name, newName: name });
    const p = parse(r);
    log('sv-log', '이름 변경: ' + name + ' ' + pretty(r));
    if (field(p, ['id'])) el('sv-pl-id').value = str(field(p, ['id']));
    svCurrentPl = { id: el('sv-pl-id').value, name: name };
    el('sv-pl-title').textContent = '📃 ' + name;
    el('sv-pl-rename').value = '';
    await loadServerPlaylists();
  } catch (e) { log('sv-log', '이름 변경 실패: ' + errText(e)); }
};
el('sv-pl-add').onclick = async () => {
  const pid = val('sv-pl-id'), track = val('sv-pl-track');
  if (!pid || !track) { log('sv-log', '플레이리스트 ID와 곡 ID/경로가 필요해요. 목록에서 [선택]을 누르세요.'); return; }
  try {
    log('sv-log', '곡 추가: ' + pretty(await serverCmd('playlist_add', { playlistId: pid, id: pid, trackId: track, path: track })));
    if (svCurrentPl && svCurrentPl.id === pid) await loadPlaylistTracks(pid, svCurrentPl.name);
    await loadServerPlaylists();
  } catch (e) { log('sv-log', '곡 추가 실패: ' + errText(e)); }
};

// ---------- 폴더 ----------
async function loadFolder(id, name, reset) {
  if (reset) svFolderStack = [];
  const slotAtStart = svScreenSlot;
  el('sv-folder-path').textContent = '불러오는 중…';
  try {
    const r = await serverCmd('folders', { id: id || '', path: id || '' });
    if (svScreenSlot !== slotAtStart) return; // 서버를 바꾼 뒤 도착한 페이지는 버린다
    const p = parse(r) || {};
    svFolders = Array.isArray(p.folders) ? p.folders : [];
    svFolderRows = Array.isArray(p.tracks) ? p.tracks : [];
    const pls = Array.isArray(p.playlists) ? p.playlists : [];
    el('sv-folder-path').textContent = '📁 ' + (svFolderStack.length ? svFolderStack.map(x => x.name).join(' / ') : '(루트)');
    const folderRows = [
      ...svFolders.map((f, i) => ({ _rowKey: 'f:' + i, _f: f, kind: '📁 폴더',
        name: str(field(f, ['name'])) })),
      ...pls.map((pl, i) => ({ _rowKey: 'p:' + i, _f: null, kind: '📃 플레이리스트',
        name: str(field(pl, ['name'])) }))
    ];
    if (!folderRows.length) {
      el('sv-folder-list').innerHTML = '<p class="hint">하위 폴더 없음</p>';
    } else {
      el('sv-folder-list').innerHTML = '<div id="sv-folder-grid" class="sv-simple-grid"></div>';
      const openFolder = row => {
        if (!row._f) return;
        const fid = str(field(row._f, ['id', 'path'])), fname = str(field(row._f, ['name']));
        svFolderStack.push({ id: fid, name: fname });
        loadFolder(fid, fname, false);
      };
      if (!(window.renderSimpleGrid && window.renderSimpleGrid('sv-folder-grid', folderRows, [
        { field: 'kind', headerName: '종류', width: 130 },
        { field: 'name', headerName: '이름', flex: 1, minWidth: 180, tooltipField: 'name' },
        { headerName: '작업', width: 82, pinned: 'right', sortable: false, filter: false,
          cellRenderer: p => p.data._f ? window.gridActionWrap([
            window.gridBtn('열기', '열기', () => openFolder(p.data))]) : '' }
      ], row => openFolder(row)))) {
        el('sv-folder-list').innerHTML = '<p class="hint">ag-grid를 불러오지 못했어요.</p>';
      }
    }
    if (svFolderRows.length) setSvTracks('sv-folder-tracks', svFolderRows, 'folder');
    else el('sv-folder-tracks').innerHTML = '<p class="hint">이 폴더에 곡 없음</p>';
    log('sv-log', '폴더 ' + (name || id || '루트') + ': 하위 폴더 ' + svFolders.length + '개, 곡 ' + svFolderRows.length + '개');
  } catch (e) {
    el('sv-folder-path').textContent = '';
    log('sv-log', '폴더 불러오기 실패: ' + errText(e));
  }
}
el('sv-folder-root').onclick = () => loadFolder('', '', true);
el('sv-folder-refresh').onclick = () => {
  const cur = svFolderStack[svFolderStack.length - 1];
  loadFolder(cur ? cur.id : '', cur ? cur.name : '', false);
};
el('sv-folder-up').onclick = () => {
  svFolderStack.pop();
  const cur = svFolderStack[svFolderStack.length - 1];
  loadFolder(cur ? cur.id : '', cur ? cur.name : '', false);
};

// ---------- 설정 · 재스캔 · 설정 파일 ----------
function renderServerSettings(p) {
  const rows = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== '') rows.push([k, v]); };
  add('종류', p.kind); add('주소', p.url); add('버전', p.serverVersion || p.version);
  add('사용자', p.user); add('곡', p.songs); add('앨범', p.albums); add('아티스트', p.artists); add('장르', p.genres);
  add('스캔 중', p.scanning === undefined ? '' : (p.scanning ? '예' : '아니오'));
  add('스캔 곡수', p.scanCount); add('마지막 스캔', p.lastScan);
  add('음악 폴더', p.musicDirectory); add('플레이리스트 폴더', p.playlistDirectory);
  if (Array.isArray(p.musicFolders) && p.musicFolders.length)
    add('뮤직 폴더', p.musicFolders.map(f => str(field(f, ['name'])) + ' (' + str(field(f, ['id'])) + ')').join(', '));
  if (Array.isArray(p.players) && p.players.length)
    add('플레이어', p.players.map(pl => str(field(pl, ['name'])) + (field(pl, ['connected']) ? ' · 연결됨' : '')).join(', '));
  if (Array.isArray(p.outputs) && p.outputs.length)
    add('출력', p.outputs.map(o => str(field(o, ['outputname'])) + (str(field(o, ['outputenabled'])) === '1' ? ' · 켜짐' : ' · 꺼짐')).join(', '));
  el('sv-settings-result').innerHTML = rows.length ?
    '<div class="x-tablewrap"><table><tbody>' + rows.map(r =>
      '<tr><th>' + esc(r[0]) + '</th><td>' + esc(str(r[1])) + '</td></tr>').join('') + '</tbody></table></div>'
    : '<pre class="log">' + esc(pretty(p)) + '</pre>';
}
el('sv-settings-btn').onclick = async () => {
  log('sv-log', '서버 설정·정보 불러오는 중…');
  try {
    const r = await serverCmd('settings', {});
    renderServerSettings(parse(r) || {});
    log('sv-log', '서버 설정·정보를 불러왔어요.');
  } catch (e) { log('sv-log', '서버 설정 실패: ' + errText(e)); }
};
el('sv-rescan').onclick = async () => {
  if (!confirm('서버 라이브러리 재스캔을 시작할까요?')) return;
  try {
    const r = await serverCmd('rescan', {});
    const p = parse(r);
    log('sv-log', str(field(p, ['message'])) || ('재스캔 시작: ' + pretty(r)));
  } catch (e) { log('sv-log', '재스캔 실패: ' + errText(e)); }
};
el('sv-export').onclick = () => {
  syncState(true);
  const servers = (Array.isArray(state.servers) ? state.servers : [state.server || {}])
    .map(s => ({ name: s.name || '', kind: s.kind || 'gonic', url: s.url || '', user: s.user || '',
                 })); // 비밀번호는 빼고 내보냄
  const data = { app: 'BuffloSonic', version: '0.20.0', serverSlot: state.serverSlot || 0, servers: servers };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'buffloplayer-server-settings.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  log('sv-log', '설정 파일을 내보냈어요 (비밀번호 제외).');
};
el('sv-import').onchange = async e => {
  const file = e.target.files && e.target.files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data.servers) ? data.servers : (data.server ? [data.server] : []);
    if (!list.length) throw new Error('서버 설정이 없는 파일이에요');
    const old = Array.isArray(state.servers) ? state.servers : [];
    state.servers = [0].map(i => {
      const s = list[i] || old[i] || {};
      return { name: s.name || '', kind: s.kind || 'gonic', url: s.url || '', user: s.user || '',
               pass: s.pass || (old[i] && old[i].pass) || '' };
    });
    state.serverSlot = 0;
    const cur = state.servers[state.serverSlot];
    el('sv-name').value = cur.name; el('sv-kind').value = cur.kind; el('sv-url').value = cur.url;
    el('sv-user').value = cur.user; el('sv-pass').value = cur.pass;
    document.querySelectorAll('#sv-slots button').forEach(b =>
      b.classList.toggle('on', +b.dataset.svslot === state.serverSlot));
    syncState(true);
    log('sv-log', '설정을 가져왔어요. 비밀번호는 기존 값을 유지했으니 확인하세요.');
  } catch (err) { log('sv-log', '설정 가져오기 실패: ' + errText(err)); }
  e.target.value = '';
};
[['sv-ctl-play', 'play'], ['sv-ctl-pause', 'pause'], ['sv-ctl-stop', 'stop'], ['sv-ctl-prev', 'previous'], ['sv-ctl-next', 'next'], ['sv-ctl-status', 'status']]
  .forEach(([id, action]) => {
    el(id).onclick = async () => {
      try { log('sv-log', '[' + action + '] ' + pretty(await serverCmd(action, {}))); }
      catch (e) { log('sv-log', '[' + action + '] 실패: ' + errText(e)); }
    };
  });
el('sv-ctl-vol-btn').onclick = async () => {
  const volume = +el('sv-ctl-vol').value;
  try { log('sv-log', '[volume ' + volume + '] ' + pretty(await serverCmd('volume', { volume: volume }))); }
  catch (e) { log('sv-log', '[volume] 실패: ' + errText(e)); }
};

// ---------- 초기화 ----------
for (const id of ['theme-select','theme-select-top']) {
  const sel = el(id);
  if (sel) sel.addEventListener('change', e => {
    themeTouched = true;
    state.theme = applyTheme(e.target.value);
    syncState(true);
  });
}
restoreTheme();
let restoreTries = 0;
const restoreTimer = setInterval(() => {
  restoreTheme();
  if (window.__stateRestored || ++restoreTries >= 16) clearInterval(restoreTimer);
}, 500);
})();
