// BuffloPlayer v0.40.0 — 상단 탭은 스위치 이동 전용, 설정은 ⚙ 팝업에서 서버별로.
// 스위치하면 화면 전체(왼쪽 플레이리스트·가운데 노래·오른쪽 Queue)를 그 서버 것으로 새로 만든다.
(() => {
'use strict';
const el = id => document.getElementById(id);
const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
const NAMES = { local:'로컬', tocata:'내부서버', vuio:'DLNA', lms:'LMS', gonic:'외부서버' };
const ALLOWED=["vuio"]; let current = 'vuio';
document.documentElement.dataset.server = 'vuio';
window.__bpServer = 'vuio';
const lsGet = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
function cfgs() {
  state.serverCfgs = state.serverCfgs || {};
  for (const k of ['lms', 'gonic']) {
    if (!state.serverCfgs[k] || !state.serverCfgs[k].url) {
      try { const old = JSON.parse(lsGet('buffloplayer-' + k + '-cfg') || '{}');
        if (old.url) state.serverCfgs[k] = old; } catch (e) {}
    }
    state.serverCfgs[k] = state.serverCfgs[k] || { url:'', user:'', pass:'' };
  }
  return state.serverCfgs;
}
function queues() {
  state.queues = state.queues || { local: state.queue || [], tocata:[], vuio:[], lms:[], gonic:[] };
  for (const k of Object.keys(NAMES)) state.queues[k] = state.queues[k] || [];
  return state.queues;
}
function fillPopup() {
  const c = cfgs();
  // v36: 로컬 폴더 칸은 저장된 폴더를 보여준다 (빈 칸/기본값으로 덮지 않음)
  const savedLocal = (state.folder || '').trim() || lsGet('buffloplayer-local-folder');
  if (savedLocal) el('folder').value = savedLocal;
  el('cfg-tocata-folder').value = el('tocata-folder').value || lsGet('buffloplayer-tocata-folder');
  el('cfg-tocata-user').value = el('sv-user').value || 'admin';
  el('cfg-tocata-pass').value = el('sv-pass').value || '';
  if (!el('cfg-vuio-folder').value.trim())
    el('cfg-vuio-folder').value = el('vuio-folder').value || lsGet('buffloplayer-vuio-folder');
  else el('vuio-folder').value = el('cfg-vuio-folder').value.trim();
  for (const k of ['lms', 'gonic']) {
    el(k + '-url').value = c[k].url || '';
    el(k + '-user').value = c[k].user || '';
    el(k + '-pass').value = c[k].pass || '';
  }
}
// v0.15.0 외부서버 주소 정규화: Rust 쪽과 같은 규칙으로 저장 전에 정리해서
// 입력칸에도 정리된 주소를 보여준다 (http 없음/끝 슬래시//rest 중복/쿼리 제거).
function normalizeServerUrl(raw) {
  let u = String(raw || '').trim().replace(/^"|"$/g, '');
  if (!u) return '';
  u = u.split(/[?#]/)[0];
  if (u.startsWith('//')) u = 'http:' + u;
  else if (!u.includes('://')) u = 'http://' + u;
  u = u.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:/, m => m.toLowerCase());
  u = u.replace(/\/+$/, '');
  for (;;) {
    if (/\/rest$/i.test(u)) { u = u.replace(/\/rest$/i, '').replace(/\/+$/, ''); continue; }
    if (/\/rest\/[^/]+\.view$/i.test(u)) { u = u.replace(/\/rest\/[^/]+\.view$/i, ''); continue; }
    break;
  }
  return u;
}
window.__bpNormalizeServerUrl = normalizeServerUrl;
function folderLabels() {
  const t = el('tocata-folder-label'); if (t) t.textContent = el('tocata-folder').value || '(설정 안 됨)';
  const v = el('vuio-folder-label'); if (v) v.textContent = el('vuio-folder').value || '(설정 안 됨)';
}
async function savePopup() {
  const c = cfgs();
  // v36: 로컬 음악 폴더를 설정 저장과 함께 확실히 저장 (종료 후 재시작 시 이 폴더로 실행)
  const localFolder = el('folder').value.trim();
  if (localFolder) { state.folder = localFolder; window.__bpFolderChosen = true; lsSet('buffloplayer-local-folder', localFolder); }
  el('tocata-folder').value = el('cfg-tocata-folder').value.trim();
  lsSet('buffloplayer-tocata-folder', el('tocata-folder').value);
  el('sv-user').value = el('cfg-tocata-user').value.trim() || 'admin';
  if (el('cfg-tocata-pass').value) el('sv-pass').value = el('cfg-tocata-pass').value;
  el('vuio-folder').value = el('cfg-vuio-folder').value.trim();
  lsSet('buffloplayer-vuio-folder', el('vuio-folder').value);
  for (const k of ['lms', 'gonic']) {
    c[k] = { url: normalizeServerUrl(el(k + '-url').value), user: el(k + '-user').value.trim(), pass: el(k + '-pass').value };
    el(k + '-url').value = c[k].url; // 정리된 주소를 그대로 보여준다
    lsSet('buffloplayer-' + k + '-cfg', JSON.stringify(c[k]));
  }
  folderLabels();
  try { if (window.__bpSaveNow) await window.__bpSaveNow(); else if (window.save) await save(true); }
  catch (e) { el('settings-status').textContent = '저장 실패: ' + e; return; }
  el('settings-status').textContent = '저장했어요.' + (localFolder ? ' 로컬 폴더: ' + localFolder : '');
}
// v0.15.0 설정 팝업 탭: 내부서버 / 외부서버 / 일반(로컬·테마·통계·로그).
// 한 번에 한 탭만 보여준다. VuIO·LMS 섹션(data-cfg-tab=hidden)은 계속 숨김.
const SETTINGS_TABS = ['internal', 'external', 'general'];
let settingsTab = 'internal';
function showSettingsTab(tab) {
  if (!SETTINGS_TABS.includes(tab)) tab = 'internal';
  settingsTab = tab;
  document.querySelectorAll('[data-settings-tab]').forEach(b => {
    const on = b.dataset.settingsTab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.cfg-sec').forEach(s => {
    s.style.display = s.dataset.cfgTab === tab ? '' : 'none';
    s.classList.remove('on');
  });
  const modal = document.querySelector('.settings-modal');
  if (modal) modal.scrollTop = 0;
  // DLNA 설정 탭을 열면 상태만 새로 확인한다. 여기서 자동 시작/서버 찾기를
  // 하면 설정만 보는 중에도 DLNA가 연결돼 버린다(한 번에 하나만 연결).
  if (tab === 'internal' && window.__bpVuioStatus) window.__bpVuioStatus();
}
window.__bpShowSettingsTab = showSettingsTab;
document.querySelectorAll('[data-settings-tab]').forEach(b =>
  b.onclick = () => showSettingsTab(b.dataset.settingsTab));
function openPopup(focus, notice) {
  fillPopup();
  if (window.__bpFillStats) window.__bpFillStats(); // Statistics는 일반 탭에서 본다
  // focus는 서버 이름(vuio/dlna/local)이나 탭 이름 둘 다 받는다.
  const tabOf = { tocata:'internal', internal:'internal', gonic:'external', external:'external',
    vuio:'internal', dlna:'internal', lms:'external', local:'general', general:'general' };
  showSettingsTab(tabOf[focus] || tabOf[current] || 'internal');
  el('settings-box').hidden = false;
  // 연결 실패로 넘어온 경우 실패 이유를 설정창 안에 그대로 보여준다.
  // 입력한 폴더/주소는 fillPopup이 덮지 않으므로 그대로 남아 있다.
  if (notice) el('settings-status').textContent = notice;
}
window.openSettingsPopup = openPopup;
el('server-settings-btn').onclick = () => openPopup(current);
const sysBtn = el('sys-settings'); if (sysBtn) sysBtn.onclick = () => openPopup(current);
el('settings-close').onclick = async () => { await savePopup(); el('settings-box').hidden = true; };
el('settings-save').onclick = savePopup;
el('settings-box').addEventListener('click', e => {
  if (e.target === el('settings-box')) { savePopup().then(() => { el('settings-box').hidden = true; }); }
});
// DLNA 미디어 폴더 칸은 항상 직접 입력·수정할 수 있고, 입력 즉시 숨은
// 칸·라벨·localStorage에 반영한다 (설정 저장을 눌러야만 남지 않게, v40).
{
  const box = el('cfg-vuio-folder');
  if (box) {
    box.readOnly = false; box.disabled = false; box.removeAttribute('readonly');
    box.addEventListener('input', () => {
      const v = box.value.trim();
      el('vuio-folder').value = v;
      const label = el('vuio-folder-label');
      if (label) label.textContent = v || '(설정 안 됨)';
      lsSet('buffloplayer-vuio-folder', v);
    });
  }
}
for (const [btn, input] of [['cfg-tocata-pick','cfg-tocata-folder'], ['cfg-vuio-pick','cfg-vuio-folder']]) {
  el(btn).onclick = async () => {
    const box = el(input);
    box.readOnly = false; box.disabled = false;
    try {
      const picked = await inv('pick_folder');
      if (picked) {
        box.value = picked;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await savePopup();
        el('settings-status').textContent = '폴더를 골라 저장했어요: ' + picked;
      }
    } catch (e) {
      el('settings-status').textContent = e + ' 칸에 경로를 직접 적어 수정할 수 있어요.';
      box.focus(); box.select();
    }
  };
}
async function testExternal(kind) {
  await savePopup();
  const c = cfgs()[kind];
  const status = el(kind + '-status');
  if (!c.url) { status.textContent = '주소를 먼저 넣어 주세요. 예: http://192.168.0.10:4747'; return false; }
  if (!c.user) { status.textContent = '아이디를 먼저 넣어 주세요.'; return false; }
  status.textContent = '연결 테스트 중… ' + c.url;
  try {
    const r = JSON.parse(await inv('server_cmd', { reqJson: JSON.stringify({
      kind, url:c.url, user:c.user, pass:c.pass, action:'test', params:{} }) }));
    status.textContent = '✅ 연결 성공: ' + (r.message || r.name || r.version || kind) + ' · ' + c.url;
    return true;
  } catch (e) {
    status.textContent = '❌ 연결 실패: ' + e;
    return false;
  }
}
for (const kind of ['lms', 'gonic']) {
  el(kind + '-test').onclick = () => testExternal(kind);
}
const gonicConnectBtn = el('gonic-connect');
if (gonicConnectBtn) gonicConnectBtn.onclick = async () => {
  if (!(await testExternal('gonic'))) return;
  el('settings-box').hidden = true;
  showServer('gonic');
  // 이미 곡이 있어도 새 서버 곡으로 다시 불러온다
  const lib = el('sv-library'); if (lib) lib.click();
};
function leftPlaylists(html) { const p = el('pls'); if (p) p.innerHTML = html; }
// v12: 스마트/동적리스트는 서버 플레이리스트 아래에 같은 이름으로 붙는다.
// 서버 목록을 다시 불러와도(위 innerHTML 교체) 이 함수가 다시 붙여 주고,
// 이미 붙어 있는 이름은 건너뛰어 중복 줄이 생기지 않는다. 클릭하면 조건으로 다시 뽑아 연다.
function appendSmartPlaylists() {
  const host = el('pls');
  if (!host || current === 'local' || current === 'vuio') return;
  const items = window.__bpSmartPlaylistNames ? window.__bpSmartPlaylistNames() : [];
  for (const it of items) {
    let exists = null;
    host.querySelectorAll('[data-smart-pl]').forEach(b => {
      if (b.dataset.smartPl === it.name) exists = b;
    });
    if (exists) { // 다시 뽑아 곡수가 바뀌었으면 숫자만 갱신 (줄은 중복으로 안 늘림)
      const cnt = ((typeof state !== 'undefined' && state.playlists && state.playlists[it.name]) || []).length;
      const em = exists.querySelector ? exists.querySelector('.pl-count') : null;
      if (em) em.textContent = cnt || '';
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pl-row smart-pl-row';
    b.dataset.smartPl = it.name;
    b.dataset.smartKind = it.kind;
    const cnt = ((typeof state !== 'undefined' && state.playlists && state.playlists[it.name]) || []).length;
    b.title = it.name + ' · ' + (it.kind === 'dynamic' ? '동적리스트' : '스마트리스트') +
      ' (누르면 조건으로 다시 뽑아요)' + (cnt ? ' · ' + cnt + '곡' : '');
    const cover = document.createElement('span');
    cover.className = 'grid-cover-wrap pl-cover smart-pl-cover';
    cover.textContent = it.kind === 'dynamic' ? '⚡' : '✦';
    const label = document.createElement('span');
    label.className = 'pl-name';
    label.textContent = it.name;
    const em = document.createElement('em');
    em.className = 'pl-count';
    em.textContent = cnt || '';
    b.append(cover, label, em);
    b.onclick = () => {
      if (it.kind === 'dynamic') { if (window.__bpOpenDynamic) window.__bpOpenDynamic(it.name); }
      else if (window.__bpOpenSmart) window.__bpOpenSmart(it.name);
    };
    b.oncontextmenu = e => { e.preventDefault();
      if (window.__bpPlaylistMenu) window.__bpPlaylistMenu(
        { key: it.name, name: it.name, deletable: true }, e, () => b.click()); };
    host.appendChild(b);
  }
}
window.__bpAppendSmartPlaylists = appendSmartPlaylists;
async function renderLeftServerPlaylists(name) {
  if (name === 'vuio') {
    // DLNA 플레이리스트는 로컬 플레이리스트다. Sonic과 같은 왼쪽 목록
    // (전체 곡·즐겨찾기·플레이리스트·스마트/동적)을 그대로 보여준다.
    if (window.render) render();
    return;
  }
  leftPlaylists('<div class="hint">' + NAMES[name] + ' 플레이리스트 불러오는 중…</div>');
  try {
    const rows = await window.__bpLoadPlaylists();
    if (current !== name) return;
    if (!rows || !rows.length) { leftPlaylists('<div class="hint">서버 플레이리스트 없음</div>'); appendSmartPlaylists(); return; }
    leftPlaylists('');
    for (const row of rows) {
      // v0.11.0: 플레이리스트 1개에 1줄, 앞에 대표곡(무작위) 표지 아이콘.
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pl-row';
      const nm = row.name || row.title || '(이름 없음)';
      const cnt = row.songCount ?? row.count ?? row.total;
      b.title = nm + (cnt != null && cnt !== '' ? ' · ' + cnt + '곡' : '');
      const cover = document.createElement('span');
      cover.className = 'grid-cover-wrap pl-cover';
      cover.textContent = '📃';
      const img = document.createElement('img');
      img.className = 'grid-cover'; img.alt = '';
      cover.appendChild(img);
      const label = document.createElement('span');
      label.className = 'pl-name';
      label.textContent = nm;
      b.append(cover, label);
      if (cnt != null && cnt !== '') {
        const em = document.createElement('em');
        em.className = 'pl-count';
        em.textContent = cnt;
        b.appendChild(em);
      }
      if (window.__bpPlaylistRandomCover) {
        window.__bpPlaylistRandomCover(row).then(ref => {
          if (ref && window.bindCover && b.isConnected) window.bindCover(img, ref);
        }).catch(() => {});
      }
      b.oncontextmenu = e => { e.preventDefault();
        if (window.__bpShowMenu) window.__bpShowMenu([
          ['▶ 지금재생', () => b.click()],
          ['📂 열기', () => b.click()],
        ], e); };
      b.onclick = () => {
        if (window.showBuffloTab) window.showBuffloTab('server');
        document.querySelectorAll('#center-tabs [data-center-tab]').forEach(x =>
          x.classList.toggle('on', x.dataset.centerTab === 'playlist'));
        if (window.__showSvView) window.__showSvView('playlists');
        if (el('sv-pl-id')) el('sv-pl-id').value = row.id || '';
        window.__bpLoadPlaylistTracks(row.id || nm, nm);
      };
      el('pls').appendChild(b);
    }
    appendSmartPlaylists();
  } catch (e) {
    if (current === name) {
      leftPlaylists('<div class="hint">플레이리스트를 못 불러왔어요. ⚙ 설정 팝업에서 ' + NAMES[name] + ' 설정을 확인하세요.</div>');
      appendSmartPlaylists();
    }
  }
}
const TITLES = {
  tocata: ['내부서버', '앱을 켜면 내부서버를 실행해 자동으로 접속해요. 폴더·계정은 ⚙ 설정 팝업에서 바꾸세요.'],
  lms: ['LMS (외부)', '외부 LMS 라이브러리예요. 주소·계정은 ⚙ 설정 팝업에서 바꾸세요. 재생은 LMS에 연결된 플레이어로 나가요.'],
  vuio: ['DLNA', 'DLNA 서버 폴더예요. 서버·폴더는 2단 디렉토리 열에서 고르고, 곡 리스트는 Sonic과 같아요.'],
  local: ['로컬', '로컬 음악 폴더 라이브러리예요. 폴더는 ⚙ 설정 팝업에서 바꾸세요.'],
  gonic: ['외부서버', '외부 Subsonic 서버 라이브러리예요. 주소·계정은 ⚙ 설정 팝업에서 바꾸세요. 곡은 이 앱 플레이어로 재생돼요.']
};
function showServer(name) {
  if (!ALLOWED.includes(name)) name = 'vuio';
  if (!NAMES[name]) return;
  const prev = current;
  if (prev !== name) {
    queues()[prev] = state.queue || [];
    if (['tocata','gonic','lms','vuio'].includes(prev) && window.__bpSnapshotSv) window.__bpSnapshotSv();
  }
  current = name;
  window.__bpServer = name;
  document.documentElement.dataset.server = name; // v40: 서버별 배경색 (CSS data-server)
  state.lastServer = name; // v38: 재시작 시 이전 서버 Queue 상태로 복원
  document.querySelectorAll('#server-tabs [data-server-tab]').forEach(b =>
    b.classList.toggle('on', b.dataset.serverTab === name));
  state.queue = queues()[name];
  if (window.mergeServerTracks) window.mergeServerTracks();
  folderLabels();
  // v0.8.0: 장르 목록을 서버 모드에서 숨기지 않는다. 숨기면 Bufflo 4단 2단 장르 열이
  // 비어 보이고, ag-grid가 0 크기로 만들어져 다시 보여도 행이 안 나왔다.
  const gt = el('genre-toggle'), gg = el('genres');
  if (gt) gt.hidden = false;
  if (gg) gg.hidden = false;
  setTimeout(() => { if (window.__bpRefreshGenres) window.__bpRefreshGenres(true); }, 80);
  const dlnaBar = el('dlna-bar'); if (dlnaBar) dlnaBar.hidden = name !== 'vuio';
  const qh = document.querySelector('#queue-head b');
  if (qh) qh.textContent = '≣ Queue · ' + NAMES[name];
  if (name === 'local') {
    if (window.showBuffloTab) window.showBuffloTab('player');
    if (window.clearAllFilters) window.clearAllFilters();
    if (window.render) render();
  } else if (name === 'vuio') {
    // DLNA도 Sonic과 완전히 같은 가운데 화면을 쓴다. 같은 패널·같은
    // 필터 줄·같은 ag-grid 리스트(앨범사진·가수·곡·연도·장르·체크박스·
    // 우클릭·Queue). DLNA 전용 버튼 목록은 없앴다 (BuffloMusic v40).
    if (window.showBuffloTab) window.showBuffloTab('server');
    el('panel-vuio').hidden = true;
    el('panel-tocata').hidden = false;
    el('panel-tocata').classList.add('tocata-mode');
    const lt = el('sv-list-title'); if (lt) lt.textContent = 'DLNA 노래';
    el('sv-panel-title').textContent = TITLES.vuio[0];
    el('sv-panel-hint').textContent = TITLES.vuio[1];
    document.querySelectorAll('#side-menu button, #side-lib button').forEach(b => b.classList.remove('on'));
    if (window.__bpRestoreSv) window.__bpRestoreSv('vuio');
    if (window.__showSvView) window.__showSvView('library');
    renderLeftServerPlaylists('vuio');
    // 화면을 먼저 바꾼 뒤 내장 서버 시작→서버찾기→목록 한 흐름으로 연결.
    // 폴더가 없거나 실패하면 입력값·이유를 들고 설정 DLNA 탭으로 간다.
    if (window.__bpVuioEnsure) window.__bpVuioEnsure();
  } else {
    if (window.showBuffloTab) window.showBuffloTab('server');
    el('panel-vuio').hidden = true;
    el('panel-tocata').hidden = false;
    // v0.16.0: 외부서버도 내부서버와 완전히 같은 화면(tocata-mode)을 쓴다.
    // 예전에는 tocata에만 이 클래스가 붙어 외부에만 제목·설명·목록바·탭줄·선택버튼줄이 보였다.
    // 같은 패널(#panel-tocata)·같은 리스트(sv-lib-results)·같은 우클릭/스크롤 로드를 공유한다.
    el('panel-tocata').classList.toggle('tocata-mode', name === 'tocata' || name === 'gonic');
    const lt = el('sv-list-title'); if (lt) lt.textContent = NAMES[name] + ' 노래';
    el('sv-panel-title').textContent = TITLES[name][0];
    el('sv-panel-hint').textContent = TITLES[name][1];
    document.querySelectorAll('#side-menu button, #side-lib button').forEach(b => b.classList.remove('on'));
    if (window.__bpRestoreSv) window.__bpRestoreSv(name);
    if (window.__showSvView) window.__showSvView('library');
    const cfg = name === 'tocata' ? { url:'http://127.0.0.1:4224' } : cfgs()[name];
    if (!cfg.url) {
      const log = el('sv-log');
      if (log) log.textContent = NAMES[name] + ' 주소가 없어요. 오른쪽 위 ⚙ 설정 팝업에서 주소·아이디·비밀번호를 저장하세요.';
      leftPlaylists('<div class="hint">설정 먼저 하세요</div>'); appendSmartPlaylists();
    } else {
      renderLeftServerPlaylists(name);
      // v0.16.0: 장르 탭줄이 사라진 대신 2단 장르 열이 그 서버 장르로 채워지게 한다.
      if (window.__bpLoadGenres) setTimeout(() => {
        if (current === name) window.__bpLoadGenres().catch(() => {});
      }, 150);
      if (window.__bpSvRowCount && window.__bpSvRowCount() === 0) {
        const lib = el('sv-library'); if (lib) lib.click();
      }
    }
  }
  if (window.renderQueue) renderQueue();
  if (window.refreshGridSizes) setTimeout(window.refreshGridSizes, 60);
  if (window.save) save();
}
window.__bpRefreshLeftPlaylists = () => {
  if (current === 'local' || current === 'vuio') {
    if (window.__bpRefreshGenres) window.__bpRefreshGenres(true);
    else if (window.render) render();
  } else renderLeftServerPlaylists(current);
};
const newPlBtn = el('newpl');
if (newPlBtn) {
  const localNewPl = newPlBtn.onclick;
  newPlBtn.onclick = async () => {
    if (current === 'local') { if (localNewPl) localNewPl(); return; }
    if (current === 'vuio') { if (localNewPl) localNewPl(); return; }
    // v0.19.0: 서버 새 플레이리스트도 스마트리스트와 같은 디자인 팝업으로.
    const r = window.__bpListDialog ? await window.__bpListDialog({
      title: '📃 새 플레이리스트',
      hint: NAMES[current] + '에 새 플레이리스트를 만들어요.',
      okLabel: '만들기',
      fields: [{ key:'name', label:'플레이리스트 이름', placeholder:'예: 저녁 드라이브' }] }) : null;
    const n = r && r.name;
    if (!n || !n.trim()) return;
    if (el('sv-pl-name')) el('sv-pl-name').value = n.trim();
    const create = el('sv-pl-create');
    if (create) create.click();
    setTimeout(() => renderLeftServerPlaylists(current), 900);
  };
}
window.showServerTab = showServer;
document.querySelectorAll('#server-tabs [data-server-tab]').forEach(b =>
  b.onclick = () => showServer(b.dataset.serverTab));
// v2 왼쪽 메뉴 클릭: 가운데 화면이 그 메뉴로 업데이트된다 (layout.js showView가 처리).
// 예전에는 여기서 showServer('tocata')로 되돌려 가운데가 안 바뀌었다. 서버/Queue는 그대로 둔다.
document.addEventListener('click', e => {
  if (e.target.closest('#side-lib [data-view], #side-menu [data-view], #top-nav [data-topview]')) {
    document.querySelectorAll('#center-tabs [data-center-tab]').forEach(b =>
      b.classList.toggle('on', b.dataset.centerTab === 'library'));
    if (window.refreshGridSizes) setTimeout(window.refreshGridSizes, 60);
  }
});
setTimeout(() => { cfgs(); queues(); folderLabels();
  // 기본 시작: DLNA 화면으로 열고, vuio.js가 내장 서버 시작→서버찾기→
  // 곡 목록까지 한 흐름으로 한다 (폴더가 있을 때만. 없으면 설정으로).
  showServer('vuio');
}, 1200);
})();
