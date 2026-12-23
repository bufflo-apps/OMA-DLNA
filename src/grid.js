// BuffloPlayer v0.5.0 — 모든 리스트를 ag-grid(로컬 번들, 네트워크 없음)로 렌더링
// 깨지던 원인: 열 너비 고정 없는 <table>이라 긴 제목·앨범명이 칸을 밀어내고,
// 행 span에 display:block이 없어 말줄임이 안 먹어 큐/아티스트/장르/플레이리스트 행이 겹쳤다.
(() => {
'use strict';
const el = id => document.getElementById(id);
const gesc = s => String(s == null ? '' : s).replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const grids = {};           // name -> api
const gridHosts = {};       // name -> host element (폭 측정용)
const gridContextHandlers = {}; // name -> 우클릭 핸들러 (최신 핸들러로 교체)
// v0.10.0 우클릭 팝업 즉시: ag-grid의 onCellContextMenu만 기다리면
// 오른쪽 버튼을 눌렀다 떼는 시점/그리드 내부 처리에 따라 늦거나 안 뜰 수 있다.
// 그래서 호스트에서 mousedown(오른쪽 버튼)을 캡처 단계로 직접 잡아
// 누르는 순간 바로 메뉴를 띄우고, 뒤이어 오는 contextmenu는 막는다.
function attachInstantContextMenu(name, host) {
  if (!host || host.dataset.bpCtx) return;
  host.dataset.bpCtx = '1';
  const resolve = e => {
    const row = e.target && e.target.closest ? e.target.closest('.ag-row') : null;
    if (!row) return null;
    const idx = parseInt(row.getAttribute('row-index'), 10);
    const api = grids[name];
    if (!api || isNaN(idx)) return null;
    let node = null;
    try { node = api.getDisplayedRowAtIndex && api.getDisplayedRowAtIndex(idx); } catch (err) {}
    if (!node && api.forEachNode) api.forEachNode(n => { if (n.rowIndex === idx) node = n; });
    return node && node.data ? { data: node.data, event: e } : null;
  };
  host.addEventListener('mousedown', e => {
    if (e.button !== 2) return;
    const hit = resolve(e);
    if (!hit || !gridContextHandlers[name]) return;
    if (window.__bpHideHover) window.__bpHideHover();
    e.preventDefault(); e.stopPropagation();
    gridContextHandlers[name](hit);
  }, true);
  host.addEventListener('contextmenu', e => {
    if (resolve(e)) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}
const sigs = {};            // name -> 마지막 데이터 서명 (같은 데이터면 행 재생성 안 함)
const coverCache = {};
let browseKind = 'albums';
let trackSyncing = false;

function gridTheme() {
  if (!window.agGrid || !agGrid.themeQuartz) return undefined;
  // v12 공통 테마 8종과 같은 색 (기본 카페 카라멜)
  const THEMES = {
    'deep-navy': { backgroundColor:'#151526', foregroundColor:'#f3ead7', headerBackgroundColor:'#1d1d33', headerTextColor:'#a8a2ba', borderColor:'#2b2b47', oddRowBackgroundColor:'#121222', accentColor:'#8ea2ff', rowHoverColor:'#23233d', selectedRowBackgroundColor:'#2a2a4d' },
    'onyx-green': { backgroundColor:'#121212', foregroundColor:'#ffffff', headerBackgroundColor:'#1f1f1f', headerTextColor:'#b3b3b3', borderColor:'#2a2a2a', oddRowBackgroundColor:'#181818', accentColor:'#1ed760', rowHoverColor:'#232323', selectedRowBackgroundColor:'#2a2a2a' },
    'dark-green': { backgroundColor:'#0c1210', foregroundColor:'#e6f2ea', headerBackgroundColor:'#122019', headerTextColor:'#93b3a1', borderColor:'#1f3a2d', oddRowBackgroundColor:'#0a1510', accentColor:'#35d07f', rowHoverColor:'#173d28', selectedRowBackgroundColor:'#173d28' },
    navy: { backgroundColor:'#0d1526', foregroundColor:'#e8eefc', headerBackgroundColor:'#14203a', headerTextColor:'#93a5c9', borderColor:'#24365c', oddRowBackgroundColor:'#0a1222', accentColor:'#8fb0ec', rowHoverColor:'#1b2a47', selectedRowBackgroundColor:'#1b2a47' },
    'dark-gray': { backgroundColor:'#1a1c1f', foregroundColor:'#eceff3', headerBackgroundColor:'#22252a', headerTextColor:'#a3abb6', borderColor:'#34383f', oddRowBackgroundColor:'#15171a', accentColor:'#c2cad6', rowHoverColor:'#2c313a', selectedRowBackgroundColor:'#2c313a' },
    caramel: { backgroundColor:'#fffaf0', foregroundColor:'#43301f', headerBackgroundColor:'#fbf3e2', headerTextColor:'#7a5c3e', borderColor:'#d8c3a5', oddRowBackgroundColor:'#f7ead2', accentColor:'#b7793c', rowHoverColor:'#f0dcba', selectedRowBackgroundColor:'#f0dcba' },
    'light-gray': { backgroundColor:'#f7f7f8', foregroundColor:'#2b2e33', headerBackgroundColor:'#eff0f2', headerTextColor:'#666c75', borderColor:'#c9ccd1', oddRowBackgroundColor:'#eceef0', accentColor:'#6b7280', rowHoverColor:'#dde1e6', selectedRowBackgroundColor:'#dde1e6' },
    slate: { backgroundColor:'#f7f9fc', foregroundColor:'#26313f', headerBackgroundColor:'#edf1f6', headerTextColor:'#647488', borderColor:'#c2cedd', oddRowBackgroundColor:'#e6edf5', accentColor:'#4a6a8a', rowHoverColor:'#d7e2ee', selectedRowBackgroundColor:'#d7e2ee' }
  };
  const p = THEMES[document.documentElement.dataset.theme] || THEMES.caramel;
  return agGrid.themeQuartz.withParams(Object.assign({ fontSize: 14, rowHeight: 56, headerHeight: 42 }, p));
}
function makeGrid(name, hostId, options) {
  const host = el(hostId);
  if (options && options.onCellContextMenu)
    gridContextHandlers[name] = options.onCellContextMenu;
  if (grids[name]) { attachInstantContextMenu(name, host); attachHover(name, host); return grids[name]; }
  if (!host || !window.agGrid || !agGrid.createGrid) return null;
  gridHosts[name] = host;
  try {
    const opts = Object.assign({}, options);
    delete opts.onCellContextMenu; // 위 attachInstantContextMenu가 대신 즉시 띄운다
    grids[name] = agGrid.createGrid(host, Object.assign({
      theme: gridTheme(), rowData: [], animateRows: false,
      preventDefaultOnContextMenu: true,
      defaultColDef: { sortable: true, filter: true, resizable: true, cellDataType: false,
        suppressHeaderMenuButton: false },
      overlayNoRowsTemplate: '<span class="ag-overlay-no-rows-center">목록이 비어 있어요</span>'
    }, opts));
    attachInstantContextMenu(name, host);
    attachHover(name, host);
    return grids[name];
  } catch (e) { console.warn('ag-grid 초기화 실패: ' + name, e); return null; }
}
function setRows(name, api, rows, sig) {
  if (!api) return;
  if (sigs[name] === sig) { try { api.refreshCells({ force: true }); } catch (e) {} return; }
  sigs[name] = sig;
  api.setGridOption('rowData', rows);
}
window.clearTrackGridFilters = function () {
  const api = grids.track; if (!api) return;
  try { api.setFilterModel(null); } catch (e) {}
  try { api.onFilterChanged(); } catch (e) {}
};
window.refreshGridSizes = function () {
  // v0.10.0: 가운데 리스트를 확장/축소해도 깨지지 않게 한다.
  // - 폭은 center가 아니라 실제 그리드 호스트 폭으로 잰다 (패딩·도구줄 차이 때문).
  // - 숨은 그리드는 건드리지 않는다 (0 크기로 sizeColumnsToFit하면 열이 굳는다).
  // - 좁아지면 크기·재생 → 트랙 → 장르/연도 → 앨범 순으로 보조 열부터 숨기고,
  //   제목·가수·작업은 끝까지 남긴다. Bufflo 4단은 장르/연도를 더 좁을 때까지 유지한다.
  // - sizeColumnsToFit은 가운데 곡 리스트(track/서버)에만 한다.
  //   왼쪽·Queue 그리드까지 맞추면 고정 열이 찌그러진다.
  Object.entries(grids).forEach(([name, api]) => {
    const host = gridHosts[name];
    const cw = host ? host.clientWidth : 0;
    if (!cw || cw < 40) return;               // 숨었거나 아직 크기 없음
    const centerList = name === 'track' || name.startsWith('sv-');
    try {
      // v0.15.0: 리스트 열은 앨범사진·가수·곡·연도·장르만이라 숨길 보조 열이 없다.
      if (centerList) api.sizeColumnsToFit();
    } catch (e) {}
  });
};
// 창 크기·레이아웃 변경으로 가운데/오른쪽 폭이 바뀌면 비율에 맞춰 다시 맞춘다.
let __bpResizeT = 0;
const __bpOnResize = () => {
  clearTimeout(__bpResizeT);
  __bpResizeT = setTimeout(() => { if (window.refreshGridSizes) window.refreshGridSizes(); }, 60);
};
window.addEventListener('resize', __bpOnResize);
if (window.ResizeObserver) {
  const ro = new ResizeObserver(__bpOnResize);
  ['center', 'queue-panel', 'side', 'track-grid', 'album-grid'].forEach(id => { const n = el(id); if (n) ro.observe(n); });
}
// 테마 바뀌면 모든 그리드 테마도 따라감
new MutationObserver(() => {
  const th = gridTheme();
  if (th) Object.values(grids).forEach(api => { try { api.setGridOption('theme', th); } catch (e) {} });
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

let coverActive = 0; const coverQueue = [];
function coverSlot() {
  return new Promise(res => {
    const run = () => { if (coverActive < 4) { coverActive++; res(); } else coverQueue.push(run); };
    run();
  });
}
function loadCover(path, img) { window.bindCover(img, path); }
// v0.15.0 연도 헤더 클릭 정렬: 연도 없는 곡은 오름/내림 모두 뒤로
const yearComparator = (a, b, na, nb, isDescending) => {
  const ya = +a || 0, yb = +b || 0;
  if (!ya && !yb) return 0;
  if (!ya) return isDescending ? -1 : 1;
  if (!yb) return isDescending ? 1 : -1;
  return ya - yb;
};
// v0.15.0 마우스오버 곡/앨범 정보 팝업: 마우스를 따라다니고 화면 밖으로 나가지 않으며
// 우클릭 메뉴가 열리면 숨긴다. 가운데 리스트·서버 리스트·Queue 행에 붙는다.
let hoverEl = null, hoverKey = '';
function hideHover() { if (hoverEl) hoverEl.hidden = true; hoverKey = ''; }
window.__bpHideHover = hideHover;
function hoverInfo(name, data) {
  if (!data) return null;
  if (name === 'track') return data;
  if (name.startsWith('sv-')) {
    const r = data._orig || {};
    const srv = window.__bpServer;
    const slotKind = srv === 'vuio' ? [3, 'dlna'] : srv === 'gonic' ? [1, 'gonic']
      : srv === 'lms' ? [2, 'lms'] : [0, 'navidrome'];
    const ref = 'svref://' + slotKind[0] + '/' + slotKind[1] + '/' +
      encodeURIComponent(svIdSafe(r));
    return { title: data.title, artist: data.artist, album: data.album,
      genre: data.genre, year: data.year,
      // v0.21.0: 길이는 _duration, 원본 행, 저장 메타 순으로 찾는다 (하나라도 있으면 표시)
      duration: +data._duration || +r.duration ||
        +(((typeof state !== 'undefined' && state.serverTrackMeta) || {})[ref] || {}).duration || 0,
      track_no: r.track_no || r.track || r.trackNumber || '', size: r.size || 0,
      path: ref };
  }
  if (name === 'queue') return data.track || null;
  return null;
}
function showHover(info, x, y, key) {
  if (!hoverEl) {
    hoverEl = document.createElement('div');
    hoverEl.id = 'bp-hover-card';
    hoverEl.hidden = true;
    document.body.appendChild(hoverEl);
  }
  if (key !== hoverKey) {
    hoverKey = key;
    const dur = +info.duration || 0;
    const rows = [
      ['곡', info.title], ['가수', info.artist], ['앨범', info.album],
      ['연도', info.year || ''], ['장르', info.genre],
      ['길이', dur ? fmt(dur) : ''],
      ['트랙', info.track_no || ''],
      ['크기', info.size ? mb(info.size) : '']
    ].filter(r => r[1] !== '' && r[1] != null);
    hoverEl.innerHTML = '<div class="bp-hover-cover"><span>♫</span><img alt=""></div>' +
      '<div class="bp-hover-info"><b class="bp-hover-title">' +
      gesc(info.title || '(제목 없음)') + '</b>' +
      rows.slice(1).map(r => '<div class="bp-hover-row"><span>' + gesc(r[0]) +
        '</span><em>' + gesc(String(r[1])) + '</em></div>').join('') + '</div>';
    const coverImg = hoverEl.querySelector('.bp-hover-cover img');
    if (coverImg && info.path && window.bindCover) window.bindCover(coverImg, info.path);
    else if (coverImg) coverImg.remove();
  }
  hoverEl.hidden = false;
  const w = hoverEl.offsetWidth || 280, h = hoverEl.offsetHeight || 160;
  let left = x + 18, top = y + 18;
  if (left + w > innerWidth - 8) left = x - w - 14;
  if (top + h > innerHeight - 8) top = y - h - 14;
  hoverEl.style.left = Math.max(8, left) + 'px';
  hoverEl.style.top = Math.max(8, top) + 'px';
}
function attachHover(name, host) {
  if (!host || host.dataset.bpHover) return;
  host.dataset.bpHover = '1';
  host.addEventListener('mousemove', e => {
    if (menuEl) { hideHover(); return; }        // 우클릭 메뉴가 열려 있으면 숨김
    const row = e.target && e.target.closest ? e.target.closest('.ag-row') : null;
    if (!row) { hideHover(); return; }
    const idx = parseInt(row.getAttribute('row-index'), 10);
    const api = grids[name];
    if (!api || isNaN(idx)) { hideHover(); return; }
    let node = null;
    try { node = api.getDisplayedRowAtIndex && api.getDisplayedRowAtIndex(idx); } catch (err) {}
    if (!node && api.forEachNode) api.forEachNode(n => { if (n.rowIndex === idx) node = n; });
    const info = node && hoverInfo(name, node.data);
    if (!info || !(info.title || info.artist)) { hideHover(); return; }
    // v0.21.0: 길이가 뒤늦게 채워져도 팝업이 갱신되게 키에 길이를 넣는다
    showHover(info, e.clientX, e.clientY,
      name + ':' + idx + ':' + (info.path || info.title || '') + ':' + (+info.duration || 0));
  }, { passive: true });
  host.addEventListener('mouseleave', hideHover);
  host.addEventListener('mousedown', e => { if (e.button === 2) hideHover(); }, true);
  host.addEventListener('wheel', hideHover, { passive: true });
}
function coverCell(size, onPlay) {
  return p => {
    const w = document.createElement('span');
    w.className = 'grid-cover-wrap' + (onPlay ? ' cover-play' : '');
    w.textContent = '♫';
    const img = document.createElement('img');
    img.className = 'grid-cover'; img.alt = '';
    img.style.width = img.style.height = size + 'px';
    const path = p.data && (p.data.path || (p.data.track && p.data.track.path));
    if (path) loadCover(path, img);
    w.appendChild(img);
    if (onPlay) {
      w.title = '클릭하면 재생';
      w.onclick = e => { e.stopPropagation(); e.preventDefault(); onPlay(p.data); };
    }
    return w;
  };
}
function btn(label, title, fn, cls) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.title = title || label;
  b.className = 'grid-btn' + (cls ? ' ' + cls : '');
  b.onclick = e => { e.stopPropagation(); fn(e); };
  return b;
}
function actionWrap(buttons) {
  const s = document.createElement('span');
  s.className = 'grid-actions';
  buttons.forEach(b => s.appendChild(b));
  return s;
}
const isFav = path => typeof state !== 'undefined' && state.favorites.includes(path);
function toggleFav(path) {
  state.favorites = isFav(path) ? state.favorites.filter(x => x !== path) : [...state.favorites, path];
  save(); render();
  if (window.renderQueueGrid) window.renderQueueGrid();
}

// ---------- 가운데 곡 리스트 (Tracks/앨범 곡/플레이리스트/장르/아티스트/즐겨찾기/많이·최근 들음) ----------
function playFromList(t) {
  // 재생목록 안에서 재생하면 Queue를 그 재생목록 순서로 맞추고 현재곡 위치를 동기화한다.
  if (typeof pl !== 'undefined' && pl && window.__bpSyncQueueToPlaylist)
    window.__bpSyncQueueToPlaylist(t.path);
  playTrack(t);
}
window.__bpPlayFromList = playFromList;
// v0.19.0: 리스트 장르 열은 최대 2개까지만 (예: Folk, Country).
// 전체 장르는 마우스오버 팝업에서 그대로 보여준다 (원본 값은 안 바꿈).
function genreShort(v) {
  const gs = [...new Set(String(v || '').split(/[;,]/).map(g => g.trim()).filter(Boolean))];
  return gs.slice(0, 2).join(', ');
}
window.__bpGenreShort = genreShort;
function trackColumns() {
  // v0.15.0: 앨범사진·가수·곡·연도·장르만 표시한다. 앨범명·길이·크기·트랙·재생버튼·
  // 작업버튼 열은 없애고, 그 정보는 마우스오버 팝업으로 본다. 재생은 앨범사진 클릭.
  // v0.20.0: 앨범사진 앞 체크박스를 다시 살린다. 행 클릭(Ctrl/Shift) 다중선택도 그대로.
  return [
    { headerName: '앨범사진', width: 62, minWidth: 58, maxWidth: 66, pinned: 'left',
      sortable: false, filter: false, cellClass: 'grid-cover-cell',
      cellRenderer: coverCell(42, d => playFromList(d)) },
    { field: 'artist', headerName: '가수', minWidth: 120, flex: 1.1,
      cellClass: 'grid-artist-cell' },
    { field: 'title', headerName: '곡', minWidth: 180, flex: 2.4,
      cellClass: 'grid-title-cell' },
    { field: 'year', headerName: '연도', width: 82, minWidth: 72, maxWidth: 92,
      comparator: yearComparator, valueFormatter: p => p.value || '' },
    { field: 'genre', headerName: '장르', minWidth: 110, flex: 0.9,
      cellClass: 'grid-genre-cell', valueFormatter: p => genreShort(p.value) }
  ];
}
function ensureTrackGrid() {
  return makeGrid('track', 'track-grid', {
    columnDefs: trackColumns(), rowHeight: 56, headerHeight: 42, // 여백 있게 행 높이를 키워 여백 확보
    // v0.20.0: 앨범사진 앞 체크박스 + 클릭 다중선택 (Ctrl/Shift). 선택곡 바·저장 흐름은 그대로.
    rowSelection: { mode: 'multiRow', checkboxes: true, headerCheckbox: true,
      enableClickSelection: true, selectAll: 'filtered' },
    // v0.20.0: 체크박스는 앨범사진 앞 별도 열 (v0.15.0 방식 그대로 복원)
    selectionColumnDef: { width: 38, minWidth: 38, maxWidth: 42, pinned: 'left', resizable: false, sortable: false },
    getRowId: p => p.data.path,
    getRowClass: p => (typeof tracks !== 'undefined' && tracks[cur] === p.data) ? 'grid-now' : '',
    overlayNoRowsTemplate: '<span class="ag-overlay-no-rows-center">곡이 없어요 — 음악 폴더를 스캔하세요.</span>',
    onSelectionChanged: () => {
      if (trackSyncing || !grids.track) return;
      const sel = new Set(grids.track.getSelectedRows().map(t => t.path));
      view.forEach(t => { if (sel.has(t.path)) selected.add(t.path); else selected.delete(t.path); });
      const c = el('count');
      if (c) c.textContent = view.length + '곡 · 선택 ' + selected.size +
        (tracks.length !== view.length ? ' · 전체 ' + tracks.length + '곡' : '');
      if (selected.size) {
        document.body.classList.add('multi');
        const pill = el('pill-multi'); if (pill) pill.classList.add('on');
      }
    },
    onRowClicked: e => { if (!e.data) return; if (window.showTrackDetail) showTrackDetail(e.data); if (e.event && e.event.detail === 1 && e.column && e.column.getColId() === 'title') playFromList(e.data); },
    onRowDoubleClicked: e => { if (e.data) { if (window.showTrackDetail) showTrackDetail(e.data); playFromList(e.data); } },
    onCellContextMenu: e => { if (e.data) showTrackMenu(e.data, e.event, true); }
  });
}
let menuEl = null;
function queueAddPath(path) {
  state.queue = state.queue || []; state.queue.push(path); save();
  if (window.renderQueue) renderQueue();
}
function queueAddNextPath(path) {
  // 재생중인 곡 바로 다음에 끼워 넣는다 (Queue가 비었으면 맨 앞)
  state.queue = state.queue || [];
  const curPath = (typeof tracks !== 'undefined' && tracks[cur]) ? tracks[cur].path : '';
  let i = curPath ? state.queue.indexOf(curPath) : -1;
  if (i < 0) i = window.__bpQueuePos ? window.__bpQueuePos() : -1;
  state.queue.splice(i + 1, 0, path); save();
  if (window.renderQueue) renderQueue();
}
function stopPlayback() {
  const b = el('stop');
  if (b) b.click();
  else if (typeof audio !== 'undefined') { audio.pause(); audio.currentTime = 0; }
  if (window.__bpStopServer) window.__bpStopServer();
  if (window.renderQueueSide) renderQueueSide();
}
window.__bpQueueAddPath = queueAddPath;
window.__bpQueueAddNextPath = queueAddNextPath;
window.__bpStopPlayback = stopPlayback;
function showMenuItems(items, ev) {
  if (ev) ev.preventDefault();
  hideHover();
  hideTrackMenu();
  menuEl = document.createElement('div');
  menuEl.className = 'grid-menu';
  items.forEach(item => {
    if (item === '-') { const d = document.createElement('div'); d.className = 'menu-sep'; menuEl.appendChild(d); return; }
    const [label, fn, disabled] = item;
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.disabled = !!disabled;
    b.onclick = () => { hideTrackMenu(); if (fn) fn(); };
    menuEl.appendChild(b);
  });
  document.body.appendChild(menuEl);
  // 누른 자리 바로 옆에, 화면 밖으로 나가면 반대쪽으로 뒤집어 즉시 보인다 (애니메이션 없음)
  const x = ev ? ev.clientX : 100, y = ev ? ev.clientY : 100;
  const mw = menuEl.offsetWidth || 272, mh = menuEl.offsetHeight || 0;
  menuEl.style.left = Math.max(4, Math.min(x + 2, innerWidth - mw - 6)) + 'px';
  menuEl.style.top = (y + mh + 6 > innerHeight
    ? Math.max(4, y - mh - 2) : y + 2) + 'px';
  menuEl.addEventListener('contextmenu', e => e.preventDefault());
  menuEl.addEventListener('mousedown', e => e.stopPropagation());
  setTimeout(() => {
    document.addEventListener('mousedown', function outside(e) {
      if (menuEl && !menuEl.contains(e.target)) {
        hideTrackMenu(); document.removeEventListener('mousedown', outside);
      }
    });
  }, 0);
  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { hideTrackMenu(); document.removeEventListener('keydown', esc); }
  });
}
window.__bpShowMenu = showMenuItems;
// v0.11.0 우클릭 메뉴 (오른쪽 버튼 누르는 순간 즉시): 지금재생 / 랜덤재생 / 다음재생 / 큐에추가 / 앨범보기 / 아티스트보기 / 유사노래듣기
function showFilteredList(kind, t) {
  // 앨범보기/아티스트보기: 가운데 작은 리스트로 그 앨범/아티스트 곡만 보여준다.
  clearAllFilters();
  if (kind === 'album') { albumKey = (t.album || '') + '\0' + (t.artist || ''); viewName = t.album || '앨범'; }
  else { artistKey = t.artist || ''; viewName = t.artist || '아티스트'; }
  if (window.showBuffloTab) showBuffloTab('player');
  const now = el('view-now'), lib = el('view-lib');
  if (now) now.hidden = true;
  if (lib) lib.hidden = false;
  document.querySelectorAll('#center-tabs [data-center-tab]').forEach(b =>
    b.classList.toggle('on', b.dataset.centerTab === 'library'));
  if (window.__playerSetCenter) window.__playerSetCenter('list', 'all');
  render();
  if (window.refreshGridSizes) setTimeout(window.refreshGridSizes, 60);
}
function similarTracks(base, limit) {
  const score = x => (x.artist && x.artist === base.artist ? 3 : 0)
    + (x.genre && x.genre === base.genre ? 2 : 0)
    + (x.album && x.album === base.album ? 2 : 0)
    + (x.year && base.year && Math.abs((+x.year || 0) - (+base.year || 0)) <= 3 ? 1 : 0);
  return tracks.filter(x => x.path !== base.path)
    .map(x => [score(x), x]).filter(x => x[0] > 0)
    .sort((a, b) => b[0] - a[0]).slice(0, limit || 20).map(x => x[1]);
}
function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function playRandomFrom(t) {
  // v0.11.0 랜덤재생: 우클릭한 곡부터 재생하고, 지금 보이는 목록의 나머지 곡을
  // 무작위 순서로 Queue에 줄 세운다. 목록에 없는 곡(Queue 등)이면 전체 곡 기준.
  const pool = (view && view.length && view.some(x => x.path === t.path)) ? view : tracks;
  const rest = shuffled(pool.filter(x => x.path !== t.path));
  state.queue = [t.path, ...rest.map(x => x.path)]; state.queueSource = null;
  state.queuePos = state.queuePos || {};
  state.queuePos[window.__bpServer || 'local'] = 0;
  save();
  if (window.renderQueue) renderQueue();
  if (window.__bpLog) window.__bpLog('정보', '랜덤재생: ' + (t.title || '') + '부터 ' + state.queue.length + '곡 무작위 순서');
  playTrack(t);
}
window.__bpPlayRandomFrom = playRandomFrom;
function playSimilar(t) {
  // 유사노래듣기: 비슷한 곡을 재생중인 곡 다음에 줄 세우고 첫 곡부터 바로 재생한다.
  const sim = similarTracks(t, 20);
  if (!sim.length) { alert('비슷한 곡이 없어요. 같은 가수·장르·앨범 곡이 목록에 있어야 해요.'); return; }
  state.queue = state.queue || [];
  const curPath = (typeof tracks !== 'undefined' && tracks[cur]) ? tracks[cur].path : '';
  let i = curPath ? state.queue.indexOf(curPath) : -1;
  if (i < 0) i = window.__bpQueuePos ? window.__bpQueuePos() : -1;
  state.queue.splice(i + 1, 0, ...sim.map(x => x.path));
  save();
  if (window.renderQueue) renderQueue();
  playTrack(sim[0]);
}
window.__bpSimilarTracks = similarTracks;
window.__bpShowFilteredList = showFilteredList;
function showTrackMenu(t, ev, fromList) {
  if (!t || !t.path) return;
  const qi = (state.queue || []).indexOf(t.path);
  const moveQueue = d => {
    const q = state.queue || []; const i = q.indexOf(t.path); const j = i + d;
    if (i < 0 || j < 0 || j >= q.length) return;
    [q[i], q[j]] = [q[j], q[i]]; save();
    if (window.__bpQueueChanged) window.__bpQueueChanged();
    if (window.renderQueue) renderQueue();
  };
  const items = [
    ['▶ 지금재생', () => (fromList ? playFromList(t) : playTrack(t))],
    ['🔀 랜덤재생', () => playRandomFrom(t)],
    ['⏭ 다음재생', () => queueAddNextPath(t.path)],
    ['≣ 큐에추가', () => queueAddPath(t.path)],
    ['💿 앨범보기', () => showFilteredList('album', t), !t.album],
    ['🎤 아티스트보기', () => showFilteredList('artist', t), !t.artist],
    ['◎ 유사노래듣기', () => playSimilar(t)],
    '-',
    ['⏹ 정지', () => stopPlayback()],
    ['⬆ Queue에서 위로', () => moveQueue(-1), qi <= 0],
    ['⬇ Queue에서 아래로', () => moveQueue(1), qi < 0 || qi >= (state.queue || []).length - 1],
    ['＋ 플레이리스트에 추가', () => addPathsToPlaylist([t.path])],
    [(isFav(t.path) ? '★ 즐겨찾기 해제' : '☆ 즐겨찾기'), () => toggleFav(t.path)]
  ];
  showMenuItems(items, ev);
}
window.__bpTrackMenu = showTrackMenu;
function hideTrackMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }

let lastSelSig = '';
window.renderTrackGrid = function () {
  const host = el('track-grid');
  if (!host || host.hidden) return false;   // 숨은 그리드는 만들지도, 행을 넣지도 않는다
  const api = ensureTrackGrid();
  if (!api) return false;
  const sig = (window.__viewSig || '') + '|' + view.length + '|' +
    (view[0] ? view[0].path : '') + '|' + (view.length ? view[view.length - 1].path : '');
  setRows('track', api, view, sig);
  const selSig = selected.size + ':' + [...selected].slice(0, 8).join(',');
  if (selSig !== lastSelSig) {
    lastSelSig = selSig;
    trackSyncing = true;
    try {
      api.forEachNode(n => { if (n.data) n.setSelected(selected.has(n.data.path), false, 'api'); });
    } finally { trackSyncing = false; }
  }
  return true;
};

// ---------- 가운데 탐색 그리드 (앨범/아티스트/장르/플레이리스트 목록) ----------
function browseRows(kind) {
  const map = new Map();
  const add = (key, t) => { if (!map.has(key)) map.set(key, []); map.get(key).push(t); };
  if (kind === 'playlists') {
    return Object.keys(state.playlists || {}).sort().map(name => ({
      kind, key: name, name, count: (state.playlists[name] || []).length,
      sub: '', year: '', plays: 0, list: [] }));
  }
  for (const t of (view.length ? view : tracks)) {
    if (kind === 'artists') add(t.artist || '아티스트 없음', t);
    else if (kind === 'genres') add(t.genre || '장르 없음', t);
    else add((t.album || '앨범 없음') + '\0' + (t.artist || ''), t);
  }
  return [...map.entries()].map(([key, list]) => {
    const first = list[0];
    return { kind, key, list,
      name: kind === 'albums' ? (first.album || '앨범 없음') : key,
      sub: kind === 'albums' ? (first.artist || '')
        : kind === 'artists' ? [...new Set(list.map(t => t.album).filter(Boolean))].length + '개 앨범'
        : [...new Set(list.map(t => t.artist).filter(Boolean))].length + '명 아티스트',
      genre: [...new Set(list.flatMap(t => String(t.genre || '').split(/[;,]/).map(g => g.trim()).filter(Boolean)))].slice(0, 2).join(', '),
      year: first.year || '', count: list.length, path: first.path,
      plays: list.reduce((n, t) => n + ((state.playCounts || {})[t.path] || 0), 0) };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
}
function ensureBrowseGrid() {
  return makeGrid('browse', 'browse-grid', {
    rowHeight: 56, headerHeight: 42, getRowId: p => p.data.kind + '\0' + p.data.key,
    columnDefs: [
      { headerName: '', width: 62, pinned: 'left', sortable: false, filter: false,
        cellRenderer: p => p.data.path ? coverCell(42)(p) : '' },
      { field: 'sub', headerName: '가수', minWidth: 140, flex: 1 },
      { field: 'name', headerName: '곡', minWidth: 200, flex: 2 },
      { field: 'year', headerName: '연도', width: 76, minWidth: 70, maxWidth: 88,
        comparator: yearComparator, valueFormatter: p => p.value || '' },
      { field: 'genre', headerName: '장르', width: 170 }
    ],
    onRowClicked: e => { if (e.data) openBrowse(e.data); },
    onRowDoubleClicked: e => { if (e.data) openBrowse(e.data); }
  });
}
function openBrowse(row) {
  clearAllFilters();
  if (row.kind === 'albums') { albumKey = row.key; viewName = row.name; }
  else if (row.kind === 'artists') { artistKey = row.key; viewName = row.name; }
  else if (row.kind === 'genres') { genre = row.key === '장르 없음' ? '' : row.key; viewName = '장르: ' + row.name; }
  else if (row.kind === 'playlists') { pl = row.key; viewName = row.name; }
  if (window.__playerSetCenter) window.__playerSetCenter('list', 'all');
  render();
}
window.renderBrowseGrid = function (kind) {
  // v0.8.0 가운데는 작은 리스트/큰 앨범이미지 2가지뿐이라 탐색 그리드는 그리지 않는다.
  const bh = el('browse-grid'); if (bh) bh.hidden = true;
  return false;
  if (kind) browseKind = kind;
  const host = el('browse-grid');
  if (!host || host.hidden) return false;
  const api = ensureBrowseGrid();
  if (!api) return false;
  const rows = browseRows(browseKind);
  const label = { albums: '앨범', artists: '아티스트', genres: '장르', playlists: '플레이리스트' }[browseKind];
  const c = el('count');
  if (c) c.textContent = rows.length + '개 ' + label + ' · ' + (view.length || tracks.length) + '곡 (행 클릭=곡 리스트)';
  setRows('browse', api, rows,
    browseKind + '|' + (window.__tracksVer||0) + '|' + rows.map(r => r.key + ':' + r.count).join('\n'));
  // 숨겨져 있던 그리드는 다시 보일 때 크기를 잡고 다시 그려야 행이 보인다
  requestAnimationFrame(() => { try { api.sizeColumnsToFit(); api.redrawRows(); api.refreshCells({ force: true }); } catch (e) {} });
  return true;
};
window.setBrowseKind = k => { browseKind = k; };

// ---------- 왼쪽 플레이리스트/장르 목록 ----------
// v0.11.0: 플레이리스트는 1개에 1줄, 앞에 대표곡 표지 아이콘을 둔다.
// 대표곡은 그 플레이리스트 곡 중 무작위로 한 곡을 골라 고정한다(다시 그릴 때마다 바뀌지 않게 캐시).
const plCoverCache = new Map();
function playlistCoverPath(key, paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return '';
  const sig = list.length + '|' + list[0] + '|' + list[list.length - 1];
  const hit = plCoverCache.get(key);
  if (hit && hit.sig === sig && list.includes(hit.path)) return hit.path;
  const path = list[Math.floor(Math.random() * list.length)];
  plCoverCache.set(key, { sig, path });
  return path;
}
window.__bpPlaylistCoverPath = playlistCoverPath;
function sideColumns(withDelete) {
  const cols = [
    { headerName: '', width: 46, minWidth: 46, maxWidth: 50, sortable: false, filter: false,
      cellClass: 'grid-cover-cell pl-cover-cell',
      cellRenderer: p => {
        const w = document.createElement('span');
        w.className = 'grid-cover-wrap pl-cover'; w.textContent = p.data.coverIcon || '♫';
        if (p.data.coverPath) {
          const img = document.createElement('img');
          img.className = 'grid-cover'; img.alt = '';
          loadCover(p.data.coverPath, img);
          w.appendChild(img);
        }
        return w;
      } },
    { field: 'name', headerName: '이름', flex: 1, minWidth: 80, tooltipField: 'name', cellClass: 'pl-name-cell' },
    { field: 'count', headerName: '곡수', width: 48, valueFormatter: p => p.value == null ? '' : p.value }
  ];
  if (withDelete) cols.push({ headerName: '', width: 38, sortable: false, filter: false,
    cellRenderer: p => p.data.deletable
      ? btn('✕', '플레이리스트 삭제', () => {
          if (!confirm('플레이리스트 "' + p.data.key + '"를 삭제할까요? (곡 파일은 지워지지 않아요)')) return;
          delete state.playlists[p.data.key];
          if (state.smart) delete state.smart[p.data.key];
          if (state.dynamicLists) delete state.dynamicLists[p.data.key];
          if (state.dynamic && state.dynamic.name === p.data.key) state.dynamic = {};
          if (pl === p.data.key) pl = null;
          save(); render();
          if (window.__bpRefreshLeftPlaylists) window.__bpRefreshLeftPlaylists();
        }) : '' });
  return cols;
}
function ensureSideGrid(name, hostId, withDelete, onPick) {
  return makeGrid(name, hostId, {
    columnDefs: sideColumns(withDelete), rowHeight: 46, headerHeight: 0,
    suppressCellFocus: true, getRowId: p => p.data.key,
    getRowClass: p => p.data.on ? 'grid-side-on' : '',
    defaultColDef: { sortable: false, filter: false, resizable: false, cellDataType: false },
    onRowClicked: e => { if (e.data) onPick(e.data); },
    // v0.18.0: 플레이리스트 위 우클릭 메뉴
    onCellContextMenu: e => { if (e.data && name === 'side-pls' && window.__bpPlaylistMenu)
      window.__bpPlaylistMenu(e.data, e.event, onPick); }
  });
}
window.renderSideGrids = function (gcount, gs, force) {
  const plRows = [
    { key: '', name: '전체 곡', count: tracks.length, on: !pl, deletable: false,
      coverPath: playlistCoverPath('__all__', tracks.map(t => t.path)), coverIcon: '♫' },
    { key: '★ 즐겨찾기', name: '즐겨찾기', count: state.favorites.length,
      on: pl === '★ 즐겨찾기', deletable: false,
      coverPath: playlistCoverPath('__fav__', state.favorites), coverIcon: '★' },
    ...Object.keys(state.playlists || {}).map(name => ({
      key: name, name, count: state.playlists[name].length, on: pl === name, deletable: true,
      coverPath: playlistCoverPath(name, state.playlists[name]),
      coverIcon: (state.smart && state.smart[name]) ? '✦'
        : (state.dynamicLists && state.dynamicLists[name]) ? '⚡' : '📃' }))
  ];
  const plApi = ensureSideGrid('side-pls', 'pls', true, row => {
    if (!row.key) { clearAllFilters(); viewName = 'Tracks'; if (window.__playerShowLibKeep) window.__playerShowLibKeep(); else render(); return; }
    if (state.smart && state.smart[row.key] && window.__bpOpenSmart) { window.__bpOpenSmart(row.key); return; }
    if (state.dynamicLists && state.dynamicLists[row.key] && window.__bpOpenDynamic) { window.__bpOpenDynamic(row.key); return; }
    clearAllFilters(); pl = row.key;
    viewName = pl || 'All Albums';
    const so = el('sort'); if (so) so.value = 'order';
    if (window.__playerShowLibKeep) window.__playerShowLibKeep(); else render();
    if (window.__bpSyncQueueToPlaylist) window.__bpSyncQueueToPlaylist();
  });
  if (plApi) setRows('side-pls', plApi, plRows,
    plRows.map(r => r.key + ':' + r.count + ':' + (r.on ? 1 : 0) + ':' + (r.coverPath || '')).join('\n'));

  // 장르는 ag-grid를 쓰지 않는다. 숨은 상태에서 만들어지면 0 크기로 굳어
  // 다시 보여도 행이 1개도 안 나왔다. 평범한 버튼 목록이면 항상 보인다.
  const host = el('genres');
  if (host) {
    host.hidden = false;
    const rows = [
      { key: '', name: '전체', count: tracks.length, on: !genre },
      ...(gs || []).map(g => ({ key: g, name: g, count: gcount[g], on: genre === g }))
    ];
    if (!(gs || []).length)
      rows.push({ key: '__none__', name: '장르 없음', count: 0, on: false });
    host.innerHTML = rows.map(r =>
      '<button type="button" class="side-genre-item' + (r.on ? ' on' : '') +
      '" data-genre="' + gesc(r.key) + '" title="' + gesc(r.name) + '">' +
      '<span>' + gesc(r.name) + '</span><em>' + (r.count == null ? '' : r.count) + '</em></button>'
    ).join('');
    if (!host.dataset.bpGenreBound) {
      host.dataset.bpGenreBound = '1';
      host.addEventListener('click', e => {
        const b = e.target.closest('[data-genre]'); if (!b) return;
        if (b.dataset.genre === '__none__') {
          if (window.__bpLoadGenres) window.__bpLoadGenres().catch(() => {});
          return;
        }
        clearAllFilters(); genre = b.dataset.genre;
        viewName = genre ? '장르: ' + genre : 'Tracks';
        const pill = el('pill-genre'); if (pill) pill.classList.toggle('on', !!genre);
        if (window.__playerShowLibKeep) window.__playerShowLibKeep(); else render();
        if (window.__bpRefreshGenres) window.__bpRefreshGenres(true);
      });
    }
  }
  return !!plApi;
};

// ---------- 오른쪽 Queue / Next Tracks ----------
let trackMap = null, trackMapVer = -1;
function findTrack(path) {
  const ver = window.__tracksVer || 0;
  if (!trackMap || trackMapVer !== ver) {
    trackMap = new Map(tracks.map(t => [t.path, t])); trackMapVer = ver;
  }
  return trackMap.get(path);
}
window.findTrackByPath = findTrack;
function queuePos() {
  const q = (typeof state !== 'undefined' && state.queue) || [];
  if (!q.length) return -1;
  const i = tracks[cur] ? q.indexOf(tracks[cur].path) : -1;
  if (i >= 0) return i;
  const saved = (state.queuePos || {})[window.__bpServer || 'local'] || 0;
  return Math.min(Math.max(saved, 0), q.length - 1);
}
window.__bpQueuePos = queuePos;
function queueTrack(path) {
  const m = (state.serverTrackMeta && state.serverTrackMeta[path]) || {};
  const found = findTrack(path);
  // v0.21.0: 찾은 곡에 길이가 없으면 저장 메타·서버 행 캐시에서 채운다
  // (다음곡 재생시간이 비어 보이던 문제).
  let dur = +(found && found.duration) || +m.duration || 0;
  if (!dur && window.__bpServerRowsCache) {
    const ref = window.parseServerRef ? window.parseServerRef(path) : null;
    if (ref) for (const list of Object.values(window.__bpServerRowsCache))
      for (const r of list || [])
        if (String(r.id || r.trackId || '') === String(ref.trackId) && +r.duration) { dur = +r.duration; break; }
  }
  if (found) return dur && !found.duration ? { ...found, duration: dur } : found;
  return { path, title: m.title || decodeURIComponent(String(path).split('/').pop() || path),
    artist: m.artist || '', album: m.album || '', genre: m.genre || '', year: m.year || 0,
    duration: dur, coverArt: m.coverArt || '', albumId: m.albumId || '' };
}
window.__bpQueueTrack = queueTrack;
function queueRows() {
  // v0.6.0: 상단 큰 사진이 현재/복원된 Queue 곡, 아래에는 다음 곡 10곡만 간결하게
  const q = (typeof state !== 'undefined' && state.queue) || [];
  if (q.length) {
    const pos = queuePos();
    return q.slice(pos + 1, pos + 11).map((path, j) => ({ path, qIndex: pos + 1 + j,
      source: 'queue', track: queueTrack(path) }));
  }
  const t = tracks[cur];
  if (!t || !view.length) return [];
  const i = view.indexOf(t);
  return i < 0 ? [] : view.slice(i + 1, i + 11).map((track, j) =>
    ({ path: track.path, qIndex: i + 1 + j, source: 'view', track }));
}
function ensureQueueGrid() {
  // v0.6.0: 다음 곡 10곡 — 아이콘(표지) · 제목/가수 · 시간만. 번호·즐겨찾기·작업 버튼 없음.
  // 순서 변경·삭제는 행 우클릭 메뉴에서 한다.
  return makeGrid('queue', 'upcoming', {
    rowHeight: 50, headerHeight: 0, suppressCellFocus: true,
    getRowId: p => p.data.source + ':' + p.data.qIndex + ':' + p.data.path,
    getRowClass: p => (tracks[cur] && tracks[cur].path === p.data.path) ? 'grid-now' : '',
    defaultColDef: { sortable: false, filter: false, resizable: false, cellDataType: false },
    columnDefs: [
      { headerName: '앨범사진', width: 52, minWidth: 52, maxWidth: 56, cellClass: 'grid-cover-cell',
        cellRenderer: p => { const w = document.createElement('span');
          w.className = 'grid-cover-wrap next-cover cover-play'; w.textContent = '♫';
          w.title = '클릭하면 재생';
          const img = document.createElement('img'); img.className = 'grid-cover'; img.alt = '';
          if (p.data.path) loadCover(p.data.path, img);
          w.appendChild(img);
          w.onclick = e => { e.stopPropagation(); e.preventDefault();
            playTrack(findTrack(p.data.path) || p.data.track || queueTrack(p.data.path)); };
          return w; } },
      // v0.18.0: 다음곡은 원래대로 2줄(곡 제목 / 가수)만. 가운데 리스트 열(연도·장르)을
      // 여기까지 가져오면 좁은 Queue에서 전부 잘려 개판이 된다.
      { headerName: '곡', flex: 1, minWidth: 90, cellClass: 'next-two-line-cell',
        cellRenderer: p => { const w = document.createElement('div');
          w.className = 'next-two-line';
          const b = document.createElement('b'); b.textContent = p.data.track.title || '';
          const s = document.createElement('small'); s.textContent = p.data.track.artist || '';
          w.append(b, s); return w; } },
      { headerName: '시간', width: 52, minWidth: 48, maxWidth: 56, cellClass: 'next-time',
        valueGetter: p => p.data.track.duration || 0,
        valueFormatter: p => p.value ? fmt(p.value) : '' }
    ],
    onRowClicked: e => {
      if (!e.data) return;
      playTrack(findTrack(e.data.path) || e.data.track || queueTrack(e.data.path));
    },
    onCellContextMenu: e => {
      if (e.data) showTrackMenu(findTrack(e.data.path) || e.data.track || queueTrack(e.data.path), e.event);
    },
    overlayNoRowsTemplate: '<span class="ag-overlay-no-rows-center">다음 곡 없음</span>'
  });
}
window.renderQueueGrid = function () {
  const api = ensureQueueGrid();
  if (!api) return false;
  const rows = queueRows();
  const sig = rows.map(r => r.source + ':' + r.qIndex + ':' + r.path + ':' + ((r.track&&r.track.coverArt)||'') + ':' + ((r.track&&r.track.duration)||0) + ':' + ((r.track&&r.track.title)||'')).join('\n') + '|tv:' + (window.__tracksVer||0) +
    '|cur:' + (tracks[cur] ? tracks[cur].path : '') + '|pos:' + queuePos() + '|srv:' + (window.__bpServer||'local') + '|fav:' + state.favorites.join(',');
  if (sigs.queue === sig) return true;
  setRows('queue', api, rows, sig);
  return true;
};

// ---------- 뮤직서버 리스트 (extra.js가 사용) ----------
const svHandlers = {};
const svIdSafe = r => String((r&&(r.id||r.trackId||r.path||r.file))||'');
window.renderServerTrackGrid = function (hostId, rows, kind, handlers) {
  const name = 'sv-' + hostId;
  svHandlers[hostId] = handlers;
  const host = el(hostId);
  if (grids[name] && host && !host.firstChild) { delete grids[name]; delete sigs[name]; }
  const api = makeGrid(name, hostId, {
    rowHeight: 56, headerHeight: 42, // 서버 목록도 여백 있게 행 높이·여백 확보
    // v0.20.0: 내부/외부 공통 리스트 — 앨범사진 앞 체크박스 복원.
    // 행 클릭(Ctrl/Shift) 다중선택도 유지하고, 우클릭 메뉴가 선택곡 전체를 저장/큐추가한다.
    rowSelection: { mode: 'multiRow', checkboxes: true, headerCheckbox: true,
      enableClickSelection: true, selectAll: 'filtered' },
    // v0.20.0: 체크박스는 앨범사진 앞 별도 열 (v0.15.0 방식 그대로 복원)
    selectionColumnDef: { width: 38, minWidth: 38, maxWidth: 42, pinned: 'left', resizable: false, sortable: false },
    onSelectionChanged: () => {
      const h = svHandlers[hostId];
      if (h && h.onSelection) h.onSelection(api.getSelectedRows());
    },
    columnDefs: [
      // v0.15.0 서버 리스트도 앨범사진·가수·곡·연도·장르만. 앨범명·길이는 호버 팝업으로,
      // 재생은 앨범사진 클릭, 선택은 앞 체크박스 또는 행 클릭(Ctrl/Shift 다중선택).
      { headerName: '앨범사진', width: 62, minWidth: 58, maxWidth: 66, pinned: 'left',
        sortable: false, filter: false, cellClass: 'grid-cover-cell',
        cellRenderer: p => { const w=document.createElement('span');
          w.className='grid-cover-wrap cover-play'; w.textContent='♫';
          w.title='클릭하면 재생';
          const img=document.createElement('img'); img.className='grid-cover'; img.alt='';
          const r=p.data._orig||{};
          // 표지도 지금 서버 것으로. DLNA 곡은 슬롯 3/dlna ref로 찾아야
          // 메타의 coverUrl이 나온다 (내부서버로 고정하면 안 나옴).
          const srv = window.__bpServer;
          const slotKind = srv === 'vuio' ? [3, 'dlna'] : srv === 'gonic' ? [1, 'gonic']
            : srv === 'lms' ? [2, 'lms'] : [0, 'navidrome'];
          const ref='svref://'+slotKind[0]+'/'+slotKind[1]+'/'+encodeURIComponent(svIdSafe(r));
          if(window.bindCover) window.bindCover(img, ref); w.appendChild(img);
          w.onclick = e => { e.stopPropagation(); e.preventDefault();
            if (svHandlers[hostId] && svHandlers[hostId].onPlay) svHandlers[hostId].onPlay(p.data); };
          return w; } },
      { headerName: '가수', field: 'artist', minWidth: 120, flex: 1.1, cellClass: 'grid-artist-cell' },
      { headerName: '곡', field: 'title', minWidth: 180, flex: 2.4, cellClass: 'grid-title-cell' },
      { headerName: '연도', field: 'year', width: 82, minWidth: 72, maxWidth: 92,
        comparator: yearComparator, valueFormatter: p => p.value || '' },
      { headerName: '장르', field: 'genre', minWidth: 110, flex: 0.9, cellClass: 'grid-genre-cell',
        valueFormatter: p => genreShort(p.value) }
    ],
    getRowId: p => String(p.data._rowKey),
    // 행 클릭은 선택/탐색용으로 비워두고 재생은 더블클릭 (체크해서 저장하는 흐름과 충돌 방지)
    onRowClicked: e => { if (e.data && e.column && e.column.getColId() === 'title') svHandlers[hostId].onPlay(e.data); },
    onRowDoubleClicked: e => { if (e.data) svHandlers[hostId].onPlay(e.data); },
    onCellContextMenu: e => {
      if (e.data && svHandlers[hostId].onContextMenu) svHandlers[hostId].onContextMenu(e.data, e.event);
    }
  });
  if (!api) return false;
  api.setGridOption('rowData', rows);
  requestAnimationFrame(() => { try { api.sizeColumnsToFit(); } catch (e) {} });
  return api;
};
const simpleHandlers = {};
window.renderSimpleGrid = function (hostId, rows, columns, onRowClick) {
  const name = 'simple-' + hostId;
  simpleHandlers[hostId] = onRowClick;
  const host = el(hostId);
  if (grids[name] && host && !host.firstChild) { delete grids[name]; delete sigs[name]; }
  const api = makeGrid(name, hostId, {
    rowHeight: 36, headerHeight: 36, columnDefs: columns,
    getRowId: p => String(p.data._rowKey),
    onRowClicked: e => { if (e.data && simpleHandlers[hostId]) simpleHandlers[hostId](e.data, e.event); }
  });
  try { api.setGridOption('columnDefs', columns); } catch (e) {}
  if (!api) return false;
  api.setGridOption('rowData', rows);
  return true;
};
window.gridActionWrap = actionWrap;
window.gridBtn = btn;
})();
