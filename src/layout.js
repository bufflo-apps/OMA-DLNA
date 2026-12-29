// BuffloPlayer v0.5.0 layout — 사진 구성: 왼쪽 LIBRARY / 가운데 All Albums 그리드 / 오른쪽 Queue / 하단 플레이어
(() => {
'use strict';
const el = id => document.getElementById(id);
const curTrack = () => (typeof tracks !== 'undefined' && cur >= 0) ? tracks[cur] : null;
let coverCache = {}, lastPath = '__', metaCache = {};
let centerMode = 'list', currentView = 'all'; // v0.8.0 가운데는 작은 리스트(기본)/큰 앨범이미지 2가지만

window.showBuffloTab = name => showTab(name);
function showTab(name) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('on', s.id === 'tab-' + name));
}
function setCenterMode(mode) {
  // v0.8.0: 가운데 그리드는 2가지뿐이다. 'list'=작은 리스트(기본), 'album'=큰 앨범이미지.
  // 옛 'grid'는 album으로, 옛 'browse'(탐색 그리드)는 list로 접는다.
  centerMode = (mode === 'album' || mode === 'grid') ? 'album' : 'list';
  el('album-grid').hidden = centerMode !== 'album';
  const bg = el('browse-grid'); if (bg) bg.hidden = true;
  el('track-grid').hidden = centerMode !== 'list';
  el('view-grid').classList.toggle('on', centerMode === 'album');
  el('view-list').classList.toggle('on', centerMode === 'list');
  document.documentElement.dataset.centerMode = centerMode;
  if (window.refreshGridSizes) setTimeout(window.refreshGridSizes, 0);
  requestAnimationFrame(() => {
    if (centerMode === 'album' && window.renderAlbumGrid) window.renderAlbumGrid();
    if (centerMode === 'list' && window.renderTrackGrid) window.renderTrackGrid();
    if (window.refreshGridSizes) window.refreshGridSizes();
  });
}
window.__bpCenterMode = () => centerMode;
window.__playerSetCenter = (mode, view) => {
  if (view) { currentView = view; markSide(view); }
  setCenterMode(mode);
};
function markSide(v) {
  document.querySelectorAll('#side-menu button, #side-lib button')
    .forEach(b => b.classList.toggle('on', b.dataset.view === v));
  document.querySelectorAll('#top-nav [data-topview]')
    .forEach(b => b.classList.toggle('on', b.dataset.topview === v));
}
function showView(v) {
  showTab('player');
  currentView = v;
  const now = v === 'now';
  el('view-now').hidden = !now;
  el('view-lib').hidden = now;
  markSide(v);
  if (now) { renderNow(true); return; }
  clearAllFilters();
  // v0.8.0: 메뉴를 바꾸면 기본은 무조건 작은 리스트다. 큰 앨범이미지는 토글을 눌렀을 때만.
  if (v === 'all') { viewName = 'Tracks'; }
  if (v === 'albums') { viewName = 'All Albums'; el('sort').value = 'album'; }
  if (v === 'artists') { viewName = 'Artists'; el('sort').value = 'artist'; }
  if (v === 'genres') { viewName = 'Genres'; el('sort').value = 'genre';
    if (window.__bpRefreshGenres) window.__bpRefreshGenres(true);
    const gb = el('genres'); if (gb) gb.classList.remove('collapsed'); }
  if (v === 'fav') { pl = '★ 즐겨찾기'; viewName = 'Favorites'; }
  if (v === 'top') { el('sort').value = 'plays'; viewName = 'Most Played'; }
  if (v === 'recent') { el('sort').value = 'recent'; viewName = 'Recently Played'; }
  const py = el('pill-year'); if (py) py.classList.toggle('on', el('sort').value === 'year');
  setCenterMode('list');
  render();
  if (window.__bpSyncFilterPills) window.__bpSyncFilterPills();
}
// 장르 목록 접기/펼치기 (기본 펼침, 선택은 기억)
(function genreCollapse() {
  const box = el('genres'), btn = el('genre-toggle');
  if (!box || !btn) return;
  const apply = collapsed => {
    box.classList.toggle('collapsed', collapsed);
    btn.setAttribute('aria-expanded', String(!collapsed));
    el('genre-arrow').textContent = collapsed ? '▶ 펼치기' : '▼ 접기';
    try { localStorage.setItem('buffloplayer-genre-collapsed', collapsed ? '1' : '0'); } catch (e) {}
  };
  let saved = '0';
  try { saved = localStorage.getItem('buffloplayer-genre-collapsed') || '0'; } catch (e) {}
  apply(saved === '1');
  btn.onclick = () => { apply(!box.classList.contains('collapsed')); if (window.refreshGridSizes) setTimeout(window.refreshGridSizes, 0); };
})();
const sideClick = e => { const b = e.target.closest('[data-view]'); if (b) showView(b.dataset.view); };
el('side-menu').onclick = sideClick;
el('side-lib').onclick = sideClick;
document.querySelectorAll('#top-nav [data-topview]').forEach(b => b.onclick = () => showView(b.dataset.topview));
// 도구 탭을 누르면 왼쪽 라이브러리 메뉴 선택 해제 (tabs 클릭 처리는 app.js)
el('tabs').addEventListener('click', e => {
  if (e.target.dataset.tab && e.target.dataset.tab !== 'player')
    document.querySelectorAll('#side-menu button, #side-lib button').forEach(b => b.classList.remove('on'));
});
// 플레이리스트/장르 클릭 시 곡 리스트로 (고른 플레이리스트/장르 유지)
function showLibKeep() {
  showTab('player');
  el('view-now').hidden = true;
  el('view-lib').hidden = false;
  currentView = 'all'; markSide('all'); setCenterMode('list');
  viewName = pl || (genre ? '장르: ' + genre : 'Tracks');
  render();
}
window.__playerShowLibKeep = showLibKeep;
// 검색하면 목록으로 (필터 유지)
el('q').addEventListener('input', () => { if (el('q').value && el('view-lib').hidden && el('tab-player').classList.contains('on')) { el('view-now').hidden=true; el('view-lib').hidden=false; currentView='all'; markSide('all'); setCenterMode('list'); } });

function rowHtml(t, i, right) {
  const on = curTrack() === t ? ' class="on"' : '';
  const fav = state.favorites.includes(t.path);
  return `<div data-path="${esc(t.path)}"${on}><img class="row-cover" data-coverpath="${esc(t.path)}" alt="">` +
    `<span class="row-main"><span class="tt">${esc(t.title)}</span><span class="ta">${esc(right || t.artist || '')}</span></span>` +
    `<button class="row-fav" data-rowfav="${esc(t.path)}" title="즐겨찾기">${fav ? '♥' : '♡'}</button></div>`;
}
function loadRowCovers(root) { if (!root) return; root.querySelectorAll('img[data-coverpath]').forEach(img => window.bindCover(img, img.dataset.coverpath)); }
function bindRows(id) {
  el(id).onclick = e => {
    if (e.target.dataset.rowfav) {
      const p = e.target.dataset.rowfav;
      state.favorites = state.favorites.includes(p)
        ? state.favorites.filter(x => x !== p) : [...state.favorites, p];
      save(); render(); renderNow(true); return;
    }
    const d = e.target.closest('[data-path]'); if (!d) return;
    const t = tracks.find(x => x.path === d.dataset.path); if (t) playTrack(t);
  };
}
['album-tracks', 'artist-top', 'similar-list'].forEach(bindRows);

function coverFor(t, img) { if (!t) { img.removeAttribute('src'); return; } window.bindCover(img, t.path); }

function renderNow(force) {
  const t = curTrack();
  const path = t ? t.path : '';
  if (!force && path === lastPath) { renderQueueSide(); return; }
  lastPath = path;
  if (!t) {
    el('hero-title').textContent = tracks.length ? '곡을 선택하세요' : '음악 폴더를 스캔하세요';
    el('hero-sub').textContent = tracks.length ? tracks.length + '곡 준비됨 — 전체 곡 리스트에서 골라보세요' : '전체 곡 리스트에서 폴더를 스캔하세요';
    el('hero-chips').innerHTML = ''; if (el('hero-meta')) el('hero-meta').textContent = ''; el('album-tracks').innerHTML = ''; el('artist-info').innerHTML = '';
    el('artist-top').innerHTML = ''; el('discography').innerHTML = ''; el('similar-list').innerHTML = '';
    el('q-now').innerHTML = '<b>재생 중인 곡 없음</b><small>앨범을 골라 재생하세요</small>'; el('q-cover').removeAttribute('src'); el('q-format').textContent=''; el('top-now').textContent = '';
    el('now-sub').textContent = ''; renderQueueSide(); return;
  }
  const ext = (t.path.split('.').pop() || '').toUpperCase();
  el('hero-title').textContent = t.title;
  el('hero-sub').textContent = [t.artist, t.album, t.year].filter(Boolean).join(' · ');
  el('hero-chips').innerHTML = [t.genre, ext, mb(t.size), t.track_no ? 'Track ' + t.track_no : '']
    .filter(Boolean).map(c => `<span class="chip">${esc(c)}</span>`).join('');
  el('hero-fav').textContent = state.favorites.includes(t.path) ? '★ 즐겨찾기' : '☆ 즐겨찾기';
  const plays = (state.playCounts || {})[t.path] || 0;
  el('hero-playcount').textContent = plays ? '▶ ' + plays + '회 재생' : '';
  el('now-sub').textContent = [t.artist, t.album].filter(Boolean).join(' · ');
  el('top-now').textContent = '▶ ' + t.title + (t.artist ? ' — ' + t.artist : '');
  el('q-now').innerHTML = `<b>${esc(t.title)}</b><small>${esc(t.artist || '')}</small><small>${esc(t.album || '')}</small><small>${esc(t.year || '')}</small>`;
  el('q-format').textContent = [ext, mb(t.size), t.genre].filter(Boolean).join(' · ');
  coverFor(t, el('hero-cover')); coverFor(t, el('q-cover'));

  const albumTracks = tracks.filter(x => x.album && x.album === t.album && x.artist === t.artist)
    .sort((a, b) => (+a.track_no || 999) - (+b.track_no || 999) || a.title.localeCompare(b.title));
  el('album-tracks').innerHTML = albumTracks.length
    ? albumTracks.map((x, i) => rowHtml(x, i, x.genre)).join('') : '<div>앨범 정보 없음</div>';

  const mine = tracks.filter(x => x.artist && x.artist === t.artist);
  const albums = [...new Set(mine.map(x => x.album).filter(Boolean))];
  const genres = [...new Set(mine.map(x => x.genre).filter(Boolean))];
  const years = mine.map(x => +x.year).filter(Boolean);
  const totalPlays = mine.reduce((s, x) => s + ((state.playCounts || {})[x.path] || 0), 0);
  el('artist-info').innerHTML =
    `<b style="font-size:16px">${esc(t.artist || '아티스트 없음')}</b><br>` +
    `곡 ${mine.length}개 · 앨범 ${albums.length}개` +
    (years.length ? ` · ${Math.min(...years)}–${Math.max(...years)}` : '') +
    (totalPlays ? ` · 총 ${totalPlays}회 재생` : '') + '<br>' +
    genres.map(g => `<span class="chip">${esc(g)}</span>`).join('');
  const top = [...mine].sort((a, b) => ((state.playCounts || {})[b.path] || 0) - ((state.playCounts || {})[a.path] || 0)).slice(0, 5);
  el('artist-top').innerHTML = top.map((x, i) =>
    rowHtml(x, i, ((state.playCounts || {})[x.path] || 0) + '회')).join('');

  el('discography').innerHTML = albums.map(a => {
    const first = mine.find(x => x.album === a);
    const yr = first && first.year ? first.year : '';
    const n = mine.filter(x => x.album === a).length;
    return `<div class="album-card" data-album="${esc(a)}"><img data-cover="${esc(first ? first.path : '')}" alt=""><div>${esc(a)}</div><small>${esc(yr)} · ${n}곡</small></div>`;
  }).join('') || '<div>앨범 없음</div>';
  el('discography').querySelectorAll('img[data-cover]').forEach(img => window.bindCover(img, img.dataset.cover));
  el('discography').onclick = e => {
    const c = e.target.closest('[data-album]'); if (!c) return;
    const alb = c.dataset.album; clearAllFilters(); albumKey = alb + '\0' + (t.artist || ''); viewName = alb; currentView='all'; markSide('all'); el('view-now').hidden=true; el('view-lib').hidden=false; setCenterMode('list'); render();
  };

  const score = x => (x.artist === t.artist ? 3 : 0) + (x.genre && x.genre === t.genre ? 2 : 0)
    + (x.album && x.album === t.album ? 2 : 0);
  const sim = tracks.filter(x => x !== t).map(x => [score(x), x]).filter(x => x[0] > 0)
    .sort((a, b) => b[0] - a[0]).slice(0, 8).map(x => x[1]);
  el('similar-list').innerHTML = sim.map((x, i) => rowHtml(x, i)).join('') || '<div>비슷한 곡 없음</div>';
  renderQueueSide();
}
function renderQueueSide() {
  // v38: 상단 큰 사진 1개 = 지금 재생 곡, 없으면 복원된 이전 Queue 위치 곡.
  // 아래 다음 곡 5개는 queue 그리드가 그린다.
  const q = state.queue || [];
  const ct = curTrack();
  const qpos = window.__bpQueuePos ? window.__bpQueuePos() : -1;
  const total = q.length || view.length;
  const pos = q.length ? qpos + 1 : (ct ? view.indexOf(ct) + 1 : 0);
  el('queue-count').textContent = total ? '(' + Math.max(pos, 0) + '/' + total + ')' : '';
  const topPath = ct ? ct.path : (qpos >= 0 ? q[qpos] : '');
  const top = ct || (topPath
    ? (window.__bpQueueTrack ? window.__bpQueueTrack(topPath)
       : tracks.find(x => x.path === topPath)) : null);
  if (top) {
    el('q-now').innerHTML = '<b>' + esc(top.title || '') + '</b><small>' +
      esc(top.artist || '') + '</small><small>' + esc(top.album || '') + '</small>';
    const ext = String(top.path || '').startsWith('svref://') ? '서버 곡'
      : (String(top.path || '').split('.').pop() || '').toUpperCase();
    el('q-format').textContent = [ext, top.genre].filter(Boolean).join(' · ');
    coverFor(top, el('q-cover'));
  } else if (!ct) {
    el('q-now').innerHTML = '<b>Queue 비어 있음</b><small>곡 리스트에서 ≣로 추가하세요</small>';
    el('q-cover').removeAttribute('src');
  }
  const qp = el('q-play');
  if (qp) (el('q-play-ic')||qp).textContent = (typeof audio !== 'undefined' && audio.src && !audio.paused) ? '⏸' : '▶';
  if (window.renderQueueGrid) window.renderQueueGrid();
}
window.renderQueueSide = renderQueueSide;
el('hero-fav').onclick = () => {
  const t = curTrack(); if (!t) return;
  state.favorites = state.favorites.includes(t.path)
    ? state.favorites.filter(x => x !== t.path) : [...state.favorites, t.path];
  save(); render(); renderNow(true);
};
el('hero-queue').onclick = () => {
  const t = curTrack(); if (!t) return;
  state.queue = state.queue || []; state.queue.push(t.path); save();
  if (window.renderQueue) renderQueue(); renderQueueSide();
};
setInterval(() => { if (!el('view-now').hidden) renderNow(false); }, 900);
setTimeout(() => renderNow(true), 1200);


// ---------- All Albums / Artists 그리드 (사진 구성) ----------
let gridObserver = null;
function albumGroups() {
  const map = new Map();
  const src = view.length ? view : tracks;
  for (const t of src) {
    const key = currentView === 'artists' ? (t.artist || '아티스트 없음')
      : ((t.album || '앨범 없음') + '\0' + (t.artist || ''));
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  let groups = [...map.entries()].map(([key, list]) => {
    const first = list[0];
    return { key, list, title: currentView === 'artists' ? key : (first.album || '앨범 없음'),
      artist: first.artist || '', year: first.year || '',
      plays: list.reduce((n, t) => n + ((state.playCounts || {})[t.path] || 0), 0) };
  });
  const key = el('sort').value;
  groups.sort((a, b) => key === 'year' ? String(b.year).localeCompare(String(a.year)) || a.title.localeCompare(b.title)
    : key === 'plays' ? b.plays - a.plays
    : key === 'artist' ? a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title)
    : a.title.localeCompare(b.title));
  return groups;
}
window.renderAlbumGrid = function () {
  const grid = el('album-grid');
  if (!grid || centerMode !== 'album') return;
  const groups = albumGroups();
  el('count').textContent = currentView === 'artists'
    ? groups.length + ' artists · ' + view.length + '곡'
    : groups.length + ' albums · ' + (view.length || tracks.length) + '곡';
  if (!groups.length) {
    grid.innerHTML = '<div class="grid-empty">앨범이 없어요 — ⚙ 설정에서 음악 폴더를 스캔하세요.</div>';
    return;
  }
  // v24: 120개에서 끊지 않고, 스크롤하면 나머지를 이어 붙인다 (앨범 전부 표시)
  grid._groups = groups;
  grid.innerHTML = '';
  let shownCount = 0;
  const tileHtml = (g, i) => `
    <article class="album-tile" data-group="${i}" title="${esc(g.title)}">
      <div class="tile-cover">
        <img class="cover-play" data-coverpath="${esc(g.list[0].path)}" data-tileplay="${i}" title="앨범사진 클릭=재생" alt="" loading="lazy">
        <div class="tile-actions">
          <button data-tilequeue="${i}" title="대기열에 추가">≣</button>
        </div>
      </div>
      <div class="tile-meta"><b>${esc(g.title)}</b><span>${esc(currentView === 'artists' ? g.list.length + '곡' : g.artist)}</span><small>${esc(g.year)} · ${g.list.length}곡</small></div>
    </article>`;
  if (gridObserver) gridObserver.disconnect();
  gridObserver = new IntersectionObserver(entries => {
    for (const en of entries) if (en.isIntersecting) {
      if (en.target.id === 'album-more') { appendChunk(); }
      else { gridObserver.unobserve(en.target); loadRowCovers(en.target); }
    }
  }, { root: el('center'), rootMargin: '600px' });
  function appendChunk() {
    const old = el('album-more'); if (old) old.remove();
    const next = groups.slice(shownCount, shownCount + 240);
    const frag = document.createElement('div');
    frag.innerHTML = next.map((g, j) => tileHtml(g, shownCount + j)).join('');
    const tiles = [...frag.children];
    tiles.forEach(tile => { grid.appendChild(tile); gridObserver.observe(tile); });
    shownCount += next.length;
    if (shownCount < groups.length) {
      const more = document.createElement('div');
      more.id = 'album-more'; more.className = 'grid-note';
      more.textContent = shownCount + ' / ' + groups.length + '개 앨범 표시 중 — 아래로 스크롤하면 더 나와요';
      grid.appendChild(more); gridObserver.observe(more);
    }
  }
  appendChunk();
  const logSig = groups.length + '|' + tracks.length;
  if (window.BPLog && grid._logSig !== logSig) { grid._logSig = logSig; BPLog.info('앨범 목록: ' + groups.length + '개 (곡 ' + (view.length || tracks.length) + '개)'); }
};
el('album-grid').onclick = e => {
  const groups = el('album-grid')._groups || [];
  const playBtn = e.target.closest('[data-tileplay]');
  const queueBtn = e.target.closest('[data-tilequeue]');
  const tile = e.target.closest('[data-group]');
  if (!tile) return;
  const g = groups[+tile.dataset.group]; if (!g) return;
  const ordered = [...g.list].sort((a, b) =>
    (+a.track_no || 999) - (+b.track_no || 999) || a.title.localeCompare(b.title));
  if (playBtn) {
    state.queue = ordered.map(t => t.path); state.queueSource = null; save();
    if (window.renderQueue) renderQueue();
    playTrack(ordered[0]); return;
  }
  if (queueBtn) {
    state.queue = (state.queue || []).concat(ordered.map(t => t.path)); save();
    if (window.renderQueue) renderQueue(); renderQueueSide(); return;
  }
  const keepView = currentView; clearAllFilters();
  if (keepView === 'artists') { artistKey = g.key; viewName = g.key; }
  else { albumKey = g.key; viewName = g.title; }
  currentView = 'all'; markSide('all'); setCenterMode('list'); render();
};
el('view-grid').onclick = () => {
  // 큰 앨범이미지 (가운데 2가지 중 하나). 앨범/아티스트 묶음으로 보여준다.
  if (currentView !== 'albums' && currentView !== 'artists') currentView = 'albums';
  markSide(currentView); showTab('player');
  el('view-now').hidden = true; el('view-lib').hidden = false;
  setCenterMode('album'); render();
};
el('view-list').onclick = () => { showTab('player'); setCenterMode('list'); render(); };
// 연도 버튼: 켜면 연도순(최신 먼저) 작은 리스트, 다시 누르면 앨범순으로 돌아간다.
el('pill-year').onclick = () => {
  const on = el('sort').value !== 'year';
  el('sort').value = on ? 'year' : 'order';
  el('pill-year').classList.toggle('on', on);
  // 서버 화면이면 화면을 바꾸지 않고 서버 리스트에 연도순을 적용한다.
  if (el('tab-server').classList.contains('on')) {
    if (window.__bpApplySvSort) window.__bpApplySvSort(el('sort').value);
  } else {
    showTab('player'); el('view-now').hidden = true; el('view-lib').hidden = false;
    setCenterMode('list');
  }
  render();
  if (typeof pl !== 'undefined' && pl && window.__bpSyncQueueToPlaylist)
    window.__bpSyncQueueToPlaylist(tracks[cur] ? tracks[cur].path : '');
  if (window.__bpLog) window.__bpLog('정보', on ? '연도순 정렬 (최신 연도 먼저, 연도 없는 곡은 뒤로)' : '연도순 해제 · 목록순');
};
// 장르 버튼: 2단 디렉토리·장르 열의 장르 목록을 펼치고 강제로 다시 채운다.
// 예전에는 서버 모드에서 장르 목록이 숨겨져 있고 ag-grid가 0 크기로 만들어져 1개도 안 보였다.
el('pill-genre').onclick = () => {
  const box = el('genres');
  if (window.__bpRefreshGenres) window.__bpRefreshGenres(true);
  if (box) {
    box.hidden = false; box.classList.remove('collapsed');
    const gt = el('genre-toggle');
    if (gt) { gt.hidden = false; gt.setAttribute('aria-expanded', 'true'); }
    const ga = el('genre-arrow'); if (ga) ga.textContent = '▼ 접기';
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    box.classList.add('flash'); setTimeout(() => box.classList.remove('flash'), 900);
  }
  el('pill-genre').classList.toggle('on', !!genre);
  if (window.__bpLoadGenres && !(typeof tracks !== 'undefined' && tracks.some(t => t.genre)))
    window.__bpLoadGenres().catch(() => {});
};
// v0.19.0 즐겨찾기/무손실/컴필레이션: 토글 필터로 고쳤다.
// 예전 즐겨찾기는 showView('fav')로 화면을 갈아타면서 clearAllFilters가
// 버튼 활성 표시를 지워 버렸고, 무손실/컴필레이션은 서버 곡 메타를 못 봐서
// 내부/외부서버 곡이 전부 탈락했다. 이제 세 버튼 모두 같은 방식으로
// 켜고 끄며, 가운데 리스트와 서버 리스트에 같이 적용된다.
function applyFilterPills() {
  if (window.__bpSyncFilterPills) window.__bpSyncFilterPills();
  render();
  if (window.__bpRefreshSvFilters) window.__bpRefreshSvFilters();
}
window.__bpApplyFilterPills = applyFilterPills;
el('pill-fav').onclick = () => {
  if (pl === '★ 즐겨찾기') { pl = null; favOnly = false; viewName = 'Tracks'; currentView = 'all'; markSide('all'); }
  else favOnly = !favOnly;
  applyFilterPills();
};
el('pill-lossless').onclick = () => { losslessOnly = !losslessOnly; applyFilterPills(); };
el('pill-comp').onclick = () => { compilationOnly = !compilationOnly; applyFilterPills(); };
el('pill-multi').onclick = e => {
  const on = document.body.classList.toggle('multi');
  e.currentTarget.classList.toggle('on', on);
  if (on && centerMode !== 'list') { currentView = 'all'; setCenterMode('list'); render(); }
};
// Queue 상단 버튼들
el('q-shuffle').onclick = () => el('shuffle').click();
el('q-repeat').onclick = () => el('repeat').click();
el('q-loop').onclick = () => el('repeat').click();
el('q-prev').onclick = () => el('prev').click();
if (el('q-play')) el('q-play').onclick = () => { el('play').click(); setTimeout(renderQueueSide, 300); };
el('q-next').onclick = () => el('next').click();
el('q-clear2').onclick = () => { const b = el('q-clear'); if (b) b.click(); renderQueueSide(); };
el('q-save2').onclick = () => { const b = el('q-save'); if (b) b.click(); };
el('q-similar').onclick = () => { const b = el('similar-btn'); if (b) b.click(); renderQueueSide(); };
// SYSTEM / 상단 버튼
// v0.8.0: Statistics/Settings는 왼쪽 메뉴에서 빼고 ⚙ 설정팝업 안으로 옮겼다.
// 그 자리에는 스마트리스트·동적리스트·유사곡 메뉴가 들어간다 (동작은 app.js __bpSmartMenu).
window.__bpFillStats = function () {
  const body = el('settings-stats-body'); if (!body) return;
  const albums = new Set(tracks.map(t => (t.album || '') + '\0' + (t.artist || ''))).size;
  const artists = new Set(tracks.map(t => t.artist).filter(Boolean)).size;
  const genres = new Set();
  tracks.forEach(t => String(t.genre || '').split(/[;,]/).forEach(g => { g = g.trim(); if (g) genres.add(g); }));
  const plays = Object.values(state.playCounts || {}).reduce((a, b) => a + b, 0);
  body.innerHTML =
    '곡 <b>' + tracks.length + '</b> · 앨범 <b>' + albums + '</b> · 아티스트 <b>' + artists + '</b> · 장르 <b>' + genres.size + '</b><br>' +
    '즐겨찾기 ' + state.favorites.length + ' · 플레이리스트 ' + Object.keys(state.playlists || {}).length +
    ' · 스마트리스트 ' + Object.keys(state.smart || {}).length + ' · Queue ' + (state.queue || []).length + '곡<br>' +
    '총 재생 ' + plays + '회 · 지금 서버 ' + (window.__bpServer || 'local');
};
const statsRefresh = el('settings-stats-refresh');
if (statsRefresh) statsRefresh.onclick = () => window.__bpFillStats();
const smartMenu = el('side-smart-menu');
if (smartMenu) smartMenu.onclick = e => {
  const b = e.target.closest('[data-smart-menu]'); if (!b) return;
  document.querySelectorAll('#side-smart-menu button').forEach(x =>
    x.classList.toggle('on', x === b));
  if (window.__bpSmartMenu) window.__bpSmartMenu(b.dataset.smartMenu);
};
function openServer() {
  showTab('server');
  document.querySelectorAll('#side-menu button, #side-lib button').forEach(b => b.classList.remove('on'));
}
if (el('sys-server')) el('sys-server').onclick = openServer;
if (el('top-server')) el('top-server').onclick = openServer;
if (el('top-server2')) el('top-server2').onclick = openServer;
// 왼쪽 MUSIC SERVER 메뉴: 서버별 화면으로 바로 진입
const sideServers = el('side-servers');
if (sideServers) sideServers.onclick = e => {
  const b = e.target.closest('[data-svslot-side]'); if (!b) return;
  openServer();
  const slotBtn = document.querySelector('#sv-slots button[data-svslot="' + b.dataset.svslotSide + '"]');
  if (slotBtn) slotBtn.click();
};
const sideServerSettings = el('side-server-settings');
if (sideServerSettings) sideServerSettings.onclick = () => {
  openServer();
  const url = el('sv-url'); if (url) { url.scrollIntoView({ block: 'center' }); url.focus(); }
};
window.__markSideServer = slot => {
  document.querySelectorAll('#side-servers button').forEach(b =>
    b.classList.toggle('on', +b.dataset.svslotSide === slot));
};
if (el('top-orbit')) el('top-orbit').onclick = () => showView('now');
// 첫 화면 기본은 무조건 작은 리스트 (큰 앨범이미지는 토글로만)
setCenterMode('list');
setTimeout(() => { setCenterMode('list'); render(); }, 900);

// ---------- 뮤직서버 3군데 ----------
let svInit = false, svSlot = 0;
const blankSv = () => ({ name:'내부서버', kind:'navidrome', url:'http://127.0.0.1:4224', user:'admin', pass:'' });
function svFields() {
  return { name:'내부서버', kind:'navidrome', url:'http://127.0.0.1:4224', user: el('sv-user').value.trim()||'admin', pass: el('sv-pass').value };
}
function svLoad(s) {
  s = s || blankSv();
  el('sv-name').value = s.name || '';
  el('sv-kind').value='navidrome'; el('sv-url').value='http://127.0.0.1:4224';
  el('sv-user').value = s.user || ''; el('sv-pass').value = s.pass || '';
}
function svSync() {
  if (!svInit) return;
  if (!Array.isArray(state.servers) || state.servers.length !== 1)
    state.servers = [state.server && state.server.pass ? {...blankSv(),pass:state.server.pass,user:state.server.user||'admin'} : blankSv()];
  const fields = svFields();
  // 복원 전 빈 입력칸이 저장된 서버 설정을 덮지 않게 한다
  if (fields.url || !state.servers[svSlot] || !state.servers[svSlot].url)
    state.servers[svSlot] = fields;
  state.serverSlot = svSlot;
  state.server = state.servers[svSlot];
  document.querySelectorAll('#sv-slots button').forEach(b =>
    b.classList.toggle('on', +b.dataset.svslot === svSlot));
  const filled = state.servers.map((s, i) => s && s.url ? (i + 1) + '번 ' + (s.name || s.kind) : null).filter(Boolean);
  el('sv-slot-info').textContent = '저장됨: ' + (filled.length ? filled.join(' · ') : '없음');
  state.servers.forEach((s, i) => {
    const lab = document.querySelector('[data-svlabel="' + i + '"]');
    if (lab) lab.textContent = '서버 ' + (i + 1) + (s && s.url ? ' · ' + (s.name || s.kind) : ' (비어 있음)');
    const btn = document.querySelector('#sv-slots button[data-svslot="' + i + '"]');
    if (btn) btn.textContent = '서버 ' + (i + 1) + (s && s.name ? ' ' + s.name : '');
  });
  if (window.__markSideServer) window.__markSideServer(svSlot);
}
// save()에 서버 3칸 동기화를 끼워 넣음 (extra.js의 state.server 덮어쓰기보다 먼저 실행돼도
// state.servers는 그대로 저장되고, state.server는 선택한 칸과 같은 값이라 문제 없음)
const origSave = save;
save = async function (immediate) { svSync(); return origSave(immediate); };
el('sv-slots').onclick = e => {
  const n = e.target.dataset.svslot; if (n === undefined) return;
  svSync();                       // 지금 칸 저장
  svSlot = +n;
  svLoad(state.servers[svSlot]);  // 고른 칸 불러오기
  svSync(); save();
  el('sv-log').textContent = '내부서버 선택' +
    (state.servers[svSlot].url ? ' (' + state.servers[svSlot].kind + ' ' + state.servers[svSlot].url + ')' : ' (비어 있음)');
};
['sv-name', 'sv-kind', 'sv-url', 'sv-user', 'sv-pass'].forEach(id =>
  el(id).addEventListener('change', () => { svSync(); save(); }));
// app.js 초기화(state 복원)가 끝난 뒤 3칸 복원
(function initServers(tries) {
  const ready = window.__stateRestored || tries > 40;
  if (!ready) return setTimeout(() => initServers(tries + 1), 250);
  if (!Array.isArray(state.servers) || state.servers.length !== 1) {
    state.servers = [state.server && state.server.pass ? {...blankSv(),pass:state.server.pass,user:state.server.user||'admin'} : blankSv()];
  }
  svSlot = 0;
  svInit = true;
  svLoad(state.servers[svSlot]);
  svSync();
})(0);
})();
