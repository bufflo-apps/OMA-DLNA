// VuIO embedded DLNA server (MIT OR Apache-2.0) + DLNA player — source: https://github.com/vuiodev/vuio
// v0.7.0: DLNA 곡 리스트도 Sonic 화면과 동일하다. 가운데는 Sonic 패널의
// 앨범사진·가수·곡·연도·장르 리스트(체크박스·우클릭·Queue 포함)를 그대로 쓰고,
// 서버·폴더 탐색만 2단 디렉토리 열로 옮겼다. 제목만 있던 버튼 목록은 없앴다.
// v0.6.0: 시작 실패 시 실제 이유(종료 코드·VuIO 로그)를 설정창에 그대로 보여준다.
// 연결이 안 되면 지금 입력한 미디어 폴더와 실패 이유를 그대로 들고
// ⚙ 설정창 DLNA 탭으로 이동한다. 다른 탭으로 옮기면 VuIO를 끈다(하나만 연결).
(function () {
  const el = id => document.getElementById(id);
  const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
  if (!el('vuio-start')) return;
  try { el('vuio-folder').value = localStorage.getItem('buffloplayer-vuio-folder') || localStorage.getItem('buffloplayer-tocata-folder') || ''; } catch (e) {}
  let servers = [], current = null, stack = [], folders = [], navActions = [];
  let ensuring = false, discovering = false, discoveredForEntry = false;

  function syncFolderFromSettings() {
    const cfg = el('cfg-vuio-folder');
    if (cfg && cfg.value.trim()) el('vuio-folder').value = cfg.value.trim();
    const folder = el('vuio-folder').value.trim();
    if (cfg && folder && !cfg.value.trim()) cfg.value = folder;
    try { localStorage.setItem('buffloplayer-vuio-folder', folder); } catch (e) {}
    const label = el('vuio-folder-label');
    if (label) label.textContent = folder || '(설정 안 됨)';
    return folder;
  }
  function openDlnaSettings(notice) {
    syncFolderFromSettings();
    if (window.openSettingsPopup) window.openSettingsPopup('dlna', notice || '');
  }
  async function status() {
    try {
      const s = JSON.parse(await inv('vuio_status'));
      el('vuio-status').textContent = s.running
        ? '실행 중 · 대시보드 ' + s.url + ' · 웹 UI ' + s.webUrl
        : '중지됨 · [📡 DLNA 한 번에 연결]를 누르면 DLNA 서버가 열려요';
      return s;
    } catch (e) { el('vuio-status').textContent = '상태 확인 실패: ' + e; return null; }
  }
  window.__bpVuioStatus = status;

  // 성공하면 '', 실패하면 실제 이유 문자열을 돌려준다(설정창에 그대로 표시).
  async function startEmbedded() {
    const folder = syncFolderFromSettings();
    if (!folder) {
      const msg = '미디어 폴더를 먼저 고르세요. 폴더를 고른 뒤 [📡 DLNA 한 번에 연결]를 누르면 바로 목록으로 가요.';
      el('vuio-status').textContent = msg;
      return msg;
    }
    el('vuio-status').textContent = 'VuIO 시작 중…';
    try {
      await inv('vuio_start', { mediaFolder: folder });
      const s = await status();
      if (s && s.running) return '';
      return 'VuIO 프로세스가 실행 중이 아니에요. 로그 파일: ' + ((s && s.dataDir) || '~/.local/share/omadlna/vuio') + '/vuio.log';
    } catch (e) {
      el('vuio-status').textContent = '시작 실패: ' + e;
      return String(e);
    }
  }
  // 설정·시작·서버찾기를 따로 하지 않는다. 어느 버튼을 눌러도 이 한 흐름만 돈다:
  // 폴더 저장 → DLNA 탭으로 전환(이전 소스 끊기) → 내장 서버 시작 → 서버찾기 → 목록.
  // 실패하면 입력한 폴더와 이유를 들고 설정창 DLNA 탭으로 돌아간다.
  function connectOnce() {
    syncFolderFromSettings();
    discoveredForEntry = false;
    const box = el('settings-box'); if (box) box.hidden = true;
    if ((window.__bpServer || '') !== 'vuio' && window.showServerTab) window.showServerTab('vuio');
    setTimeout(() => { if ((window.__bpServer || '') === 'vuio') window.__bpVuioEnsure(); }, 80);
  }
  window.__bpDlnaConnectOnce = connectOnce;
  el('vuio-start').onclick = connectOnce;
  el('vuio-stop').onclick = async () => { try { await inv('vuio_stop'); } catch (e) {} status(); };
  el('vuio-web').onclick = async () => {
    const s = await status();
    if (!s || !s.running) { el('vuio-start').click(); return; }
    try { el('vuio-status').textContent = '웹 UI 열기: ' + await inv('vuio_open_web'); }
    catch (e) { el('vuio-status').textContent = '웹 UI 열기 실패: ' + e; }
  };

  function serverKey(sv) {
    // v0.15.0: 곡 ref를 포트/IP가 바뀌어도 같게 유지한다. 예전에는
    // controlUrl 전체를 해시해서 VuIO 포트가 8080→8081로 바뀌면 같은
    // 곡이 새 곡으로 다시 등록되고 옛 정보가 쌓여 중복 5개가 됐다.
    const name = String((sv && sv.name) || '');
    const url = String((sv && sv.controlUrl) || '');
    if (/vuio/i.test(name) || /127\.0\.0\.1|localhost/.test(url)) return 'vuio';
    let path = '';
    try { path = new URL(url).pathname; } catch (e) {}
    let h = 0;
    const text = name.toLowerCase() + '|' + path;
    for (let i = 0; i < text.length; i++) h = ((h << 5) - h + text.charCodeAt(i)) | 0;
    return 'dlna' + (h >>> 0).toString(36);
  }
  function dedupeServers(list) {
    // 내장 VuIO가 네트워크 인터페이스마다 같은 이름으로 여러 번 잡히던 것을
    // 하나로 합친다 (같은 이름·포트·경로면 127.0.0.1 쪽을 남긴다).
    const byKey = new Map();
    for (const sv of list || []) {
      let key = sv.controlUrl || sv.name;
      try {
        const u = new URL(sv.controlUrl);
        if (/vuio/i.test(sv.name || '')) key = 'vuio|' + sv.name + '|' + u.port + u.pathname;
      } catch (e) {}
      const old = byKey.get(key);
      const local = /127\.0\.0\.1|localhost/.test(sv.controlUrl || '');
      if (!old || (local && !/127\.0\.0\.1|localhost/.test(old.controlUrl || '')))
        byKey.set(key, sv);
    }
    return [...byKey.values()];
  }
  function setNav() {
    const items = [], actions = [];
    for (const sv of servers) {
      items.push({ kind: 'server', title: sv.name, on: current === sv, count: 0 });
      actions.push(() => { current = sv; stack = []; browse('0', sv.name, true); });
    }
    for (const f of folders) {
      items.push({ kind: 'folder', title: f.title, on: false, count: f.childCount || 0 });
      actions.push(() => {
        stack.push({ id: currentOid, title: currentTitle });
        browse(f.id, f.title, true);
      });
    }
    navActions = actions;
    window.__bpDlnaNav = { items, onPick: i => { if (navActions[i]) navActions[i](); } };
    if (window.__bpRefreshProDirs) window.__bpRefreshProDirs();
    const back = el('dlna-back');
    if (back) back.hidden = !stack.length;
  }
  let currentOid = '0', currentTitle = '';
  function toRow(it, who) {
    return {
      // 서버가 달라도 곡 id가 겹치지 않게 서버 키를 붙인다 (표지·Queue 엉킴 방지).
      id: serverKey(who) + ':' + it.id,
      objectId: it.id, parentId: it.parentId || '',
      title: it.title || '(제목 없음)',
      artist: it.artist || it.albumArtist || '',
      albumArtist: it.albumArtist || '',
      album: it.album || '', genre: it.genre || '',
      year: it.year || 0, date: it.date || '',
      duration: it.duration || 0, size: it.size || 0,
      track_no: it.track_no || 0,
      url: it.url || '', coverUrl: it.coverUrl || '',
      suffix: it.suffix || '', contentType: it.contentType || '',
      controlUrl: who.controlUrl, serverName: who.name,
      class: it.class || ''
    };
  }
  async function browse(oid, title, autoMusic) {
    if (!current) return null;
    const who = current;
    currentOid = oid; currentTitle = title || who.name;
    el('dlna-status').textContent = who.name + ' · ' + currentTitle + ' 불러오는 중…';
    try {
      const r = JSON.parse(await inv('dlna_browse', { controlUrl: who.controlUrl, objectId: oid }));
      if (current !== who || (window.__bpServer || '') !== 'vuio') return null;
      const items = r.items || [];
      // v0.14.0: 같은 곡 중복 제거(2차 방어, Rust 쪽과 같은 판정).
      // 복사본마다 길이 1~3초 차이, feat. 표기, 제목 앞 가수명, 괄호
      // 표기가 있어도 같은 곡으로 보고 하나로 줄인다. 가장 좋은 복사본
      // (무손실 > 큰 파일 > 표지 있음)을 남긴다. 길이가 크게 다른
      // 라이브 버전은 남는다.
      let dupRows = 0;
      const norm = v => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const stripBrackets = v => String(v || '').replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, '');
      const stripFeat = v => String(v || '').replace(/\s+(feat\.?|featuring|ft\.?)\s+.*$/i, '');
      const keyParts = it => {
        let artist = it.artist || it.albumArtist || '';
        let title = it.title || '';
        const m = title.split(' - ');
        if (m.length > 1 && (!artist || norm(m[0]) === norm(artist))) {
          if (!artist) artist = m[0];
          title = m.slice(1).join(' - ');
        }
        return { title: norm(stripFeat(stripBrackets(title))),
                 artist: norm(stripFeat(stripBrackets(artist))),
                 dur: it.duration || 0 };
      };
      const score = it => [ ['flac','wav','ape','mka'].includes(it.suffix || '') ? 1 : 0,
                            it.size || 0, it.coverUrl ? 1 : 0 ];
      const better = (a, b) => { const x = score(a), y = score(b);
        return x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]; };
      const dedupe = list => {
        const out = [], keys = [], dirs = new Set();
        for (const it of list) {
          if (it.isContainer) {
            const k = norm(it.title);
            if (dirs.has(k)) { dupRows++; continue; }
            dirs.add(k); out.push(it); continue;
          }
          const p = keyParts(it);
          if (!p.title) { out.push(it); keys.push(p); continue; }
          const idx = keys.findIndex(k => k.title === p.title &&
            (!k.artist || !p.artist || k.artist === p.artist ||
             k.artist.includes(p.artist) || p.artist.includes(k.artist)) &&
            (!k.dur || !p.dur || Math.abs(k.dur - p.dur) <= 5));
          if (idx < 0) { keys.push(p); out.push(it); continue; }
          dupRows++;
          let songIdx = -1;
          for (let j = 0; j < out.length; j++) {
            if (out[j].isContainer) continue;
            songIdx++;
            if (songIdx === idx) {
              if (better(it, out[j])) { out[j] = it; keys[idx] = p; }
              break;
            }
          }
        }
        return out;
      };
      const clean = dedupe(items);
      folders = clean.filter(it => it.isContainer);
      const rows = clean.filter(it => !it.isContainer && it.url).map(it => toRow(it, who));
      // 루트(Video/Music/Pictures/Radio) → Music(분류 폴더들) → All Music까지
      // 자동으로 들어가 Sonic과 같은 곡 리스트가 처음부터 나오게 한다.
      // 뒤로 누르면 Music 분류(Artists/Albums/Genres/Years/Folders)로 돌아간다.
      if (autoMusic && !rows.length) {
        const music = folders.find(f => /^(all music|전체 음악|music|음악)$/i.test(f.title || ''));
        if (music) {
          stack.push({ id: oid, title: currentTitle });
          return browse(music.id, music.title, true);
        }
      }
      setNav();
      if (window.__bpSetDlnaRows) window.__bpSetDlnaRows(rows);
      const path = [...stack.map(x => x.title), currentTitle].filter(Boolean).join(' / ');
      const dupTotal = dupRows + (r.duplicates || 0);
      el('dlna-status').textContent = who.name + ' · ' + path + ' · ' + rows.length + '곡' +
        (dupTotal ? ' · 중복 ' + dupTotal + '개 제거' : '') +
        (folders.length ? ' · 폴더 ' + folders.length + '개 (2단 디렉토리에서 선택)' : '') +
        (r.truncated ? ' · 너무 많아 앞부분만 불러왔어요' : '');
      return r;
    } catch (e) {
      if (current !== who || (window.__bpServer || '') !== 'vuio') return null;
      el('dlna-status').textContent = '목록 실패: ' + e;
      openDlnaSettings('DLNA 서버 목록을 불러오지 못했어요: ' + e + ' · 미디어 폴더와 내장 서버 상태를 확인하세요.');
      return null;
    }
  }
  const backBtn = el('dlna-back');
  if (backBtn) backBtn.onclick = () => {
    const prev = stack.pop();
    if (prev) browse(prev.id, prev.title, false);
  };

  async function discover() {
    if (discovering) return servers;
    discovering = true;
    el('dlna-status').textContent = 'DLNA 서버 찾는 중…';
    try {
      const r = JSON.parse(await inv('dlna_discover'));
      if ((window.__bpServer || '') !== 'vuio') return [];
      if (r.error) throw new Error(r.error);
      servers = dedupeServers(r.servers || []);
      if (servers.length) {
        // 내장 VuIO(또는 첫 서버)를 바로 열어 곡 리스트부터 보여준다.
        current = servers.find(sv => /vuio/i.test(sv.name || '') ||
          /127\.0\.0\.1|localhost/.test(sv.controlUrl || '')) || servers[0];
        stack = []; folders = [];
        setNav();
        await browse('0', current.name, true);
      } else {
        current = null; folders = []; setNav();
        if (window.__bpSetDlnaRows) window.__bpSetDlnaRows([]);
        el('dlna-status').textContent = '서버를 찾지 못했어요.';
        const folder = syncFolderFromSettings();
        openDlnaSettings(folder
          ? 'DLNA 서버를 찾지 못했어요. 입력한 미디어 폴더(' + folder + ')와 내장 서버 상태를 확인하고 [📡 DLNA 한 번에 연결]를 눌러 주세요.'
          : 'DLNA 서버를 찾지 못했어요. 미디어 폴더를 고르고 [📡 DLNA 한 번에 연결]를 눌러 주세요. 외부 DLNA 서버만 쓸 거면 같은 네트워크인지 확인하세요.');
      }
      return servers;
    } catch (e) {
      if ((window.__bpServer || '') !== 'vuio') return [];
      servers = []; current = null; folders = []; setNav();
      if (window.__bpSetDlnaRows) window.__bpSetDlnaRows([]);
      el('dlna-status').textContent = '찾기 실패: ' + e;
      openDlnaSettings('DLNA 서버 찾기에 실패했어요: ' + e + ' · 미디어 폴더와 내장 서버 상태를 확인하세요.');
      return [];
    } finally { discovering = false; }
  }
  el('dlna-discover').onclick = connectOnce; // 찾기만 따로 하지 않고 시작까지 한 번에

  const connectBtn = el('cfg-vuio-connect');
  if (connectBtn) connectBtn.onclick = connectOnce;

  // DLNA 탭을 열면 목록부터 보여준다: 내장 서버 자동 시작(폴더가 있을 때)
  // → 서버 자동 찾기. 설정 화면을 가운데 리스트에 띄우지 않는다.
  // 찾지 못하면 그때만 설정창 DLNA 탭으로 이동한다.
  window.__bpVuioEnsure = async () => {
    if (ensuring) return;
    ensuring = true;
    try {
      if ((window.__bpServer || '') !== 'vuio') { await status(); return; }
      const s = await status();
      if ((window.__bpServer || '') !== 'vuio') return;
      const folder = syncFolderFromSettings();
      if (s && !s.running && folder) {
        const err = await startEmbedded();
        if ((window.__bpServer || '') !== 'vuio') return;
        if (err) {
          openDlnaSettings('DLNA 내장 서버를 시작하지 못했어요.\n' + err + '\n입력한 미디어 폴더: ' + folder);
          return;
        }
      }
      if (!discoveredForEntry) {
        discoveredForEntry = true;
        await discover();
      }
    } finally { ensuring = false; }
  };

  // v4에서 되살린 수동 주소 연결: 맨 호스트:포트도 받고, 실패하면 입력한
  // 주소와 시도한 주소·이유를 들고 설정 DLNA 탭으로 돌아간다.
  async function connectManual() {
    const input = el('cfg-dlna-manual');
    const address = input ? input.value.trim() : '';
    if (!address) {
      openDlnaSettings('수동 서버 주소를 먼저 적어 주세요. 예: 192.168.0.10:8200');
      return;
    }
    try { localStorage.setItem('omadlna-manual-url', address); } catch (e) {}
    el('dlna-status').textContent = '주소로 연결 중… ' + address;
    try {
      const row = JSON.parse(await inv('dlna_connect_manual', { address }));
      const box = el('settings-box'); if (box) box.hidden = true;
      servers = dedupeServers([row, ...servers]);
      current = servers.find(sv => sv.controlUrl === row.controlUrl) || row;
      stack = []; folders = [];
      discoveredForEntry = true;
      setNav();
      await browse('0', current.name, true);
      status();
    } catch (e) {
      if (input) input.value = address; // 입력값 유지
      openDlnaSettings('DLNA 서버에 연결하지 못했어요.\n입력한 주소: ' + address + '\n' + e);
    }
  }
  window.__bpDlnaConnectManual = connectManual;
  const manualBtn = el('cfg-dlna-manual-connect');
  if (manualBtn) manualBtn.onclick = connectManual;
  const manualInput = el('cfg-dlna-manual');
  if (manualInput) {
    try { manualInput.value = localStorage.getItem('omadlna-manual-url') || ''; } catch (e) {}
    manualInput.addEventListener('keydown', e => { if (e.key === 'Enter') connectManual(); });
  }

  // v4에서 되살린 서버 Search: 지원 안 하면 그렇다고 알리고, 결과는
  // Sonic 리스트에 같은 모양으로 넣는다 (중복 제거·상대 주소는 Rust 쪽).
  async function searchServer() {
    const q = (el('dlna-search-q') ? el('dlna-search-q').value : '').trim();
    if (!q) { el('dlna-status').textContent = '검색어를 입력하세요.'; return; }
    if (!current) {
      openDlnaSettings('먼저 DLNA 서버에 연결하세요. 미디어 폴더를 고르고 [📡 DLNA 한 번에 연결]를 누르거나, 수동 주소로 연결하세요.');
      return;
    }
    const who = current;
    el('dlna-status').textContent = who.name + '에서 "' + q + '" 검색 중…';
    try {
      const r = JSON.parse(await inv('dlna_search', {
        controlUrl: who.controlUrl, containerId: currentOid || '0', query: q }));
      if (current !== who || (window.__bpServer || '') !== 'vuio') return;
      const rows = (r.items || []).filter(it => !it.isContainer && it.url).map(it => toRow(it, who));
      if (window.__bpSetDlnaRows) window.__bpSetDlnaRows(rows);
      el('dlna-status').textContent = who.name + ' · 검색 "' + q + '" · ' + rows.length + '곡' +
        (r.duplicates ? ' · 중복 ' + r.duplicates + '개 제거' : '');
    } catch (e) {
      const msg = String(e);
      el('dlna-status').textContent = msg.includes('SEARCH_UNSUPPORTED')
        ? '이 서버는 검색(Search)을 지원하지 않아요. 폴더로 찾으세요.'
        : '검색 실패: ' + msg;
    }
  }
  window.__bpDlnaSearch = searchServer;
  const searchBtn = el('dlna-search-btn');
  if (searchBtn) searchBtn.onclick = searchServer;
  const searchInput = el('dlna-search-q');
  if (searchInput) searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') searchServer(); });

  window.__bpVuioDisconnect = async () => {
    servers = []; current = null; stack = []; folders = [];
    discoveredForEntry = false;
    window.__bpDlnaNav = { items: [], onPick: null };
    const st = el('dlna-status');
    if (st) st.textContent = 'DLNA 서버를 찾는 중…';
    const back = el('dlna-back'); if (back) back.hidden = true;
    try { await inv('vuio_stop'); } catch (e) {}
    status();
  };
})();
