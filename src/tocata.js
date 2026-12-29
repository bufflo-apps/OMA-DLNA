// Tocata embedded music server (GPL-3.0) — source: https://github.com/ogarcia/tocata
// v0.33.0: 앱을 켜면 저장된 음악 폴더로 내장 서버 시작 → 연결 → 라이브러리까지 자동으로 한 번에
(function () {
  const el = id => document.getElementById(id);
  const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
  if (!el('tocata-start')) return;
  if (!['tocata','gonic'].includes(document.documentElement.dataset.server)) return; // Sonic 복사본: 이 앱 접속 대상이 아니므로 내장 Tocata 자동 시작 안 함
  const isHomeRoot = p => /^(\/home\/[^/]+|\/Users\/[^/]+|\/|~)\/?$/.test((p || '').trim());
  try {
    const saved = localStorage.getItem('buffloplayer-tocata-folder') || '';
    const local = (document.getElementById('folder') || {}).value || '';
    el('tocata-folder').value = saved || (isHomeRoot(local) ? '' : local);
  } catch (e) {}
  async function status() {
    try {
      const s = JSON.parse(await inv('tocata_status'));
      const engine = s.engine === 'embedded-rust' ? '내부서버(Rust)' : s.engine === 'tocata-arm64' ? '내부서버(ARM64)' : '내부서버';
      el('tocata-status').textContent = s.running
        ? engine + ' 실행 중 · ' + s.url + ' · 관리자 admin' + (s.scanning ? ' · 음악 폴더 스캔 중' : '') + (s.passwordKnown ? ' · 비밀번호 자동 설정됨' : ' · 비밀번호를 몰라요 — [서버 시작]을 누르면 계정을 새로 만들어요')
        : '중지됨 · 음악 폴더를 고르고 [서버 시작]을 누르면 계정 설정과 연결까지 한 번에 돼요';
      return s;
    } catch (e) { el('tocata-status').textContent = '상태 확인 실패: ' + e; return null; }
  }
  function fillConnect(s) {
    if (el('sv-name')) el('sv-name').value = '내부서버';
    if (el('sv-kind')) el('sv-kind').value = 'navidrome';
    if (el('sv-url')) el('sv-url').value = 'http://127.0.0.1:4224';
    if (el('sv-user')) el('sv-user').value = 'admin';
    if (s && s.adminPassword && el('sv-pass')) el('sv-pass').value = s.adminPassword;
  }
  async function connectAndLoad(s) {
    fillConnect(s);
    if (el('sv-save')) el('sv-save').click();
    let ok = false;
    if (el('sv-test') && el('sv-test').onclick) ok = await el('sv-test').onclick();
    if (ok) {
      el('tocata-status').textContent = '내부서버 연결 완료 · 관리자 admin · 라이브러리를 불러오는 중이에요';
      if (window.__bpLog) window.__bpLog('정보', '내부서버 자동 실행·접속 완료');
      if (el('sv-library')) el('sv-library').click();
      if (window.renderQueue) setTimeout(() => window.renderQueue(), 800);
    } else {
      el('tocata-status').textContent = '연결에 실패했어요. 로그 버튼에서 마지막 줄을 확인하세요.';
    }
    return ok;
  }
  async function startAndConnect() {
    const cfgFolder = el('cfg-tocata-folder');
    if (cfgFolder && cfgFolder.value.trim()) el('tocata-folder').value = cfgFolder.value.trim();
    const folder = el('tocata-folder').value.trim();
    if (!folder) {
      el('tocata-status').textContent = '음악 폴더를 먼저 고르세요. 홈 전체(/home/사용자)가 아니라 음악이 들어 있는 폴더만 고르면 돼요.';
      if (window.openSettingsPopup) window.openSettingsPopup('tocata'); return;
    }
    if (isHomeRoot(folder) && !confirm('홈 전체(' + folder + ')는 파일이 너무 많아 스캔이 오래 걸려요.\n음악이 들어 있는 폴더만 고르는 게 좋아요.\n그래도 홈 전체로 시작할까요?')) {
      el('tocata-folder').focus(); return;
    }
    try { localStorage.setItem('buffloplayer-tocata-folder', folder); } catch (e) {}
    el('tocata-status').textContent = '내부서버 시작 중… 계정을 자동으로 설정하고 음악 폴더를 스캔하고 있어요 (곡이 많으면 좀 걸려요)';
    try {
      const s = JSON.parse(await inv('tocata_start', { musicFolder: folder }));
      if (s.dbBackup && window.__bpLog) window.__bpLog('정보', '비밀번호를 잃은 옛 내부서버 DB를 백업하고 새로 만들었어요: ' + s.dbBackup);
      if (!s.passwordKnown) throw new Error('관리자 비밀번호를 받지 못했어요');
      await connectAndLoad(s);
    } catch (e) {
      el('tocata-status').textContent = '시작 실패: ' + e;
      if (window.__bpLog) window.__bpLog('오류', '내부서버 시작 실패: ' + e);
    }
  }
  let starting = false;
  const startOnce = async () => { if (starting) return; starting = true; try { await startAndConnect(); } finally { starting = false; } };
  el('tocata-start').onclick = startOnce;
  el('tocata-stop').onclick = async () => { try { await inv('tocata_stop'); } catch (e) {} status(); };
  el('tocata-connect').onclick = async () => {
    const s = await status();
    if (!s || !s.running || !s.passwordKnown) { startOnce(); return; }
    await connectAndLoad(s);
  };
  if (el('tocata-folder-pick')) el('tocata-folder-pick').onclick = async () => {
    try {
      const picked = await inv('pick_folder');
      if (picked) {
        if (isHomeRoot(picked)) el('tocata-status').textContent = '홈 전체는 너무 커요. 음악이 들어 있는 폴더만 골라주세요.';
        el('tocata-folder').value = picked;
        try { localStorage.setItem('buffloplayer-tocata-folder', picked); } catch (e) {}
      }
    } catch (e) { el('tocata-status').textContent = e + ' 경로를 직접 적어주세요.'; }
  };
  // OMA-DLNA: 내부서버(Tocata)는 이 앱의 접속 대상이 아니다. 자동 시작과
  // 설정 팝업 열기를 막는다 (한 번에 하나만 연결 - DLNA만). 코드 자체는
  // Sonic 구조 유지 차원에서 남겨 두되, DLNA 화면에서는 돌지 않는다.
  (async () => {
    if ((window.__bpServer || 'vuio') !== 'tocata') { status(); return; }
    for (let i = 0; i < 40 && !window.__stateRestored; i++)
      await new Promise(r => setTimeout(r, 250));
    const s = await status();
    if (s) fillConnect(s);
    if (!el('tocata-folder').value.trim()) {
      let saved = '';
      try { saved = localStorage.getItem('buffloplayer-tocata-folder') || ''; } catch (e) {}
      const fromState = (typeof state !== 'undefined' && state.folder) || '';
      el('tocata-folder').value = saved || (isHomeRoot(fromState) ? '' : fromState);
    }
    const folder = el('tocata-folder').value.trim();
    if (folder && !isHomeRoot(folder)) { setTimeout(startOnce, 300); return; }
    el('tocata-status').textContent = '내부서버 음악 폴더를 먼저 고르세요. 고르고 저장하면 다음부터 켤 때 자동으로 실행·접속해요.';
    if (window.openSettingsPopup) setTimeout(() => window.openSettingsPopup('tocata'), 900);
  })();
})();
