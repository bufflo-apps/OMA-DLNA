// BuffloPlayer v0.33.0 — 트랙에서 선택한 곡 상세 정보 패널 (오른쪽 Queue 위)
(function(){
  const qp=document.getElementById('queue-panel'); if(!qp) return;
  const box=document.createElement('div'); box.id='track-detail';
  box.innerHTML='<div class="td-head"><b>ⓘ 선택 곡 정보</b><span id="td-src"></span></div>'
    +'<div class="td-top"><img id="td-cover" alt=""><div class="td-title"><b id="td-title">곡을 선택하세요</b><small id="td-sub">트랙 목록에서 곡을 클릭하면 자세한 정보가 나와요</small></div></div>'
    +'<div id="td-rows"></div>';
  const anchor=document.getElementById('queue-panel-body'); // v38: Queue 상단(큰 사진·재생버튼·다음 5곡) 아래에 상세
  if(anchor) qp.insertBefore(box,anchor); else qp.appendChild(box);
  let curPath='', metaCache={};
  const fmtDur=s=>{ s=Math.round(+s||0); if(!s)return ''; const h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;
    return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(x).padStart(2,'0'); };
  const fmtSize=b=>{ b=+b||0; if(!b)return ''; if(b>=1048576)return (b/1048576).toFixed(1)+' MB';
    if(b>=1024)return Math.round(b/1024)+' KB'; return b+' B'; };
  function rows(t,meta){
    const p=t.path||'', server=p.startsWith('svref://');
    const ext=server?'':(p.split('.').pop()||'').toUpperCase();
    const f=(meta&&meta.format)||{}, st=((meta&&meta.streams)||[])[0]||{};
    const dur=fmtDur(f.duration||t.duration);
    const list=[
      ['제목',t.title],['가수',t.artist],['앨범',t.album],['장르',t.genre],
      ['연도',t.year],['트랙번호',t.track_no],['길이',dur],
      ['형식',st.codec_name?st.codec_name.toUpperCase():ext],
      ['비트레이트',f.bit_rate?Math.round(f.bit_rate/1000)+' kbps':(t.bitrate?t.bitrate+' kbps':'')],
      ['샘플레이트',st.sample_rate?(st.sample_rate/1000)+' kHz':''],
      ['채널',st.channels?(st.channels===2?'스테레오 (2)':st.channels===1?'모노 (1)':st.channels):''],
      ['파일 크기',fmtSize(t.size)],['ISRC',t.isrc],
      ['재생 횟수',(window.state&&state.playCounts&&state.playCounts[p])?state.playCounts[p]+'회':''],
      [server?'서버':'파일 경로',server?'내부서버':p],
      ['폴더',server?'':p.split('/').slice(0,-1).join('/')],
      ['파일명',server?'':p.split('/').pop()]
    ];
    return list.filter(r=>r[1]!==''&&r[1]!=null).map(r=>
      '<div class="td-row"><span>'+esc(r[0])+'</span><b title="'+esc(String(r[1]))+'">'+esc(String(r[1]))+'</b></div>').join('')
      ||'<div class="hint">정보가 없어요.</div>';
  }
  window.showTrackDetail=function(t){
    if(!t||!t.path) return;
    curPath=t.path;
    document.getElementById('td-title').textContent=t.title||'(제목 없음)';
    document.getElementById('td-sub').textContent=[t.artist,t.album].filter(Boolean).join(' · ');
    document.getElementById('td-src').textContent=t.path.startsWith('svref://')?'내부서버':'디스크 파일';
    const img=document.getElementById('td-cover'); if(window.bindCover)window.bindCover(img,t.path);
    const el=document.getElementById('td-rows');
    el.innerHTML=rows(t,metaCache[t.path]);
    if(!t.path.startsWith('svref://')&&!metaCache[t.path]&&typeof invoke==='function'){
      invoke('track_meta',{path:t.path}).then(raw=>{
        try{ const m=JSON.parse(raw); if(m&&!m.error){ metaCache[t.path]=m;
          if(curPath===t.path) el.innerHTML=rows(t,m); } }catch(e){}
      }).catch(()=>{});
    }
  };
  // 재생 곡이 바뀌면 상세도 따라감 (선택만 한 곡은 클릭 때 표시)
  let lastPlay='';
  setInterval(()=>{ try{
    const t=(typeof curTrack==='function')?curTrack():null;
    if(t&&t.path&&t.path!==lastPlay){ lastPlay=t.path; window.showTrackDetail(t); }
  }catch(e){} },700);
})();
