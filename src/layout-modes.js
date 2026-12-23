// BuffloSonic v0.16.0 — 화면은 Bufflo 4단 하나만 쓴다 (레이아웃 선택 없음)
// 1단 왼쪽 트리(#side) / 2단 디렉토리·장르(#pro-col) / 3단 가운데 목록(#center) / 4단 오른쪽 Queue(#queue-panel)
// v11 이하에서 저장된 옛 레이아웃 값이 있어도 읽지 않고 4단으로 강제 마이그레이션한다.
// Docker판도 같은 4단 규칙을 쓴다 (themes/bufflo-mp3-layout.css + themes/THEMES.md).
(function () {
  'use strict';
  const el = id => document.getElementById(id);
  const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
  const LAYOUT = 'bufflo';

  // 디렉토리·장르 열(#pro-col)은 #app의 직접 자식이어야 그리드 2단이 된다.
  // 왼쪽 메뉴(#side) 안에 있으면 CSS만 4단으로 바꿔도 열이 생기지 않는다.
  function placeProCol() {
    const pro = el('pro-col'), app = el('app'), center = el('center');
    if (!pro || !app) return;
    if (pro.parentElement !== app) app.insertBefore(pro, center || null);
  }

  function applyLayout() {
    document.documentElement.dataset.layout = LAYOUT;
    placeProCol();
    try { localStorage.setItem('bufflosonic-layout', LAYOUT); } catch (e) {}
    // 열 너비가 바뀌므로 ag-grid/앨범 그리드 크기를 다시 맞춘다.
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
      if (window.refreshGridSizes) window.refreshGridSizes();
      if (window.renderAlbumGrid) window.renderAlbumGrid();
      setTimeout(() => { if (window.refreshGridSizes) window.refreshGridSizes(); }, 90);
    });
    return LAYOUT;
  }
  window.__bpApplyLayout = applyLayout;
  applyLayout();

  // ---------- 내부서버(토카타) 웹 설정 화면: 설정팝업 안에 내장 ----------
  const PANEL_URL = 'http://127.0.0.1:4224/';
  const frame = el('tocata-web-frame');
  if (!frame) return;
  const statusEl = el('tocata-web-status');
  const setStatus = msg => { if (statusEl) statusEl.textContent = msg; };
  let opening = false;

  async function tocataStatus() {
    try { return JSON.parse(await inv('tocata_status')); } catch (e) { return null; }
  }
  function fillAdminPass(s) {
    // 자동 설정된 비밀번호를 위 칸에 채워 둔다(마스킹 칸이라 화면에 그대로 안 보인다).
    const pass = el('cfg-tocata-pass');
    if (pass && !pass.value && s && s.adminPassword) pass.value = s.adminPassword;
    const svPass = el('sv-pass');
    if (svPass && !svPass.value && s && s.adminPassword) svPass.value = s.adminPassword;
  }
  function showFrame(reload) {
    const modal = document.querySelector('.settings-modal');
    if (modal) modal.classList.add('web-open');
    frame.hidden = false;
    el('tocata-web-reload').hidden = false;
    el('tocata-web-close').hidden = false;
    if (reload || !frame.src) frame.src = PANEL_URL + '?t=' + Date.now();
    frame.scrollIntoView({ block: 'start' });
  }
  frame.addEventListener('load', () => {
    if (!frame.hidden) setStatus('웹 설정 화면을 불러왔어요. 아이디 admin으로 로그인하세요. 화면이 비어 보이면 [브라우저로 열기]를 누르세요.');
  });

  el('tocata-web-open').onclick = async () => {
    if (opening) return;
    opening = true;
    try {
      let s = await tocataStatus();
      fillAdminPass(s);
      if (!s || !s.running) {
        setStatus('내부서버가 꺼져 있어 먼저 시작해요… 음악 폴더가 없으면 폴더부터 고르세요.');
        const startBtn = el('tocata-start');
        if (startBtn) startBtn.click();
        // 시작·스캔이 끝날 때까지 최대 약 90초 기다린다.
        for (let i = 0; i < 90; i++) {
          await new Promise(r => setTimeout(r, 1000));
          s = await tocataStatus();
          if (s && s.running) break;
        }
        fillAdminPass(s);
        if (!s || !s.running) {
          setStatus('내부서버가 아직 안 켜졌어요. 위 [서버 시작] 상태 문구를 확인한 뒤 다시 눌러 주세요.');
          return;
        }
      }
      setStatus('웹 설정 화면을 여는 중이에요…');
      showFrame(true);
    } finally { opening = false; }
  };
  el('tocata-web-reload').onclick = () => { setStatus('웹 설정 화면을 새로고침해요…'); showFrame(true); };
  el('tocata-web-close').onclick = () => {
    frame.hidden = true;
    frame.removeAttribute('src');
    el('tocata-web-reload').hidden = true;
    el('tocata-web-close').hidden = true;
    const modal = document.querySelector('.settings-modal');
    if (modal) modal.classList.remove('web-open');
    setStatus('웹 설정 화면을 닫았어요. 컬렉션·스캔을 바꿨으면 [라이브러리 재스캔]이나 곡 목록 새로고침을 해 주세요.');
  };
  el('tocata-web-external').onclick = async () => {
    try {
      const url = await inv('tocata_open_web');
      setStatus('브라우저로 열었어요: ' + url + ' (아이디 admin)');
    } catch (e) {
      setStatus('브라우저로 못 열었어요: ' + e);
    }
  };
  el('tocata-web-copy-pass').onclick = async () => {
    const s = await tocataStatus();
    fillAdminPass(s);
    const pw = (el('cfg-tocata-pass') && el('cfg-tocata-pass').value) || (s && s.adminPassword) || '';
    if (!pw) { setStatus('비밀번호를 아직 몰라요. [서버 시작]을 한 번 누르면 자동으로 설정돼요.'); return; }
    try {
      await navigator.clipboard.writeText(pw);
      setStatus('관리자 비밀번호를 복사했어요. 웹 설정 로그인 칸에 붙여넣으세요.');
    } catch (e) {
      const pass = el('cfg-tocata-pass');
      if (pass) { pass.focus(); pass.select(); }
      setStatus('복사가 막혀서 위 비밀번호 칸을 선택해 뒀어요. Ctrl+C로 복사하세요.');
    }
  };
})();
