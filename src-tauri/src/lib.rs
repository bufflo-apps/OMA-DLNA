pub mod embedded;
pub mod servers;
pub mod tocata;
pub mod vuio;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

/// PC는 $HOME, Android는 앱 전용 files 폴더를 홈처럼 쓴다.
/// (Android에는 HOME 환경변수가 없어 상태·로그 파일이 갈 곳이 없었다.)
pub(crate) fn home_dir() -> PathBuf {
    #[cfg(target_os = "android")]
    {
        return PathBuf::from("/data/data/com.bufflo.buffloplayer/files");
    }
    #[cfg(not(target_os = "android"))]
    {
        PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into()))
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Track {
    pub(crate) path: String,
    pub(crate) title: String,
    pub(crate) artist: String,
    pub(crate) album: String,
    pub(crate) genre: String,
    pub(crate) size: u64,
    pub(crate) year: String,
    pub(crate) track_no: String,
    pub(crate) isrc: String,
    // v0.21.0: 곡 길이(초). 다음곡 시간·마우스오버 팝업 길이에 쓴다.
    #[serde(default)]
    pub(crate) duration: f64,
}

fn is_audio(p: &Path) -> bool {
    matches!(
        p.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("mp3" | "mp2" | "flac" | "ogg" | "oga" | "ogx" | "opus" | "m4a" | "m4b" | "m4p" | "aac" | "wav" | "wave" | "aif" | "aiff" | "aifc" | "wma" | "ape" | "wv" | "tta" | "dsf" | "dff" | "mka" | "webm" | "3gp" | "amr" | "caf" | "spx" | "mid" | "midi")
    )
}
pub(crate) fn synchsafe(b: &[u8]) -> usize {
    b.iter()
        .fold(0usize, |a, &x| (a << 7) | (x as usize & 0x7f))
}
fn text_frame(data: &[u8]) -> String {
    if data.is_empty() {
        return String::new();
    }
    match data[0] {
        1 | 2 => {
            let units: Vec<u16> = data[1..]
                .chunks_exact(2)
                .map(|c| {
                    if data.len() > 2 && data[1] == 0xFF {
                        u16::from_le_bytes([c[0], c[1]])
                    } else {
                        u16::from_be_bytes([c[0], c[1]])
                    }
                })
                .collect();
            String::from_utf16_lossy(&units)
                .replace('\0', ", ")
                .trim_matches([',', ' '])
                .trim()
                .to_string()
        }
        _ => String::from_utf8_lossy(&data[1..])
            .replace('\0', ", ")
            .trim_matches([',', ' '])
            .trim()
            .to_string(),
    }
}
pub(crate) fn id3_full(path: &Path) -> (String, String, String, String, String, String, String) {
    let (mut t, mut a, mut al, mut g, mut y, mut tr, mut isrc) = (
        String::new(),
        String::new(),
        String::new(),
        String::new(),
        String::new(),
        String::new(),
        String::new(),
    );
    if let Ok(mut f) = fs::File::open(path) {
        let mut head = vec![0u8; 10];
        if f.read_exact(&mut head).is_ok() && &head[0..3] == b"ID3" {
            let ver = head[3];
            let size = synchsafe(&head[6..10]).min(2_000_000);
            let mut body = vec![0u8; size];
            if f.read_exact(&mut body).is_ok() {
                let mut i = 0;
                while i + 10 <= body.len() {
                    let id = &body[i..i + 4];
                    if id[0] == 0 {
                        break;
                    }
                    let fsize = if ver >= 4 {
                        synchsafe(&body[i + 4..i + 8])
                    } else {
                        u32::from_be_bytes([body[i + 4], body[i + 5], body[i + 6], body[i + 7]])
                            as usize
                    };
                    if fsize == 0 || i + 10 + fsize > body.len() {
                        break;
                    }
                    let data = &body[i + 10..i + 10 + fsize];
                    match id {
                        b"TIT2" => t = text_frame(data),
                        b"TPE1" => a = text_frame(data),
                        b"TALB" => al = text_frame(data),
                        b"TCON" => g = text_frame(data),
                        b"TDRC" | b"TYER" => y = text_frame(data),
                        b"TRCK" => tr = text_frame(data),
                        b"TSRC" => isrc = text_frame(data),
                        _ => {}
                    }
                    i += 10 + fsize;
                }
            }
        }
    }
    (t, a, al, g, y, tr, isrc)
}

fn vorbis_comment(data: &[u8]) -> (String,String,String,String,String,String,String) {
    let (mut t,mut a,mut al,mut g,mut y,mut tr,mut isrc)=(String::new(),String::new(),String::new(),String::new(),String::new(),String::new(),String::new());
    let rd32=|d:&[u8],i:usize| -> Option<usize> { d.get(i..i+4).map(|b| u32::from_le_bytes([b[0],b[1],b[2],b[3]]) as usize) };
    let Some(vlen)=rd32(data,0) else { return (t,a,al,g,y,tr,isrc) };
    let mut i=4usize.saturating_add(vlen);
    let Some(count)=rd32(data,i) else { return (t,a,al,g,y,tr,isrc) };
    i+=4;
    for _ in 0..count.min(1000) {
        let Some(len)=rd32(data,i) else { break };
        i+=4;
        let Some(raw)=data.get(i..i.saturating_add(len)) else { break };
        i+=len;
        let text=String::from_utf8_lossy(raw).to_string();
        if let Some((k,v))=text.split_once('=') {
            let v=v.trim().to_string();
            match k.to_ascii_uppercase().as_str() {
                "TITLE"=>t=v, "ARTIST"|"ALBUMARTIST"=>{ if a.is_empty()||k.eq_ignore_ascii_case("artist") {a=v} },
                "ALBUM"=>al=v, "GENRE"=>g=v, "DATE"|"YEAR"=>y=v.chars().take(4).collect(),
                "TRACKNUMBER"=>tr=v, "ISRC"=>isrc=v, _=>{}
            }
        }
    }
    (t,a,al,g,y,tr,isrc)
}
fn read_head(path:&Path, max:usize)->Option<Vec<u8>>{
    let mut f=fs::File::open(path).ok()?;
    let mut buf=vec![0u8; max];
    let mut n=0;
    while n<max { match f.read(&mut buf[n..]) { Ok(0)=>break, Ok(k)=>n+=k, Err(_)=>break } }
    buf.truncate(n); Some(buf)
}
fn flac_tags(path:&Path)->Option<(String,String,String,String,String,String,String)>{
    let raw=read_head(path, 16_000_000)?;
    if raw.len()<8 || &raw[0..4]!=b"fLaC" { return None; }
    let mut i=4usize;
    loop {
        if i+4>raw.len() { return None; }
        let last=raw[i]&0x80!=0; let kind=raw[i]&0x7f;
        let len=((raw[i+1] as usize)<<16)|((raw[i+2] as usize)<<8)|(raw[i+3] as usize);
        i+=4;
        if i+len>raw.len() { return None; }
        if kind==4 { return Some(vorbis_comment(&raw[i..i+len])); }
        i+=len;
        if last { return None; }
    }
}
fn ogg_tags(path:&Path)->Option<(String,String,String,String,String,String,String)>{
    let raw=read_head(path, 16_000_000)?;
    let mut i=0usize; let mut packet:Vec<u8>=Vec::new();
    while i+27<=raw.len() && &raw[i..i+4]==b"OggS" {
        let nseg=raw[i+26] as usize;
        if i+27+nseg>raw.len() { break; }
        let segs=&raw[i+27..i+27+nseg];
        let mut pos=i+27+nseg;
        for &seg in segs {
            let end=pos+seg as usize;
            if end>raw.len() { return None; }
            packet.extend_from_slice(&raw[pos..end]);
            pos=end;
            if seg<255 {
                if packet.starts_with(b"\x03vorbis") { return Some(vorbis_comment(&packet[7..])); }
                if packet.starts_with(b"OpusTags") { return Some(vorbis_comment(&packet[8..])); }
                packet.clear();
            }
            if packet.len()>4_000_000 { return None; }
        }
        i=pos;
        if i>8_000_000 { break; }
    }
    None
}
fn local_tags(path:&Path)->(String,String,String,String,String,String,String){
    let ext=path.extension().and_then(|e|e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mut v=match ext.as_str() {
        "flac"=>flac_tags(path).unwrap_or_default(),
        "ogg"|"oga"|"opus"=>ogg_tags(path).unwrap_or_default(),
        _=>id3_full(path),
    };
    let stem=path.file_stem().unwrap_or_default().to_string_lossy().to_string();
    if v.0.is_empty() {
        // "01 - Artist - Title" / "Artist - Title" 파일명에서 최대한 채운다
        let clean=stem.trim_start_matches(|c:char| c.is_ascii_digit()||c==' '||c=='.'||c=='-'||c=='_').trim().to_string();
        if let Some((artist,title))=clean.split_once(" - ") {
            if v.1.is_empty() { v.1=artist.trim().to_string(); }
            v.0=title.trim().to_string();
        } else { v.0=if clean.is_empty(){stem}else{clean}; }
    }
    if v.2.is_empty() {
        if let Some(parent)=path.parent().and_then(|d|d.file_name()) {
            let name=parent.to_string_lossy().to_string();
            if !matches!(name.to_ascii_lowercase().as_str(),"music"|"음악"|"downloads"|"다운로드") { v.2=name; }
        }
    }
    if v.1.is_empty() {
        if let Some(grand)=path.parent().and_then(|d|d.parent()).and_then(|d|d.file_name()) {
            let name=grand.to_string_lossy().to_string();
            if !matches!(name.to_ascii_lowercase().as_str(),"music"|"음악"|"home"|"downloads"|"다운로드") { v.1=name; }
        }
    }
    v
}
// v0.21.0/v15: 곡 길이(재생시간) 읽기. 예전에는 로컬 스캔이 길이를 안 읽어서
// 오른쪽 다음곡 시간과 마우스오버 팝업 길이가 비어 있었다.
// MP3(TLEN/Xing/프레임 비트레이트 추정)·FLAC(STREAMINFO)·WAV·M4A(mvhd)·
// OGG/Opus(마지막 페이지 granule)를 파일 앞/뒤만 읽어 구한다.
fn dur_be32(b: &[u8], i: usize) -> u64 {
    b.get(i..i + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]) as u64).unwrap_or(0)
}
fn dur_le32(b: &[u8], i: usize) -> u64 {
    b.get(i..i + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as u64).unwrap_or(0)
}
fn mp3_duration(head: &[u8], file_size: u64) -> f64 {
    // ID3v2 TLEN(밀리초) 먼저
    let mut audio_start = 0usize;
    if head.len() >= 10 && &head[0..3] == b"ID3" {
        let ver = head[3];
        let tag_size = head[6..10].iter().fold(0usize, |a, &x| (a << 7) | (x as usize & 0x7f));
        audio_start = 10 + tag_size;
        let end = audio_start.min(head.len());
        let mut i = 10usize;
        while i + 10 <= end {
            let id = &head[i..i + 4];
            if id[0] == 0 { break; }
            let fsize = if ver >= 4 {
                head[i + 4..i + 8].iter().fold(0usize, |a, &x| (a << 7) | (x as usize & 0x7f))
            } else {
                dur_be32(head, i + 4) as usize
            };
            if fsize == 0 || i + 10 + fsize > end { break; }
            if id == b"TLEN" {
                let body = &head[i + 10..i + 10 + fsize];
                let text: String = body.iter().filter(|c| c.is_ascii_digit()).map(|c| *c as char).collect();
                if let Ok(ms) = text.parse::<f64>() {
                    if ms > 0.0 { return ms / 1000.0; }
                }
            }
            i += 10 + fsize;
        }
    }
    // 첫 MPEG 오디오 프레임 찾기 (ID3 뒤, 없으면 앞부분에서 동기 바이트 탐색)
    let search_from = audio_start.min(head.len());
    let search_to = (search_from + 65536).min(head.len());
    let mut pos = None;
    let mut i = search_from;
    while i + 4 <= search_to {
        if head[i] == 0xff && head[i + 1] & 0xe0 == 0xe0 {
            let ver_bits = (head[i + 1] >> 3) & 0x3;
            let layer_bits = (head[i + 1] >> 1) & 0x3;
            let br_idx = (head[i + 2] >> 4) & 0xf;
            let sr_idx = (head[i + 2] >> 2) & 0x3;
            if ver_bits != 1 && layer_bits != 0 && br_idx != 0 && br_idx != 15 && sr_idx != 3 {
                pos = Some(i);
                break;
            }
        }
        i += 1;
    }
    let Some(p) = pos else { return 0.0 };
    let ver_bits = (head[p + 1] >> 3) & 0x3; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    let layer_bits = (head[p + 1] >> 1) & 0x3; // 1=Layer III
    let br_idx = ((head[p + 2] >> 4) & 0xf) as usize;
    let sr_idx = ((head[p + 2] >> 2) & 0x3) as usize;
    let mono = (head[p + 3] >> 6) & 0x3 == 3;
    let sample_rate: f64 = match (ver_bits, sr_idx) {
        (3, 0) => 44100.0, (3, 1) => 48000.0, (3, 2) => 32000.0,
        (2, 0) => 22050.0, (2, 1) => 24000.0, (2, 2) => 16000.0,
        (0, 0) => 11025.0, (0, 1) => 12000.0, (0, 2) => 8000.0,
        _ => return 0.0,
    };
    // Xing/Info 헤더: 프레임 수로 정확한 길이
    if layer_bits == 1 {
        let side = match (ver_bits, mono) {
            (3, true) => 17, (3, false) => 32,
            (_, true) => 9, (_, false) => 17,
        };
        let x = p + 4 + side;
        if x + 16 <= head.len() && (&head[x..x + 4] == b"Xing" || &head[x..x + 4] == b"Info") {
            let flags = dur_be32(head, x + 4);
            if flags & 0x1 != 0 {
                let frames = dur_be32(head, x + 8) as f64;
                let spf = if ver_bits == 3 { 1152.0 } else { 576.0 };
                if frames > 0.0 { return frames * spf / sample_rate; }
            }
        }
    }
    // 비트레이트(kbps)로 추정 (CBR 정확, VBR은 대략)
    let br_table_v1_l3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    let br_table_v2_l3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    let br_table_v1_l1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
    let br_table_v1_l2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
    let kbps = match (ver_bits == 3, layer_bits) {
        (true, 1) => br_table_v1_l3[br_idx],
        (true, 2) => br_table_v1_l2[br_idx],
        (true, 3) => br_table_v1_l1[br_idx],
        (false, 1) => br_table_v2_l3[br_idx],
        (false, _) => br_table_v2_l3[br_idx],
        _ => 0,
    } as f64;
    if kbps <= 0.0 { return 0.0; }
    let audio_bytes = file_size.saturating_sub(p as u64) as f64;
    audio_bytes * 8.0 / (kbps * 1000.0)
}
fn flac_duration(head: &[u8]) -> f64 {
    if head.len() < 8 || &head[0..4] != b"fLaC" { return 0.0; }
    let mut pos = 4usize;
    while pos + 4 <= head.len() {
        let last = head[pos] & 0x80 != 0;
        let btype = head[pos] & 0x7f;
        let blen = ((head[pos + 1] as usize) << 16) | ((head[pos + 2] as usize) << 8) | head[pos + 3] as usize;
        let start = pos + 4;
        let end = (start + blen).min(head.len());
        if btype == 0 && end - start >= 34 {
            let b = &head[start..end];
            let sr = ((b[10] as u64) << 12) | ((b[11] as u64) << 4) | ((b[12] as u64) >> 4);
            let total = (((b[13] as u64) & 0x0f) << 32)
                | ((b[14] as u64) << 24) | ((b[15] as u64) << 16)
                | ((b[16] as u64) << 8) | b[17] as u64;
            if sr > 0 && total > 0 { return total as f64 / sr as f64; }
        }
        pos = end;
        if last { break; }
    }
    0.0
}
fn wav_duration(head: &[u8], file_size: u64) -> f64 {
    if head.len() < 44 || &head[0..4] != b"RIFF" || &head[8..12] != b"WAVE" { return 0.0; }
    let mut byte_rate = 0u64;
    let mut data_size = 0u64;
    let mut i = 12usize;
    while i + 8 <= head.len() {
        let id = &head[i..i + 4];
        let size = dur_le32(head, i + 4);
        if id == b"fmt " && i + 8 + 16 <= head.len() {
            byte_rate = dur_le32(head, i + 8 + 8);
        } else if id == b"data" {
            data_size = if size == 0xffffffff { file_size.saturating_sub((i + 8) as u64) } else { size };
            break;
        }
        i += 8 + size as usize + (size as usize & 1);
    }
    if byte_rate > 0 && data_size > 0 { data_size as f64 / byte_rate as f64 } else { 0.0 }
}
fn mvhd_duration(buf: &[u8]) -> f64 {
    let mut i = 0usize;
    while i + 4 <= buf.len() {
        if &buf[i..i + 4] == b"mvhd" {
            let v = i + 4;
            if v + 20 > buf.len() { return 0.0; }
            let version = buf[v];
            let (timescale, duration) = if version == 1 {
                if v + 32 > buf.len() { return 0.0; }
                let ts = dur_be32(buf, v + 20);
                let d = (dur_be32(buf, v + 24) << 32) | dur_be32(buf, v + 28);
                (ts, d)
            } else {
                (dur_be32(buf, v + 12), dur_be32(buf, v + 16))
            };
            if timescale > 0 && duration > 0 { return duration as f64 / timescale as f64; }
            return 0.0;
        }
        i += 1;
    }
    0.0
}
fn ogg_duration(head: &[u8], tail: &[u8]) -> f64 {
    // 샘플레이트: Vorbis id 헤더 / Opus(48000 고정)
    let mut sample_rate = 0f64;
    if let Some(p) = head.windows(7).position(|w| w == b"\x01vorbis") {
        if p + 16 <= head.len() {
            sample_rate = dur_le32(head, p + 12) as f64;
        }
    }
    if sample_rate <= 0.0 && head.windows(8).any(|w| w == b"OpusHead") {
        sample_rate = 48000.0;
    }
    if sample_rate <= 0.0 { return 0.0; }
    // 마지막 Ogg 페이지 granule = 총 샘플 수 (Opus는 pre-skip만큼 대략)
    let mut granule = 0u64;
    let mut i = 0usize;
    while i + 27 <= tail.len() {
        if &tail[i..i + 4] == b"OggS" {
            let g = u64::from_le_bytes([
                tail[i + 6], tail[i + 7], tail[i + 8], tail[i + 9],
                tail[i + 10], tail[i + 11], tail[i + 12], tail[i + 13],
            ]);
            if g != u64::MAX && g > 0 { granule = g; }
        }
        i += 1;
    }
    if granule > 0 { granule as f64 / sample_rate } else { 0.0 }
}
fn audio_duration_secs(ext: &str, head: &[u8], tail: &[u8], file_size: u64) -> f64 {
    let d = match ext {
        "mp3" | "mp2" => mp3_duration(head, file_size),
        "flac" => flac_duration(head),
        "wav" | "wave" => wav_duration(head, file_size),
        "m4a" | "m4b" | "m4p" | "mp4" | "aac" => {
            let d = mvhd_duration(head);
            if d > 0.0 { d } else { mvhd_duration(tail) }
        }
        "ogg" | "oga" | "ogx" | "opus" | "spx" => ogg_duration(head, tail),
        _ => 0.0,
    };
    if d.is_finite() && d > 0.0 { (d * 10.0).round() / 10.0 } else { 0.0 }
}

fn file_duration_secs(path: &std::path::Path, ext: &str, file_size: u64) -> f64 {
    use std::io::{Read as _, Seek as _, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return 0.0 };
    let head_len = (file_size.min(2 * 1024 * 1024)) as usize;
    let mut head = vec![0u8; head_len];
    let mut n = 0usize;
    while n < head_len {
        match f.read(&mut head[n..]) { Ok(0) => break, Ok(k) => n += k, Err(_) => break }
    }
    head.truncate(n);
    // MP3 ID3가 2MB보다 크면 오디오 시작 부분을 따로 읽어 프레임/Xing을 본다
    if (ext == "mp3" || ext == "mp2") && head.len() >= 10 && &head[0..3] == b"ID3" {
        let tag_size = head[6..10].iter().fold(0u64, |a, &x| (a << 7) | (x as u64 & 0x7f));
        let start = 10 + tag_size;
        if start > head.len() as u64 && f.seek(SeekFrom::Start(start)).is_ok() {
            let mut frame = vec![0u8; 8192];
            let m = f.read(&mut frame).unwrap_or(0);
            frame.truncate(m);
            let d = mp3_duration(&frame, file_size.saturating_sub(start));
            if d > 0.0 { return (d * 10.0).round() / 10.0; }
        }
    }
    let tail = if file_size > head.len() as u64 {
        let tail_len = file_size.min(256 * 1024);
        if f.seek(SeekFrom::Start(file_size - tail_len)).is_ok() {
            let mut buf = vec![0u8; tail_len as usize];
            let mut m = 0usize;
            while m < buf.len() {
                match f.read(&mut buf[m..]) { Ok(0) => break, Ok(k) => m += k, Err(_) => break }
            }
            buf.truncate(m);
            buf
        } else { Vec::new() }
    } else { head.clone() };
    audio_duration_secs(ext, &head, &tail, file_size)
}

#[derive(Serialize)]
pub(crate) struct ScanResult { pub(crate) tracks: Vec<Track>, folders: usize, files: usize, skipped: usize }
pub(crate) fn scan(root: &Path) -> ScanResult {
    // v21: 깊이 제한·숨김 폴더 제외·곡수 제한 없이 전부 읽는다.
    // 심볼릭 링크 폴더도 따라가되, 같은 실제 폴더를 두 번 읽지 않아 무한 반복을 막는다.
    let mut out: Vec<Track> = Vec::new();
    let mut folders = 0usize; let mut files = 0usize; let mut skipped = 0usize;
    let mut visited: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    let mut stack: Vec<PathBuf> = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let canon = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
        if !visited.insert(canon) { continue; }
        folders += 1;
        let rd = match fs::read_dir(&dir) { Ok(r) => r, Err(_) => { skipped += 1; continue; } };
        for e in rd {
            let e = match e { Ok(e) => e, Err(_) => { skipped += 1; continue; } };
            let p = e.path();
            // file_type은 링크 자체를 보므로, 링크면 실제 대상을 확인한다
            let is_dir = p.is_dir();
            if is_dir { stack.push(p); continue; }
            files += 1;
            if is_audio(&p) {
                let (title, artist, album, genre, year, track_no, isrc) = local_tags(&p);
                let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                let duration = file_duration_secs(&p, &ext, size);
                out.push(Track {
                    duration,
                    title: if title.is_empty() { p.file_stem().unwrap_or_default().to_string_lossy().into() } else { title },
                    artist, album, genre, year, track_no, isrc,
                    size,
                    path: p.to_string_lossy().into(),
                });
            }
        }
    }
    ScanResult { tracks: out, folders, files, skipped }
}
#[tauri::command]
fn scan_folder(path: String) -> Result<ScanResult, String> {
    let p = PathBuf::from(path.trim());
    if !p.is_dir() { return Err(format!("폴더가 아니에요: {}", p.display())); }
    let mut r = scan(&p);
    r.tracks.sort_by(|a, b| a.artist.cmp(&b.artist).then(a.album.cmp(&b.album)).then(a.title.cmp(&b.title)).then(a.path.cmp(&b.path)));
    Ok(r)
}
fn config_dir() -> PathBuf {
    home_dir().join(".config/buffloplayer")
}
fn state_file() -> PathBuf {
    config_dir().join("state-local-v20.json")
}
#[tauri::command]
fn load_state() -> String {
    // v20: 디스크 전용 상태 파일로 자동 분리. 처음 한 번만 옛 파일에서
    // 폴더·볼륨·테마·로컬 목록만 가져오고 서버 설정/서버곡 메타는 버린다.
    if let Ok(s) = fs::read_to_string(state_file()) { return s; }
    if let Ok(raw) = fs::read_to_string(config_dir().join("state.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            let keep = ["folder","playlists","favorites","vol","queue","history","playCounts","smart","theme"];
            let mut out = serde_json::Map::new();
            for k in keep { if let Some(val) = v.get(k) { out.insert(k.to_string(), val.clone()); } }
            return serde_json::Value::Object(out).to_string();
        }
    }
    "{}".into()
}
#[tauri::command]
fn reset_state() -> Result<(), String> {
    let f = state_file();
    if f.exists() { fs::remove_file(&f).map_err(|e| e.to_string())?; }
    Ok(())
}
#[tauri::command]
fn save_state(json: String) -> Result<(), String> {
    let f = state_file();
    if let Some(d) = f.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    // v36: 임시 파일에 쓰고 rename — 저장 중 종료해도 상태 파일이 깨지지 않는다.
    let tmp = f.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &f).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&f, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}
#[tauri::command]
fn pick_folder() -> Result<String, String> {
    // Android에는 zenity/kdialog가 없다. 경로를 직접 적게 안내한다.
    #[cfg(target_os = "android")]
    {
        return Err("Android에서는 폴더 선택 창이 없어요. /sdcard/Music 처럼 경로를 직접 적어주세요.".into());
    }
    #[cfg(not(target_os = "android"))]
    for (cmd, args) in [
        ("zenity", vec!["--file-selection", "--directory", "--title=음악 폴더 선택"]),
        ("kdialog", vec!["--getexistingdirectory", "."]),
    ] {
        if which(cmd).is_empty() { continue; }
        if let Ok(out) = Command::new(cmd).args(&args).output() {
            let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if out.status.success() && !picked.is_empty() { return Ok(picked); }
            return Ok(String::new());
        }
    }
    #[cfg(not(target_os = "android"))]
    Err("폴더 선택 창을 열 수 없어요.".into())
}
#[tauri::command]
fn home_music() -> String {
    // 홈 전체를 기본값으로 주지 않는다: 파일이 너무 많아 스캔이 오래 걸린다.
    // Android는 /sdcard 아래 음악 폴더를 먼저 본다.
    #[cfg(target_os = "android")]
    for cand in ["/sdcard/Music", "/sdcard/음악", "/storage/emulated/0/Music", "/sdcard/Download"] {
        let m = PathBuf::from(cand);
        if m.is_dir() { return m.to_string_lossy().into(); }
    }
    let home = home_dir();
    for name in ["Music", "음악", "music", "음악파일", "MP3", "mp3"] {
        let m = home.join(name);
        if m.is_dir() { return m.to_string_lossy().into(); }
    }
    String::new()
}
fn which(cmd: &str) -> String {
    Command::new("sh")
        .args(["-c", &format!("command -v {}", cmd)])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}
#[tauri::command]
fn tool_status() -> HashMap<String, String> {
    let m: HashMap<String, String> = ["ffmpeg", "ffprobe", "curl"]
        .iter()
        .map(|c| (c.to_string(), which(c)))
        .collect();
    m
}
fn run_capture(cmd: &str, args: &[&str]) -> Result<String, String> {
    let out = Command::new(cmd)
        .args(args)
        .output()
        .map_err(|e| format!("{} 실행 실패: {}", cmd, e))?;
    let s = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        Ok(s)
    } else {
        Err(format!("{}\n{}", s, String::from_utf8_lossy(&out.stderr)))
    }
}

#[tauri::command]
fn export_text(path: String, content: String) -> Result<String, String> {
    let p = PathBuf::from(path.trim());
    if let Some(d) = p.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    fs::write(&p, content).map_err(|e| e.to_string())?;
    Ok(format!("저장 완료: {}", p.display()))
}

// ---------- Gonic·Navidrome(Subsonic) / MPD / LMS ----------
#[tauri::command]
fn server_test(kind: String, url: String, user: String, pass: String) -> Result<String, String> {
    let base = url.trim().trim_end_matches('/').to_string();
    match kind.as_str() {
        "gonic" | "navidrome" | "subsonic" => {
            // 아이디·비밀번호에 특수문자가 있어도 깨지지 않게 인코딩 (Navidrome도 Subsonic API)
            let enc = |v: &str| {
                let mut out = String::new();
                for b in v.bytes() {
                    match b {
                        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                            out.push(b as char)
                        }
                        _ => out.push_str(&format!("%{b:02X}")),
                    }
                }
                out
            };
            let label = if kind == "navidrome" { "Navidrome" } else { "Gonic" };
            let u = format!(
                "{}/rest/ping.view?u={}&p={}&v=1.16.1&c=BuffloPlayer&f=json",
                base,
                enc(&user),
                enc(&pass)
            );
            let s = run_capture("curl", &["-s", "--max-time", "10", &u])?;
            if s.contains("\"ok\"") {
                Ok(format!("{label} 연결 성공"))
            } else {
                Ok(format!("{label} 응답: {}", &s[..s.len().min(300)]))
            }
        }
        "mpd" => {
            let addr = if base.contains(':') {
                base.clone()
            } else {
                format!("{}:6600", base)
            };
            let mut stream =
                std::net::TcpStream::connect(&addr).map_err(|e| format!("MPD 연결 실패: {}", e))?;
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .ok();
            let mut buf = [0u8; 512];
            let n = stream.read(&mut buf).unwrap_or(0);
            let greeting = String::from_utf8_lossy(&buf[..n]).trim().to_string();
            if !pass.is_empty() {
                let _ = stream.write_all(format!("password {}\n", pass).as_bytes());
                let _ = stream.read(&mut buf);
            }
            let _ = stream.write_all(b"status\n");
            let n = stream.read(&mut buf).unwrap_or(0);
            Ok(format!(
                "{}\n{}",
                greeting,
                String::from_utf8_lossy(&buf[..n]).trim()
            ))
        }
        "lms" => {
            let u = format!("{}/jsonrpc.js", base);
            let s = run_capture(
                "curl",
                &[
                    "-s",
                    "--max-time",
                    "10",
                    "-X",
                    "POST",
                    "-H",
                    "Content-Type: application/json",
                    "-d",
                    "{\"id\":1,\"method\":\"slim.request\",\"params\":[\"\",[\"version\",\"?\"]]}",
                    &u,
                ],
            )?;
            Ok(format!("LMS 응답: {}", &s[..s.len().min(300)]))
        }
        _ => Err("모르는 서버 종류".into()),
    }
}

// ---------- v3 추가: 곡 상세/커버/폴더/최신파일 ----------
fn b64(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in data.chunks(3) {
        let n = ((c[0] as u32) << 16)
            | ((*c.get(1).unwrap_or(&0) as u32) << 8)
            | (*c.get(2).unwrap_or(&0) as u32);
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if c.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}
pub(crate) fn img_mime(b: &[u8]) -> Option<&'static str> {
    if b.len() < 12 {
        return None;
    }
    if b[0..3] == [0xFF, 0xD8, 0xFF] {
        Some("image/jpeg")
    } else if b[0..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        Some("image/png")
    } else if &b[0..4] == b"GIF8" {
        Some("image/gif")
    } else if &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else if &b[0..2] == b"BM" {
        Some("image/bmp")
    } else if &b[4..8] == b"ftyp" && (&b[8..12] == b"avif" || &b[8..12] == b"avis") {
        Some("image/avif")
    } else {
        None
    }
}
fn valid_img(b: &[u8]) -> bool {
    b.len() > 64 && img_mime(b).is_some()
}
fn b64_decode(s: &[u8]) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let clean: Vec<u8> = s
        .iter()
        .copied()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        if chunk.len() < 2 {
            break;
        }
        let mut n: u32 = 0;
        let mut pad = 0;
        for (i, &c) in chunk.iter().enumerate() {
            n <<= 6;
            if c == b'=' {
                pad += 1;
            } else {
                n |= val(c)?;
            }
            let _ = i;
        }
        n <<= 6 * (4 - chunk.len());
        out.push((n >> 16) as u8);
        if pad < 2 && chunk.len() > 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 && chunk.len() > 3 {
            out.push(n as u8);
        }
    }
    Some(out)
}
// FLAC PICTURE 블록 / METADATA_BLOCK_PICTURE 공통 형식 (big-endian)
fn flac_picture(d: &[u8]) -> Option<Vec<u8>> {
    let be32 = |i: usize| -> Option<usize> {
        d.get(i..i + 4)
            .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize)
    };
    let mut i = 4usize; // picture type
    let mime_len = be32(i)?;
    i += 4 + mime_len;
    let desc_len = be32(i)?;
    i += 4 + desc_len + 16; // 설명 + 너비/높이/색심도/색수
    let data_len = be32(i)?;
    i += 4;
    let img = d.get(i..i + data_len)?;
    if valid_img(img) {
        Some(img.to_vec())
    } else {
        None
    }
}
fn vorbis_cover(data: &[u8]) -> Option<Vec<u8>> {
    let rd32 = |i: usize| -> Option<usize> {
        data.get(i..i + 4)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
    };
    let vlen = rd32(0)?;
    let mut i = 4usize.checked_add(vlen)?;
    let count = rd32(i)?;
    i += 4;
    for _ in 0..count.min(2000) {
        let len = rd32(i)?;
        i += 4;
        let raw = data.get(i..i.checked_add(len)?)?;
        i += len;
        if let Some(eq) = raw.iter().position(|&b| b == b'=') {
            let key = String::from_utf8_lossy(&raw[..eq]).to_ascii_uppercase();
            let value = &raw[eq + 1..];
            if key == "METADATA_BLOCK_PICTURE" {
                if let Some(dec) = b64_decode(value) {
                    if let Some(img) = flac_picture(&dec) {
                        return Some(img);
                    }
                }
            } else if key == "COVERART" {
                if let Some(dec) = b64_decode(value) {
                    if valid_img(&dec) {
                        return Some(dec);
                    }
                }
            }
        }
    }
    None
}
fn id3_cover_at(raw: &[u8], off: usize) -> Option<Vec<u8>> {
    let head = raw.get(off..off + 10)?;
    if &head[0..3] != b"ID3" {
        return None;
    }
    let ver = head[3];
    let flags = head[5];
    let size = synchsafe(&head[6..10]);
    let end = (off + 10 + size).min(raw.len());
    let mut body: Vec<u8> = raw[off + 10..end].to_vec();
    if flags & 0x80 != 0 {
        // unsynchronisation: FF 00 -> FF
        let mut out = Vec::with_capacity(body.len());
        let mut i = 0;
        while i < body.len() {
            out.push(body[i]);
            if body[i] == 0xFF && body.get(i + 1) == Some(&0) {
                i += 1;
            }
            i += 1;
        }
        body = out;
    }
    let mut i = 0usize;
    if flags & 0x40 != 0 && body.len() > 4 {
        // 확장 헤더 건너뛰기
        i = if ver >= 4 {
            synchsafe(&body[0..4])
        } else {
            4 + u32::from_be_bytes([body[0], body[1], body[2], body[3]]) as usize
        };
    }
    let mut fallback: Option<Vec<u8>> = None;
    if ver == 2 {
        // ID3v2.2: 3자 프레임 이름 + 3바이트 크기, PIC 프레임
        while i + 6 <= body.len() {
            let id = &body[i..i + 3];
            if id[0] == 0 {
                break;
            }
            let fsize =
                ((body[i + 3] as usize) << 16) | ((body[i + 4] as usize) << 8) | body[i + 5] as usize;
            if fsize == 0 || i + 6 + fsize > body.len() {
                break;
            }
            if id == b"PIC" {
                let d = &body[i + 6..i + 6 + fsize];
                if d.len() > 5 {
                    let enc = d[0];
                    let pic_type = d[4];
                    let desc = &d[5..];
                    let de = if enc == 1 || enc == 2 {
                        desc.chunks_exact(2)
                            .position(|w| w == [0, 0])
                            .map(|p| p * 2 + 2)
                    } else {
                        desc.iter().position(|&b| b == 0).map(|p| p + 1)
                    };
                    if let Some(de) = de {
                        if let Some(img) = desc.get(de..) {
                            if valid_img(img) {
                                if pic_type == 3 {
                                    return Some(img.to_vec());
                                }
                                if fallback.is_none() {
                                    fallback = Some(img.to_vec());
                                }
                            }
                        }
                    }
                }
            }
            i += 6 + fsize;
        }
        return fallback;
    }
    while i + 10 <= body.len() {
        let id = &body[i..i + 4];
        if id[0] == 0 {
            break;
        }
        let fsize = if ver >= 4 {
            synchsafe(&body[i + 4..i + 8])
        } else {
            u32::from_be_bytes([body[i + 4], body[i + 5], body[i + 6], body[i + 7]]) as usize
        };
        if fsize == 0 || i + 10 + fsize > body.len() {
            break;
        }
        if id == b"APIC" {
            let d = &body[i + 10..i + 10 + fsize];
            if d.len() > 4 {
                let enc = d[0];
                if let Some(z) = d[1..].iter().position(|&b| b == 0) {
                    let mime = &d[1..1 + z];
                    let rest = &d[1 + z + 1..];
                    // mime "-->"는 링크 표지라 실제 그림이 없음
                    if mime != b"-->" && rest.len() > 1 {
                        let pic_type = rest[0];
                        let desc = &rest[1..];
                        let de = if enc == 1 || enc == 2 {
                            desc.chunks_exact(2)
                                .position(|w| w == [0, 0])
                                .map(|p| p * 2 + 2)
                        } else {
                            desc.iter().position(|&b| b == 0).map(|p| p + 1)
                        };
                        if let Some(de) = de {
                            if let Some(img) = desc.get(de..) {
                                if valid_img(img) {
                                    if pic_type == 3 {
                                        return Some(img.to_vec());
                                    }
                                    if fallback.is_none() {
                                        fallback = Some(img.to_vec());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        i += 10 + fsize;
    }
    fallback
}
fn embedded_cover(raw: &[u8]) -> Option<Vec<u8>> {
    // FLAC: PICTURE 블록(6) 또는 vorbis comment의 METADATA_BLOCK_PICTURE
    if raw.len() > 8 && &raw[0..4] == b"fLaC" {
        let mut i = 4usize;
        loop {
            if i + 4 > raw.len() {
                break;
            }
            let last = raw[i] & 0x80 != 0;
            let kind = raw[i] & 0x7f;
            let len =
                ((raw[i + 1] as usize) << 16) | ((raw[i + 2] as usize) << 8) | raw[i + 3] as usize;
            i += 4;
            if i + len > raw.len() {
                break;
            }
            let block = &raw[i..i + len];
            if kind == 6 {
                if let Some(img) = flac_picture(block) {
                    return Some(img);
                }
            } else if kind == 4 {
                if let Some(img) = vorbis_cover(block) {
                    return Some(img);
                }
            }
            i += len;
            if last {
                break;
            }
        }
    }
    // OGG/Opus: comment 패킷의 METADATA_BLOCK_PICTURE
    if raw.len() > 27 && &raw[0..4] == b"OggS" {
        let mut i = 0usize;
        let mut packet: Vec<u8> = Vec::new();
        while i + 27 <= raw.len() && &raw[i..i + 4] == b"OggS" {
            let nseg = raw[i + 26] as usize;
            if i + 27 + nseg > raw.len() {
                break;
            }
            let segs = &raw[i + 27..i + 27 + nseg];
            let mut pos = i + 27 + nseg;
            let mut done = false;
            for &seg in segs {
                let end = pos + seg as usize;
                if end > raw.len() {
                    done = true;
                    break;
                }
                packet.extend_from_slice(&raw[pos..end]);
                pos = end;
                if seg < 255 {
                    if packet.starts_with(b"\x03vorbis") {
                        if let Some(img) = vorbis_cover(&packet[7..]) {
                            return Some(img);
                        }
                    } else if packet.starts_with(b"OpusTags") {
                        if let Some(img) = vorbis_cover(&packet[8..]) {
                            return Some(img);
                        }
                    }
                    packet.clear();
                }
                if packet.len() > 32_000_000 {
                    done = true;
                    break;
                }
            }
            if done {
                break;
            }
            i = pos;
        }
    }
    // MP4/M4A: covr 원자 안 data 원자
    if raw.len() > 12 && &raw[4..8] == b"ftyp" {
        let mut from = 0usize;
        while let Some(rel) = raw[from..]
            .windows(4)
            .position(|w| w == b"covr")
        {
            let p = from + rel;
            // covr 뒤: [크기 4][data][타입 4][로케일 4][그림]
            if p + 20 <= raw.len() && &raw[p + 8..p + 12] == b"data" {
                let dsize = u32::from_be_bytes([
                    raw[p + 4],
                    raw[p + 5],
                    raw[p + 6],
                    raw[p + 7],
                ]) as usize;
                let start = p + 20;
                let end = if dsize > 16 {
                    (p + 4 + dsize).min(raw.len())
                } else {
                    raw.len()
                };
                if end > start {
                    let img = &raw[start..end];
                    if valid_img(img) {
                        return Some(img.to_vec());
                    }
                }
            }
            from = p + 4;
            if from >= raw.len() {
                break;
            }
        }
    }
    // ID3 (MP3 맨 앞, WAV/AIFF id3 청크 등): 앞부분에서 ID3 헤더 탐색
    let scan = raw.len().min(2_000_000);
    let mut from = 0usize;
    while from + 10 <= scan {
        match raw[from..scan].windows(3).position(|w| w == b"ID3") {
            Some(rel) => {
                let off = from + rel;
                if let Some(img) = id3_cover_at(raw, off) {
                    return Some(img);
                }
                from = off + 3;
            }
            None => break,
        }
    }
    None
}
fn folder_cover(path: &Path) -> Option<Vec<u8>> {
    let parent = path.parent()?;
    let stem = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    // CD1/Disc 2 같은 하위 폴더면 앨범 폴더(부모)까지 본다
    let mut dirs: Vec<PathBuf> = vec![parent.to_path_buf()];
    let pname = parent
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let disc_like = ["cd", "disc", "disk"]
        .iter()
        .any(|p| pname.starts_with(p) && pname[p.len()..].trim().chars().all(|c| c.is_ascii_digit() || c == ' '));
    if disc_like {
        if let Some(gp) = parent.parent() {
            dirs.push(gp.to_path_buf());
        }
    }
    for dir in &dirs {
        let mut cands: Vec<(i32, u64, PathBuf)> = Vec::new();
        let scan_dir = |d: &Path, bonus: i32, cands: &mut Vec<(i32, u64, PathBuf)>| {
            if let Ok(rd) = fs::read_dir(d) {
                for e in rd.flatten() {
                    let p = e.path();
                    if !p.is_file() {
                        continue;
                    }
                    let ext = p
                        .extension()
                        .and_then(|x| x.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if !matches!(
                        ext.as_str(),
                        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "avif"
                    ) {
                        continue;
                    }
                    let name = p
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_ascii_lowercase();
                    let score = bonus
                        + match name.as_str() {
                            "cover" => 100,
                            "front" => 95,
                            "folder" => 90,
                            "album" => 85,
                            "albumart" | "album-art" | "album_art" => 82,
                            "artwork" => 78,
                            "thumb" | "thumbnail" => 70,
                            "art" => 60,
                            _ if name == stem => 88,
                            _ if name.contains("cover") || name.contains("front") => 55,
                            _ if name.contains("folder") || name.contains("album") => 50,
                            _ => 10,
                        };
                    let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                    if size > 256 && size < 32_000_000 {
                        cands.push((score, size, p));
                    }
                }
            }
        };
        scan_dir(dir, 0, &mut cands);
        // cover/artwork/scans 하위 폴더도 확인
        if let Ok(rd) = fs::read_dir(dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    let n = p
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_ascii_lowercase();
                    if matches!(n.as_str(), "cover" | "covers" | "artwork" | "art" | "scans" | "images") {
                        scan_dir(&p, -5, &mut cands);
                    }
                }
            }
        }
        cands.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
        for (_, _, p) in cands {
            if let Ok(b) = fs::read(&p) {
                if valid_img(&b) {
                    return Some(b);
                }
            }
        }
    }
    None
}
pub(crate) fn cover_bytes(path: &Path) -> Option<Vec<u8>> {
    // 내장 표지 우선 (MP3 APIC / FLAC PICTURE / OGG·Opus / M4A covr / WAV id3)
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if let Ok(mut f) = fs::File::open(path) {
        // M4A는 moov가 파일 끝에 있을 수 있어 전체를, 나머지는 앞 24MB만 읽는다
        let limit: u64 = if matches!(ext.as_str(), "m4a" | "m4b" | "mp4" | "aac") {
            256_000_000
        } else {
            24_000_000
        };
        let mut raw = Vec::new();
        let _ = std::io::Read::by_ref(&mut f).take(limit).read_to_end(&mut raw);
        if let Some(img) = embedded_cover(&raw) {
            return Some(img);
        }
    }
    folder_cover(path)
}
fn shrink_cover(img: &[u8]) -> Option<Vec<u8>> {
    // 큰 표지는 512px JPEG로 줄여 목록·캐시가 가볍게 (ffmpeg 없으면 원본 사용)
    if img.len() <= 200_000 || which("ffmpeg").is_empty() {
        return None;
    }
    let mut child = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-i",
            "pipe:0",
            "-vf",
            "scale='min(512,iw)':-2",
            "-frames:v",
            "1",
            "-q:v",
            "4",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let data = img.to_vec();
        std::thread::spawn(move || {
            let _ = stdin.write_all(&data);
        });
    }
    let mut out = Vec::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_end(&mut out);
    }
    let status = child.wait().ok()?;
    if status.success() && valid_img(&out) {
        Some(out)
    } else {
        None
    }
}
#[tauri::command]
fn track_cover(path: String) -> String {
    let p = Path::new(&path);
    // 디스크 캐시: 곡 파일·폴더가 바뀌면 키도 바뀐다
    let meta = fs::metadata(p).ok();
    let (mtime, size) = meta
        .as_ref()
        .map(|m| {
            (
                m.modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0),
                m.len(),
            )
        })
        .unwrap_or((0, 0));
    let dir_mtime = p
        .parent()
        .and_then(|d| fs::metadata(d).ok())
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in format!("{path}|{mtime}|{size}|{dir_mtime}").bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let cache = home_dir()
        .join(".cache/buffloplayer/covers")
        .join(format!("{hash:016x}.url"));
    if let Ok(s) = fs::read_to_string(&cache) {
        if s.starts_with("data:image/") {
            return s;
        }
    }
    let Some(img) = cover_bytes(p) else {
        return String::new();
    };
    let img = shrink_cover(&img).unwrap_or(img);
    if img.len() > 24_000_000 {
        return String::new();
    }
    let Some(mime) = img_mime(&img) else {
        return String::new();
    };
    let url = format!("data:{};base64,{}", mime, b64(&img));
    if let Some(dir) = cache.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let _ = fs::write(&cache, &url);
    url
}
#[tauri::command]
fn track_meta(path: String) -> String {
    // ffprobe 있으면 길이/비트레이트/코덱, 없으면 빈 값
    if which("ffprobe").is_empty() {
        return "{\"error\":\"ffprobe 없음\"}".into();
    }
    run_capture(
        "ffprobe",
        &[
            "-v",
            "error",
            "-show_entries",
            "format=duration,bit_rate:stream=codec_name,sample_rate,channels",
            "-of",
            "json",
            &path,
        ],
    )
    .unwrap_or_else(|e| format!("{{\"error\":{:?}}}", e))
}
// ---------- 파일 로그 (앱이 말없이 죽어도 마지막 줄이 남게) ----------
fn log_path() -> PathBuf {
    home_dir().join(".local/share/buffloplayer/player.log")
}
pub(crate) fn append_log_line(line: &str) {
    let p = log_path();
    if let Some(dir) = p.parent() {
        let _ = fs::create_dir_all(dir);
    }
    // 512KB 넘으면 뒤쪽 256KB만 남긴다
    if let Ok(meta) = fs::metadata(&p) {
        if meta.len() > 512 * 1024 {
            if let Ok(s) = fs::read_to_string(&p) {
                let cut = s.len().saturating_sub(256 * 1024);
                let cut = (cut..s.len()).find(|&i| s.is_char_boundary(i)).unwrap_or(s.len());
                let _ = fs::write(&p, &s[cut..]);
            }
        }
    }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&p) {
        let _ = writeln!(f, "{line}");
        let _ = f.flush();
    }
}
#[tauri::command]
fn append_log(line: String) {
    append_log_line(&line);
}
#[tauri::command]
fn read_log() -> String {
    match fs::read_to_string(log_path()) {
        Ok(s) => {
            let lines: Vec<&str> = s.lines().collect();
            let start = lines.len().saturating_sub(300);
            lines[start..].join("\n")
        }
        Err(_) => String::new(),
    }
}
fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_default();
        append_log_line(&format!("[패닉] {info} @ {loc}"));
        prev(info);
    }));
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes(); let mut out = Vec::with_capacity(b.len()); let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(n) = u8::from_str_radix(&s[i+1..i+3], 16) { out.push(n); i += 3; continue; }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] }); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// BuffloZip 등 다른 AppImage에서 실행되면 그 AppImage 마운트(/tmp/.mount_*)를
/// 가리키는 환경변수를 물려받는다. 그러면 WebKitGTK가 GStreamer 플러그인
/// (appsink/autoaudiosink)과 fcitx 입력기 모듈을 남의 마운트 안에서 찾다가
/// 못 찾아 재생이 안 되고 Gtk-WARNING이 뜬다. WebKit 초기화 전에 걷어낸다.
/// 자기 AppImage(APPDIR) 경로는 LD_LIBRARY_PATH 등에서 유지하되,
/// GStreamer/입력기 경로는 번들된 플러그인이 없으므로 시스템 기본값으로 돌린다.
#[cfg(target_os = "linux")]
fn clean_foreign_appimage_env() {
    let appdir = std::env::var("APPDIR").unwrap_or_default();
    let is_mount = |e: &str| e.contains("/.mount_") || e.contains("/tmp/.mount");
    // 콜론 목록 변수: 마운트 항목 제거 (GST_*는 자기 마운트 포함 전부 제거)
    for (var, drop_own) in [
        ("GST_PLUGIN_PATH", true),
        ("GST_PLUGIN_SYSTEM_PATH", true),
        ("GST_PLUGIN_SYSTEM_PATH_1_0", true),
        ("LD_LIBRARY_PATH", false),
        ("XDG_DATA_DIRS", false),
        ("GTK_PATH", false),
    ] {
        if let Ok(val) = std::env::var(var) {
            let kept: Vec<&str> = val.split(':').filter(|e| {
                !e.is_empty() && !(is_mount(e) && (drop_own || appdir.is_empty() || !e.starts_with(&appdir)))
            }).collect();
            if kept.len() != val.split(':').filter(|e| !e.is_empty()).count() {
                if kept.is_empty() { std::env::remove_var(var); }
                else { std::env::set_var(var, kept.join(":")); }
            }
        }
    }
    // 단일 경로 변수: 마운트를 가리키면 지워서 시스템 기본값을 쓰게 한다
    for var in ["GST_PLUGIN_SCANNER","GST_REGISTRY","GST_REGISTRY_1_0",
                "GTK_IM_MODULE_FILE","GDK_PIXBUF_MODULE_FILE","GIO_MODULE_DIR",
                "WEBKIT_EXEC_PATH","WEBKIT_INJECTED_BUNDLE_PATH"] {
        if let Ok(val) = std::env::var(var) {
            if is_mount(&val) { std::env::remove_var(var); }
        }
    }
    // GST_REGISTRY 캐시가 남의 마운트 기준으로 굳어 있으면 플러그인을 못 찾는다.
    // 기본 캐시 위치를 쓰게 두고, 혹시 모를 오염 방지로 fork 스캔을 켠다.
    std::env::set_var("GST_REGISTRY_FORK", "yes");
}
#[cfg(not(target_os = "linux"))]
fn clean_foreign_appimage_env() {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    clean_foreign_appimage_env();
    install_panic_hook();
    append_log_line("===== OMA-DLNA v0.6.0 (omadlna-v6) 실행 =====");
    tauri::Builder::default()
        .register_uri_scheme_protocol("cover", |_ctx, request| {
            // MP3 Player Pro의 /cover?path= 방식 그대로: 주소로 표지 바이트를 돌려준다
            let query = request.uri().query().unwrap_or("");
            let mut path = String::new();
            for part in query.split('&') {
                if let Some(v) = part.strip_prefix("path=") { path = percent_decode(v); }
            }
            match cover_bytes(Path::new(&path)) {
                Some(img) => {
                    let mime = img_mime(&img).unwrap_or("image/jpeg");
                    tauri::http::Response::builder()
                        .header("Content-Type", mime)
                        .header("Cache-Control", "private, max-age=3600")
                        .body(img)
                        .unwrap()
                }
                None => tauri::http::Response::builder().status(404).body(Vec::new()).unwrap(),
            }
        })
        .invoke_handler(tauri::generate_handler![
            scan_folder,
            load_state,
            save_state,
            reset_state,
            home_music,
            pick_folder,
            tool_status,
            export_text,
            server_test,
            track_cover,
            track_meta,
            servers::server_cmd,
            tocata::tocata_start,
            tocata::tocata_stop,
            tocata::tocata_status,
            tocata::tocata_open_web,
            vuio::vuio_start,
            vuio::vuio_stop,
            vuio::vuio_status,
            vuio::vuio_open_web,
            vuio::dlna_discover,
            vuio::dlna_browse,
            vuio::dlna_connect_manual,
            vuio::dlna_search,
            append_log,
            read_log
        ])
        .run(tauri::generate_context!())
        .expect("OMA-DLNA 실행 실패");
}
