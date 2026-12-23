// VuIO embedded DLNA server (MIT OR Apache-2.0) + DLNA player — source: https://github.com/vuiodev/vuio
(function () {
  const el = id => document.getElementById(id);
  const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
  if (!el('vuio-start')) return;
  try { el('vuio-folder').value = localStorage.getItem('buffloplayer-vuio-folder') || localStorage.getItem('buffloplayer-tocata-folder') || ''; } catch (e) {}
  let servers = [], current = null, stack = [];
  async function status() {
    try {
      const s = JSON.parse(await inv('vuio_status'));
      el('vuio-status').textContent = s.running
        ? '실행 중 · 대시보드 ' + s.url + ' · 웹 UI ' + s.webUrl
        : '중지됨 · 시작을 누르면 DLNA 서버와 웹 UI가 열려요';
      return s;
    } catch (e) { el('vuio-status').textContent = '상태 확인 실패: ' + e; return null; }
  }
  el('vuio-start').onclick = async () => {
    const folder = el('vuio-folder').value.trim();
    try { localStorage.setItem('buffloplayer-vuio-folder', folder); } catch (e) {}
    el('vuio-status').textContent = 'VuIO 시작 중…';
    try { await inv('vuio_start', { mediaFolder: folder }); await status(); }
    catch (e) { el('vuio-status').textContent = '시작 실패: ' + e; }
  };
  el('vuio-stop').onclick = async () => { try { await inv('vuio_stop'); } catch (e) {} status(); };
  el('vuio-web').onclick = async () => {
    const s = await status();
    if (!s || !s.running) { el('vuio-start').click(); return; }
    try { el('vuio-status').textContent = '웹 UI 열기: ' + await inv('vuio_open_web'); }
    catch (e) { el('vuio-status').textContent = '웹 UI 열기 실패: ' + e; }
  };
  function renderServers() {
    const box = el('dlna-servers'); box.innerHTML = '';
    if (!servers.length) { box.innerHTML = '<div class="hint">찾은 DLNA 서버가 없어요. 같은 네트워크인지, VuIO가 켜졌는지 확인해 주세요.</div>'; return; }
    servers.forEach((s, i) => {
      const b = document.createElement('button');
      b.textContent = '📡 ' + s.name;
      b.onclick = () => { current = s; stack = []; browse('0'); };
      box.appendChild(b);
    });
  }
  async function browse(oid) {
    const box = el('dlna-items');
    if (!current) return;
    box.innerHTML = '<div class="hint">목록 불러오는 중…</div>';
    try {
      const r = JSON.parse(await inv('dlna_browse', { controlUrl: current.controlUrl, objectId: oid }));
      box.innerHTML = '';
      if (stack.length) {
        const back = document.createElement('button');
        back.textContent = '⬅ 뒤로';
        back.onclick = () => browse(stack.pop());
        box.appendChild(back);
      }
      if (!r.items.length) box.innerHTML += '<div class="hint">항목이 없어요.</div>';
      r.items.forEach(it => {
        const b = document.createElement('button');
        b.style.display = 'block'; b.style.width = '100%'; b.style.textAlign = 'left';
        b.textContent = (it.isContainer ? '📁 ' : '🎵 ') + it.title;
        b.onclick = () => {
          if (it.isContainer) { stack.push(oid); browse(it.id); }
          else if (it.url) {
            const a = el('audio');
            a.src = it.url; a.play().then(() => { const p = el('play'); if (p) p.textContent = '⏸'; }).catch(e => alert('재생 실패: ' + e));
            el('dlna-status').textContent = '재생 중: ' + it.title;
          } else alert('재생 주소가 없어요.');
        };
        box.appendChild(b);
      });
      el('dlna-status').textContent = current.name + ' · ' + r.items.length + '개';
    } catch (e) { box.innerHTML = ''; el('dlna-status').textContent = '목록 실패: ' + e; }
  }
  el('dlna-discover').onclick = async () => {
    el('dlna-status').textContent = 'DLNA 서버 찾는 중…';
    try {
      const r = JSON.parse(await inv('dlna_discover'));
      servers = r.servers || [];
      renderServers();
      el('dlna-status').textContent = servers.length ? servers.length + '개 서버를 찾았어요. 눌러서 목록을 보세요.' : '서버를 찾지 못했어요.';
    } catch (e) { el('dlna-status').textContent = '찾기 실패: ' + e; }
  };
  status();
})();
