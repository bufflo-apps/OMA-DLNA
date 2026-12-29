// 표지: 로컬은 cover:// 주소, 서버 곡은 getCoverArt 주소. 실패하면 깨진 아이콘 대신 ♪ 자리표시가 보인다.
(() => {
  let ok = 0, fail = 0, timer = null;
  const report = () => { clearTimeout(timer); timer = setTimeout(() => {
    if (window.BPLog) BPLog.info('앨범표지 로드: 성공 ' + ok + '개, 실패 ' + fail + '개'); }, 1500); };
  window.coverUrl = path => {
    if (typeof path === 'string' && path.startsWith('svref://')) {
      const m = /^svref:\/\/(\d+)\/([^/]+)\/(.+)$/.exec(path);
      let meta = (typeof state !== 'undefined' && state.serverTrackMeta && state.serverTrackMeta[path]) || {};
      const kind = m ? m[2] : '';
      if (!meta.coverArt && !meta.coverUrl && window.__bpServerRowsCache) {
        // 같은 슬롯(서버)의 행만 본다. 다른 서버 캐시는 id가 겹쳐도 안 본다.
        const SLOT_NAME = { 0: 'tocata', 1: 'gonic', 2: 'lms', 3: 'vuio' };
        const tid = m ? decodeURIComponent(m[3]) : '';
        const rows = window.__bpServerRowsCache[SLOT_NAME[m ? m[1] : '']] || [];
        const hit = rows.find(r => String(r.id || r.trackId || '') === tid);
        if (hit) meta = hit;
      }
      if (kind === 'dlna') return meta.coverUrl || '';
      const id = meta.coverArt || meta.albumId || meta.trackId || (m ? decodeURIComponent(m[3]) : '');
      const cfg = kind === 'gonic'
        ? ((typeof state !== 'undefined' && state.serverCfgs && state.serverCfgs.gonic) || {})
        : ((typeof state !== 'undefined' && state.server) || {});
      // v0.15.0: 외부서버 주소도 Rust와 같은 규칙으로 정규화 (스킴 없음//rest 중복 방지)
      const norm = window.__bpNormalizeServerUrl;
      const base = norm ? norm(cfg.url || 'http://127.0.0.1:4224')
        : (cfg.url || 'http://127.0.0.1:4224').replace(/\/+$/, '');
      const q = new URLSearchParams({ u: cfg.user || (kind === 'gonic' ? '' : 'admin'), p: cfg.pass || '', v: '1.16.1', c: 'BuffloPlayer', id: id, size: '300' });
      return base + '/rest/getCoverArt.view?' + q.toString();
    }
    return 'cover://localhost/?path=' + encodeURIComponent(path);
  };
  window.bindCover = (img, path) => {
    if (!img || !path) return;
    const url = window.coverUrl(path);
    if (!url) { // DLNA 표지 주소가 없는 곡은 ♫ 자리표시만 (빈 src 재시도 방지)
      img.removeAttribute('src'); img.classList.remove('cover-ok');
      delete img.dataset.coverBound; img.dataset.coverPath = path;
      const p = img.parentElement; if (p) p.classList.remove('has-cover');
      return;
    }
    if (img.dataset.coverBound === url && img.getAttribute('src')) return;
    if (img.dataset.coverUrl !== url) { img.dataset.coverUrl = url; img.dataset.coverRetried = '0'; }
    img.dataset.coverBound = url;
    img.onload = () => { ok++; img.classList.add('cover-ok'); img.style.display=''; const p = img.parentElement; if (p) p.classList.add('has-cover'); report(); };
    img.onerror = () => { fail++; img.removeAttribute('src'); img.classList.remove('cover-ok');
      const p0 = img.parentElement; if (p0) p0.classList.remove('has-cover');
      delete img.dataset.coverBound; report();
      // 시작 직후에는 서버/표지 프로토콜이 아직 준비 안 돼 처음엔 실패할 수 있어 몇 번 다시 시도한다.
      const tries = +(img.dataset.coverRetried || 0);
      if (tries < 5) {
        img.dataset.coverRetried = String(tries + 1);
        setTimeout(() => { window.bindCover(img, path); }, 3000 * (tries + 1));
      } };
    img.src = url;
  };
})();
