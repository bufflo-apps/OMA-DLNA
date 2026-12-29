// BuffloPlayer v0.33.0 — 앱 안 로그 보기
(() => {
'use strict';
const lines = [];
let errCount = 0;
const fmt = v => {
  if (v instanceof Error) return v.stack || v.message;
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch (e) { return String(v); }
};
function render() {
  const t = document.getElementById('bp-log-text');
  if (t) { t.value = lines.join('\n'); t.scrollTop = t.scrollHeight; }
  const b = document.getElementById('bp-log-btn');
  if (b) b.textContent = '📋 로그 보기' + (errCount ? ' (' + errCount + ')' : '');
}
let lastErr = '', lastErrAt = 0;
// 파일 로그: 앱이 말없이 죽어도 ~/.local/share/buffloplayer/player.log 에 남는다
let loadingPrev = false;
const persistQueue = [];
setInterval(() => {
  const core = window.__TAURI__ && window.__TAURI__.core;
  if (!core || typeof core.invoke !== 'function' || !persistQueue.length) return;
  const batch = persistQueue.splice(0, persistQueue.length).join('\n');
  try { core.invoke('append_log', { line: batch }).catch(() => {}); } catch (e) {}
}, 500);
function add(level, msg) {
  if (level === '오류') {
    const now = Date.now();
    if (msg === lastErr && now - lastErrAt < 2000) return;
    lastErr = msg; lastErrAt = now;
  }
  const time = new Date().toLocaleTimeString('ko-KR', { hour12: false });
  const line = '[' + time + '] [' + level + '] ' + msg;
  lines.push(line);
  if (!loadingPrev) persistQueue.push(line);
  if (lines.length > 1000) lines.splice(0, lines.length - 1000);
  if (level === '오류') {
    errCount++;
    showBanner(msg);
  }
  render();
}
function showBanner(msg) {
  const show = () => {
    let n = document.getElementById('bp-error-banner');
    if (!n) {
      n = document.createElement('div');
      n.id = 'bp-error-banner';
      n.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:76px;z-index:99998;max-width:90vw;background:#5b1414;color:#fff;border:1px solid #ff6b6b;border-radius:8px;padding:10px 14px;font-size:13px;box-shadow:0 4px 20px rgba(0,0,0,.5);cursor:pointer;white-space:pre-wrap;word-break:break-all';
      n.title = '누르면 로그가 열려요';
      n.onclick = () => { n.remove(); openPanel(); };
      document.body.appendChild(n);
    }
    n.textContent = '⚠ 오류: ' + msg + '\n(누르면 로그 보기)';
    clearTimeout(n._timer);
    n._timer = setTimeout(() => n.remove(), 12000);
  };
  if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
}
function openPanel() {
  let p = document.getElementById('bp-log-panel');
  if (p) { p.style.display = 'flex'; render(); return; }
  p = document.createElement('div');
  p.id = 'bp-log-panel';
  p.className = 'bp-popup-overlay';
  p.innerHTML = '<div class="bp-popup-box bp-log-box">'
    + '<div class="bp-popup-head"><b>📋 로그</b>'
    + '<span><button id="bp-log-copy">복사</button> <button id="bp-log-clear">지우기</button> <button id="bp-log-close">닫기</button></span></div>'
    + '<textarea id="bp-log-text" readonly></textarea>'
    + '<div class="hint">스캔·재생·서버 시작 오류가 여기 남아요. 복사해서 그대로 보내면 돼요.</div></div>';
  document.body.appendChild(p);
  p.querySelector('#bp-log-close').onclick = () => { p.style.display = 'none'; };
  p.querySelector('#bp-log-clear').onclick = () => { lines.length = 0; errCount = 0; render(); };
  p.querySelector('#bp-log-copy').onclick = async ev => {
    const t = document.getElementById('bp-log-text');
    try { await navigator.clipboard.writeText(t.value); ev.target.textContent = '복사됨 ✓'; }
    catch (e) { t.select(); document.execCommand('copy'); ev.target.textContent = '복사됨 ✓'; }
    setTimeout(() => { ev.target.textContent = '복사'; }, 1500);
  };
  render();
}
function mountButton() {
  // v0.11.0: 로그 버튼은 평소 화면(오른쪽 하단)에 띄우지 않고 ⚙ 설정창 안에만 둔다.
  const slot = document.getElementById('settings-log-slot');
  let b = document.getElementById('bp-log-btn');
  if (!b) {
    b = document.createElement('button');
    b.id = 'bp-log-btn';
    b.type = 'button';
    b.textContent = '📋 로그 보기';
    b.title = '로그 보기';
    b.className = 'bp-log-open-btn';
    b.onclick = openPanel;
  }
  if (slot && b.parentElement !== slot) slot.appendChild(b);
  else if (!slot && b.parentElement) b.remove(); // 설정 자리가 없으면 화면에 띄우지 않는다
  render();
}
window.BPLog = { info: m => add('정보', fmt(m)), error: m => add('오류', fmt(m)), open: openPanel };

// 콘솔·전역 오류 수집
const origError = console.error.bind(console);
console.error = (...a) => { add('오류', a.map(fmt).join(' ')); origError(...a); };
const origWarn = console.warn.bind(console);
console.warn = (...a) => { add('경고', a.map(fmt).join(' ')); origWarn(...a); };
window.addEventListener('error', e => add('오류', (e.message || '스크립트 오류') + (e.filename ? ' @ ' + e.filename + ':' + e.lineno : '')));
window.addEventListener('unhandledrejection', e => add('오류', '처리 안 된 오류: ' + fmt(e.reason)));

// Tauri 명령 실패 수집 — core.invoke는 읽기 전용이라 덮어쓰지 않는다.
// (v15에서 core.invoke 대입이 readonly 오류를 200ms마다 반복시켰다)
let wrapDone = false;
const wrapTimer = setInterval(() => {
  if (wrapDone) { clearInterval(wrapTimer); return; }
  const core = window.__TAURI__ && window.__TAURI__.core;
  if (!core || typeof core.invoke !== 'function') return;
  wrapDone = true;
  clearInterval(wrapTimer);
  try {
    const orig = core.invoke.bind(core);
    const wrapped = async (cmd, args) => {
      const watched = /scan|play|server|tocata|vuio|library|folder/i.test(cmd);
      if (watched) add('정보', cmd + ' 시작');
      try {
        const r = await orig(cmd, args);
        if (watched) add('정보', cmd + ' 완료');
        return r;
      } catch (e) {
        add('오류', cmd + ' 실패: ' + fmt(e));
        throw e;
      }
    };
    // 대입이 막혀 있으면 조용히 포기한다. 오류로 기록하지 않는다.
    try { core.invoke = wrapped; } catch (e) { /* readonly: 수집 생략 */ }
    if (core.invoke !== wrapped) {
      try { Object.defineProperty(core, 'invoke', { value: wrapped, configurable: true, writable: true }); } catch (e) { /* readonly: 수집 생략 */ }
    }
  } catch (e) { /* 수집 실패는 무시 */ }
}, 200);
setTimeout(() => clearInterval(wrapTimer), 30000);

// 기존 서버 로그(sv-log)와 재생 실패 문구(now-sub)도 모아 보기
function watch() {
  mountButton();
  const seen = new WeakMap();
  const check = id => {
    const n = document.getElementById(id);
    if (!n) return;
    const txt = n.textContent || '';
    const prev = seen.get(n) || '';
    if (txt && txt !== prev) {
      seen.set(n, txt);
      const fresh = txt.startsWith(prev) ? txt.slice(prev.length).trim() : txt.trim();
      if (fresh) fresh.split('\n').forEach(l => {
        if (/실패|오류|error/i.test(l)) add('오류', l.trim());
        else if (id === 'sv-log') add('정보', l.trim());
      });
    }
  };
  new MutationObserver(() => { check('sv-log'); check('now-sub'); })
    .observe(document.body, { childList: true, subtree: true, characterData: true });
  const audio = document.getElementById('audio');
  if (audio) audio.addEventListener('error', () => {
    const err = audio.error;
    add('오류', '재생 실패: ' + (err ? ('코드 ' + err.code + ' ' + (err.message || '')) : '알 수 없음') + ' / ' + (audio.currentSrc || audio.src || ''));
  });
  window.__bpLog = add;
add('정보', 'BuffloSonic v0.20.0 시작');
  // 지난 실행 로그 불러오기 (말없이 죽었으면 마지막 줄이 여기 보인다)
  (async () => {
    try {
      const core = window.__TAURI__ && window.__TAURI__.core;
      if (!core) return;
      const prev = await core.invoke('read_log');
      if (prev) {
        loadingPrev = true;
        const prevLines = String(prev).split('\n').filter(Boolean).slice(-200)
          .map(l => '[이전 실행] ' + l);
        lines.unshift(...prevLines);
        loadingPrev = false;
        render();
      }
    } catch (e) { loadingPrev = false; }
  })();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
else watch();
})();
