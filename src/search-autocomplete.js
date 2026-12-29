// BuffloSonic 최상단 검색 자동완성 (Desktop/Docker 공통)
// - 이미 불러온 곡·가수·앨범·장르에서 후보를 만든다. 입력할 때마다 서버를 다시 부르지 않는다.
// - 후보를 고르면 입력값만 바꾸고 기존 input 이벤트를 발생시켜, 내부/외부/로컬 검색 흐름을 그대로 쓴다.
// - ↑/↓ 이동, Enter 선택, Esc 닫기, 한글 조합 중 Enter 오동작 방지, 초성 검색 지원.
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root.__bpSearchAutocomplete) return;

  const CHOSEONG = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const KIND_ORDER = { '곡': 0, '가수': 1, '앨범': 2, '장르': 3 };
  const text = value => value == null ? '' : String(value).trim();
  const normalize = value => text(value).normalize('NFKC').toLocaleLowerCase('ko-KR')
    // NFKC가 ㄱ~ㅎ를 조합용 자모(U+1100~U+1112)로 바꾸므로 초성 비교용으로 되돌린다.
    .replace(/[\u1100-\u1112]/g, ch => CHOSEONG[ch.charCodeAt(0) - 0x1100])
    .replace(/\s+/g, ' ');
  const compact = value => normalize(value).replace(/\s+/g, '');
  const choseong = value => [...text(value)].map(ch => {
    const code = ch.charCodeAt(0);
    return code >= 0xac00 && code <= 0xd7a3
      ? CHOSEONG[Math.floor((code - 0xac00) / 588)] : ch.toLocaleLowerCase('ko-KR');
  }).join('').replace(/\s+/g, '');
  const isChoseongQuery = value => /^[ㄱ-ㅎ]+$/.test(compact(value));

  function matchScore(value, query) {
    const candidate = normalize(value);
    const q = normalize(query);
    if (!candidate || !q) return -1;
    if (candidate === q) return 0;
    if (candidate.startsWith(q)) return 1;
    if (candidate.split(/[\s\-_/()[\]]+/).some(word => word.startsWith(q))) return 2;
    if (candidate.includes(q)) return 3;
    const candidateCompact = compact(candidate);
    const qCompact = compact(q);
    if (candidateCompact.startsWith(qCompact)) return 4;
    if (candidateCompact.includes(qCompact)) return 5;
    if (isChoseongQuery(q)) {
      const initials = choseong(candidate);
      if (initials.startsWith(qCompact)) return 6;
      if (initials.includes(qCompact)) return 7;
    }
    return -1;
  }

  function field(row, names) {
    if (!row || typeof row !== 'object') return '';
    for (const name of names) {
      const value = text(row[name]);
      if (value) return value;
    }
    return '';
  }

  function candidatesFromRows(rows) {
    const out = [];
    const seen = new Set();
    const add = (kind, value, detail) => {
      value = text(value);
      detail = text(detail);
      if (!value) return;
      // 곡은 같은 제목이라도 가수/앨범이 다르면 별도 후보로 둔다.
      const key = kind + '\u0000' + normalize(value) +
        (kind === '곡' ? '\u0000' + normalize(detail) : '');
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ kind, value, detail });
    };

    for (const row of rows || []) {
      if (!row || typeof row !== 'object') continue;
      const title = field(row, ['title', 'name']);
      const artist = field(row, ['artist', 'artistName', 'albumArtist']);
      const album = field(row, ['album', 'albumName']);
      const genre = field(row, ['genre']);
      // 라이브러리 카드 행은 kind가 붙어 있을 수 있다. 없으면 곡 행으로 본다.
      const rowKind = field(row, ['kind', 'type']);
      if (rowKind === 'artist' || rowKind === '가수') add('가수', title || artist, album);
      else if (rowKind === 'album' || rowKind === '앨범') add('앨범', title || album, artist);
      else if (rowKind === 'genre' || rowKind === '장르') add('장르', title || genre, '');
      else {
        add('곡', title, [artist, album].filter(Boolean).join(' · '));
        add('가수', artist, album);
        add('앨범', album, artist);
        add('장르', genre, '');
      }
    }
    return out;
  }

  function buildSuggestions(rows, query, limit = 8) {
    const q = text(query);
    if (!q) return [];
    return candidatesFromRows(rows)
      .map(item => ({ ...item, score: matchScore(item.value, q) }))
      .filter(item => item.score >= 0 && normalize(item.value) !== normalize(q))
      .sort((a, b) => a.score - b.score ||
        (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) ||
        a.value.length - b.value.length ||
        a.value.localeCompare(b.value, 'ko'))
      .slice(0, Math.max(1, limit));
  }

  root.__bpSearchAutocomplete = { buildSuggestions, candidatesFromRows, matchScore, normalize };
  if (typeof document === 'undefined') return;

  const input = document.getElementById('q') || document.getElementById('search');
  if (!input) return;
  const host = input.closest('.searchbox, .search-wrap') || input.parentElement;
  if (!host) return;

  const style = document.createElement('style');
  style.id = 'bp-search-autocomplete-style';
  style.textContent = `
    .bp-search-host{position:relative!important}
    .bp-search-suggestions{position:fixed;z-index:2147483647;
      max-height:min(420px,65vh);overflow:auto;padding:6px;border:1px solid var(--line);
      border-radius:16px;background:var(--panel);color:var(--text);
      box-shadow:var(--popup-shadow,0 24px 60px var(--shadow,rgba(0,0,0,.28)))}
    .bp-search-suggestions[hidden]{display:none!important}
    .bp-search-suggestion{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;
      padding:9px 10px;border:0;border-radius:11px;background:transparent;color:inherit;
      font:inherit;text-align:left;cursor:pointer}
    .bp-search-suggestion:hover,.bp-search-suggestion.active{background:var(--sel)}
    .bp-search-kind{flex:0 0 auto;min-width:34px;padding:3px 7px;border-radius:999px;
      background:var(--panel2,var(--sel));color:var(--accent2,var(--accent));
      font-size:11px;font-weight:700;text-align:center}
    .bp-search-main{min-width:0;flex:1}
    .bp-search-value{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
      font-size:14px;font-weight:650;line-height:1.35}
    .bp-search-detail{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
      color:var(--muted);font-size:12px;line-height:1.35}
    .bp-search-value mark{background:transparent;color:var(--accent2,var(--accent));font-weight:850}
  `;
  document.head.appendChild(style);
  host.classList.add('bp-search-host');

  const box = document.createElement('div');
  box.id = 'bp-search-suggestions';
  box.className = 'bp-search-suggestions';
  box.setAttribute('role', 'listbox');
  box.hidden = true;
  document.body.appendChild(box); // 상단바 overflow/쌓임에 가리지 않게 body 최상단에 붙인다

  input.setAttribute('autocomplete', 'off');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', box.id);
  input.setAttribute('aria-expanded', 'false');

  let suggestions = [];
  let activeIndex = -1;
  let composing = false;
  let suppressOpenUntil = 0;

  function loadedRows() {
    const rows = [];
    const pushAll = value => { if (Array.isArray(value)) rows.push(...value); };
    try {
      // Desktop: 로컬/현재 목록 + 서버 라이브러리·플레이리스트·장르·폴더에서 불러온 곡
      if (typeof tracks !== 'undefined') pushAll(tracks);
      if (typeof localTracks !== 'undefined') pushAll(localTracks);
      if (typeof view !== 'undefined') pushAll(view);
      if (typeof svRows !== 'undefined') pushAll(svRows);
      if (typeof svPlTrackRows !== 'undefined') pushAll(svPlTrackRows);
      if (typeof svGenreRows !== 'undefined') pushAll(svGenreRows);
      if (typeof svFolderRows !== 'undefined') pushAll(svFolderRows);
      const cache = root.__bpServerRowsCache || {};
      pushAll(cache.tocata);
      pushAll(cache.gonic);
    } catch (_) { /* 아직 초기화 전이면 아래 Docker/공통 데이터만 사용 */ }
    try {
      // Docker: 현재 목록·Queue·라이브러리 카드 데이터
      if (typeof state !== 'undefined' && state) {
        pushAll(state.baseTracks);
        pushAll(state.tracks);
        pushAll(state.queue);
        const library = state.library || {};
        for (const album of library.albums || []) rows.push({ kind: 'album', ...album });
        for (const artist of library.artists || []) rows.push({ kind: 'artist', ...artist });
        for (const genre of library.genres || []) rows.push({ kind: 'genre', ...genre });
      }
    } catch (_) { /* Desktop state 형태가 달라도 자동완성 자체는 계속 동작 */ }
    return rows;
  }

  function highlighted(value, query) {
    const q = text(query);
    const index = normalize(value).indexOf(normalize(q));
    if (!q || index < 0) return document.createTextNode(value);
    const fragment = document.createDocumentFragment();
    fragment.append(document.createTextNode(value.slice(0, index)));
    const mark = document.createElement('mark');
    mark.textContent = value.slice(index, index + q.length);
    fragment.append(mark, document.createTextNode(value.slice(index + q.length)));
    return fragment;
  }

  function positionBox() {
    const r = input.getBoundingClientRect();
    box.style.left = Math.max(4, Math.min(r.left, innerWidth - Math.max(260, r.width) - 4)) + 'px';
    box.style.top = (r.bottom + 8) + 'px';
    box.style.width = Math.max(260, r.width) + 'px';
  }
  addEventListener('resize', () => { if (!box.hidden) positionBox(); });
  addEventListener('scroll', () => { if (!box.hidden) positionBox(); }, true);

  function close() {
    suggestions = [];
    activeIndex = -1;
    box.hidden = true;
    box.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function setActive(index) {
    if (!suggestions.length) { activeIndex = -1; return; }
    activeIndex = (index + suggestions.length) % suggestions.length;
    [...box.children].forEach((child, i) => {
      const active = i === activeIndex;
      child.classList.toggle('active', active);
      child.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        input.setAttribute('aria-activedescendant', child.id);
        child.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function choose(item) {
    if (!item) return;
    suppressOpenUntil = Date.now() + 250;
    input.value = item.value;
    close();
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
    // 기존 상단/리스트 검색 동기화와 내부·외부·로컬 필터를 그대로 실행한다.
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function open() {
    if (composing || Date.now() < suppressOpenUntil || document.activeElement !== input) return;
    const query = input.value.trim();
    if (!query) { close(); return; }
    suggestions = buildSuggestions(loadedRows(), query, 8);
    if (!suggestions.length) { close(); return; }

    box.replaceChildren();
    suggestions.forEach((item, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'bp-search-suggestion-' + index;
      button.className = 'bp-search-suggestion';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', 'false');

      const kind = document.createElement('span');
      kind.className = 'bp-search-kind';
      kind.textContent = item.kind;
      const main = document.createElement('span');
      main.className = 'bp-search-main';
      const value = document.createElement('span');
      value.className = 'bp-search-value';
      value.appendChild(highlighted(item.value, query));
      main.appendChild(value);
      if (item.detail) {
        const detail = document.createElement('span');
        detail.className = 'bp-search-detail';
        detail.textContent = item.detail;
        main.appendChild(detail);
      }
      button.append(kind, main);
      button.addEventListener('pointerdown', event => {
        event.preventDefault(); // 입력칸 포커스를 잃기 전에 선택한다.
        choose(item);
      });
      button.addEventListener('pointerenter', () => setActive(index));
      box.appendChild(button);
    });

    positionBox();
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
  }

  input.addEventListener('input', open);
  input.addEventListener('focus', open);
  input.addEventListener('compositionstart', () => { composing = true; close(); });
  input.addEventListener('compositionend', () => { composing = false; open(); });
  input.addEventListener('keydown', event => {
    if (composing || event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (box.hidden) open();
      if (!box.hidden) {
        event.preventDefault();
        setActive(activeIndex + (event.key === 'ArrowDown' ? 1 : -1));
      }
    } else if (event.key === 'Enter' && !box.hidden && activeIndex >= 0) {
      event.preventDefault();
      choose(suggestions[activeIndex]);
    } else if (event.key === 'Escape' && !box.hidden) {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      close();
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  document.addEventListener('pointerdown', event => {
    if (!host.contains(event.target)) close();
  }, true);
  root.addEventListener('resize', () => { if (!box.hidden) positionBox(); });
})();
