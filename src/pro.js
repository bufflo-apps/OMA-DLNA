// BuffloPlayer v0.33.0 — MP3 Player Pro식 정리 화면
(function(){
  const app=document.getElementById('app'); if(!app) return;
  const pro=document.createElement('aside'); pro.id='pro-col';
  pro.innerHTML='<div class="pro-box pro-dir"><div class="pro-head"><b>디렉토리</b><span id="pro-dir-count"></span></div><div id="pro-dirs"></div></div><div class="pro-box pro-genre"><div class="pro-head"><b>장르</b></div><div id="pro-genre-slot"></div></div>';
  const side=document.getElementById('side'); const sysLabel=side&&side.querySelector('.system-label');
  if(side) side.insertBefore(pro,sysLabel||null); else app.appendChild(pro);
  const slot=document.getElementById('pro-genre-slot');
  const gt=document.getElementById('genre-toggle'), gs=document.getElementById('genres');
  if(gt) slot.appendChild(gt); if(gs) slot.appendChild(gs);
  // v0.8.0: 앨범줄 제거. 가운데 그리드는 작은 리스트(기본) / 큰 앨범이미지 2가지뿐이다.
  const strip=null;
  // right now info header
  const qp=document.getElementById('queue-panel');
  if(qp){ const h=document.createElement('div'); h.id='now-info-head'; h.textContent='현재 곡 정보'; qp.insertBefore(h,qp.firstChild); }
  let lastSig='';
  function refresh(){
    try{
      // v0.7.0 DLNA: 2단 디렉토리 열이 DLNA 서버·폴더 탐색이 된다.
      // 가운데는 Sonic과 같은 곡 리스트만 두고, 폴더 이동은 여기서 한다.
      const nav = (window.__bpServer === 'vuio' && window.__bpDlnaNav) ? window.__bpDlnaNav : null;
      const sig=tracks.length+'|'+window.__tracksVer+'|'+(window.__bpServer||'')+
        '|'+(nav ? JSON.stringify(nav.items) : '');
      if(sig===lastSig) return; lastSig=sig;
      if (nav) {
        document.getElementById('pro-dir-count').textContent =
          nav.items.length ? nav.items.length+'개' : '';
        document.getElementById('pro-dirs').innerHTML = nav.items.map((it,i)=>
          '<button class="pro-dir-item'+(it.on?' on':'')+
          (it.kind==='server'?' dlna-server-item':'')+'" data-dlna-nav="'+i+
          '" title="'+esc(it.title)+'"><span>'+(it.kind==='server'?'📡 ':'📁 ')+
          esc(it.title)+'</span>'+(it.count?'<em>'+it.count+'</em>':'')+'</button>'
        ).join('')||'<div class="hint">DLNA 서버를 찾는 중…</div>';
        if(window.__bpRefreshGenres) window.__bpRefreshGenres(false);
        return;
      }
      const dirs={};
      tracks.forEach(t=>{ if(!t.path||t.path.startsWith('svref://'))return; const p=t.path.split('/').slice(0,-1).join('/')||'/'; dirs[p]=(dirs[p]||0)+1; });
      const keys=Object.keys(dirs).sort();
      document.getElementById('pro-dir-count').textContent=keys.length?keys.length+'개':'';
      document.getElementById('pro-dirs').innerHTML=keys.slice(0,300).map(p=>{
        const name=p.split('/').filter(Boolean).pop()||p;
        return '<button class="pro-dir-item" data-dir="'+esc(p)+'" title="'+esc(p)+'"><span>📁 '+esc(name)+'</span><em>'+dirs[p]+'</em></button>';
      }).join('')||'<div class="hint">디스크 파일을 스캔하면 폴더가 나와요. 서버 곡은 장르·앨범으로 고르세요.</div>';
      if(window.__bpRefreshGenres) window.__bpRefreshGenres(false);
    }catch(e){}
  }
  document.getElementById('pro-dirs').onclick=e=>{
    const nb=e.target.closest('[data-dlna-nav]');
    if(nb && window.__bpDlnaNav && window.__bpDlnaNav.onPick){
      window.__bpDlnaNav.onPick(+nb.dataset.dlnaNav); return;
    }
    const b=e.target.closest('[data-dir]'); if(!b)return;
    const wasOn=b.classList.contains('on');
    clearAllFilters();
    if(!wasOn){ dirKey=b.dataset.dir; b.classList.add('on'); viewName='디렉토리: '+(b.dataset.dir.split('/').filter(Boolean).pop()||b.dataset.dir); }
    else viewName='Tracks';
    if(window.__playerSetCenter)window.__playerSetCenter('list','all');
    render();
  };
  window.__bpRefreshProDirs=refresh;
  setInterval(refresh,1200); refresh();
})();
