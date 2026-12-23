// Android 내장 음악 서버 (v0.33.0)
//
// PC용 Tocata 바이너리(x86_64)는 Android(ARM)에서 실행할 수 없어서,
// Android에서는 앱 안 Rust 코드가 127.0.0.1:4224에 OpenSubsonic 호환
// 최소 서버를 직접 띄운다. PC는 기존 Tocata 그대로다 (tocata.rs 참고).
//
// 구현 범위는 이 앱 클라이언트(servers.rs gonic_cmd + cover.js)가
// 실제로 호출하는 엔드포인트만이다:
//   ping, search3, getAlbumList2, getAlbum, getPlaylists, getPlaylist,
//   createPlaylist, updatePlaylist, deletePlaylist, getGenres,
//   getSongsByGenre, getMusicFolders, getMusicDirectory, getScanStatus,
//   getUser, startScan, getStarred2, star, unstar, scrobble,
//   stream(Range 지원), getCoverArt
// 음악 폴더 스캔·태그·표지는 lib.rs의 기존 로컬 스캔 코드를 재사용한다.
// 플레이리스트·즐겨찾기·재생횟수는 embedded-state.json에 저장해 재시작해도 남는다.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};

pub const PORT: u16 = 4224;

// ---------- 데이터 ----------

#[derive(Clone)]
struct Song {
    id: String,
    album_id: String,
    artist_id: String,
    parent_id: String,
    track: crate::Track,
}

struct Library {
    root: PathBuf,
    songs: Vec<Song>,
    /// 디렉터리 id -> 실제 경로 (루트는 "1")
    dirs: HashMap<String, PathBuf>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Playlist {
    id: String,
    name: String,
    #[serde(default)]
    comment: String,
    #[serde(default)]
    song_ids: Vec<String>,
    #[serde(default)]
    created: u64,
    #[serde(default)]
    changed: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct Persist {
    #[serde(default)]
    playlists: Vec<Playlist>,
    #[serde(default)]
    starred_songs: HashSet<String>,
    #[serde(default)]
    starred_albums: HashSet<String>,
    #[serde(default)]
    starred_artists: HashSet<String>,
    #[serde(default)]
    play_counts: HashMap<String, u64>,
    #[serde(default)]
    next_playlist: u64,
}

struct Shared {
    lib: RwLock<Library>,
    persist: Mutex<Persist>,
    persist_path: PathBuf,
    password: String,
    scanning: AtomicBool,
}

struct ServerHandle {
    stop: Arc<AtomicBool>,
    shared: Arc<Shared>,
}

static SERVER: Mutex<Option<ServerHandle>> = Mutex::new(None);

// ---------- 작은 도우미 ----------

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 경로 기반 안정 id: 같은 파일은 재시작·재스캔해도 같은 id를 갖는다.
fn stable_id(prefix: &str, key: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in key.bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    // FNV 충돌 가능성을 줄이려고 길이를 섞는다
    hash ^= (key.len() as u64).wrapping_mul(0x9e3779b97f4a7c15);
    format!("{prefix}{hash:016x}")
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

type Params = Vec<(String, String)>;

fn param<'a>(params: &'a Params, key: &str) -> Option<&'a str> {
    params.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}
fn param_all<'a>(params: &'a Params, key: &str) -> Vec<&'a str> {
    params
        .iter()
        .filter(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
        .collect()
}
fn param_usize(params: &Params, key: &str, default: usize) -> usize {
    param(params, key)
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(default)
}

fn parse_query(q: &str) -> Params {
    q.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| match p.split_once('=') {
            Some((k, v)) => (url_decode(k), url_decode(v)),
            None => (url_decode(p), String::new()),
        })
        .collect()
}

fn artist_name(track: &crate::Track) -> String {
    if track.artist.trim().is_empty() {
        "Unknown Artist".to_string()
    } else {
        track.artist.trim().to_string()
    }
}
fn album_name(track: &crate::Track) -> String {
    if track.album.trim().is_empty() {
        "Unknown Album".to_string()
    } else {
        track.album.trim().to_string()
    }
}

// ---------- 라이브러리 구축 (lib.rs 기존 스캔 재사용) ----------

fn build_library(root: &Path) -> Library {
    let result = crate::scan(root);
    let mut tracks = result.tracks;
    tracks.sort_by(|a, b| a.path.cmp(&b.path));
    let mut dirs: HashMap<String, PathBuf> = HashMap::new();
    dirs.insert("1".to_string(), root.to_path_buf());
    let mut songs: Vec<Song> = Vec::with_capacity(tracks.len());
    for track in tracks {
        // 곡이 들어 있는 폴더와 그 상위(루트 아래까지)를 디렉터리로 등록
        let mut dir = Path::new(&track.path).parent().map(|p| p.to_path_buf());
        while let Some(d) = dir {
            if d == root {
                break;
            }
            dirs.entry(stable_id("d", &d.to_string_lossy()))
                .or_insert_with(|| d.clone());
            dir = d.parent().map(|p| p.to_path_buf());
            if let Some(ref up) = dir {
                if !up.starts_with(root) {
                    break;
                }
            }
        }
        let id = stable_id("s", &track.path);
        let album_id = stable_id(
            "al",
            &format!("{}\u{0}{}", artist_name(&track), album_name(&track)),
        );
        let artist_id = stable_id("ar", &artist_name(&track));
        let parent_id = Path::new(&track.path)
            .parent()
            .filter(|d| *d != root)
            .map(|d| stable_id("d", &d.to_string_lossy()))
            .unwrap_or_else(|| "1".to_string());
        songs.push(Song {
            id,
            album_id,
            artist_id,
            parent_id,
            track,
        });
    }
    Library {
        root: root.to_path_buf(),
        songs,
        dirs,
    }
}

fn load_persist(path: &Path) -> Persist {
    fs_read_string(path)
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}
fn fs_read_string(path: &Path) -> Option<String> {
    std::fs::read_to_string(path).ok()
}
fn save_persist(shared: &Shared) {
    if let Ok(p) = shared.persist.lock() {
        if let Some(dir) = shared.persist_path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(s) = serde_json::to_string(&*p) {
            let tmp = shared.persist_path.with_extension("json.tmp");
            if std::fs::write(&tmp, s).is_ok() {
                let _ = std::fs::rename(&tmp, &shared.persist_path);
            }
        }
    }
}

// ---------- JSON 모양 (클라이언트가 읽는 필드) ----------

fn song_json(song: &Song, persist: &Persist) -> Value {
    let t = &song.track;
    let ext = Path::new(&t.path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let year: i64 = t
        .year
        .chars()
        .take(4)
        .collect::<String>()
        .parse()
        .unwrap_or(0);
    let track_no: i64 = t
        .track_no
        .split('/')
        .next()
        .unwrap_or("")
        .trim()
        .parse()
        .unwrap_or(0);
    let mut v = json!({
        "id": song.id,
        "parent": song.parent_id,
        "isDir": false,
        "title": t.title,
        "album": album_name(t),
        "artist": artist_name(t),
        "track": track_no,
        "year": year,
        "genre": t.genre,
        "coverArt": song.id,
        "albumId": song.album_id,
        "artistId": song.artist_id,
        "size": t.size,
        "suffix": ext,
        "contentType": audio_mime(&ext),
        "duration": t.duration,
        "path": t.path,
        "playCount": persist.play_counts.get(&song.id).copied().unwrap_or(0),
    });
    if persist.starred_songs.contains(&song.id) {
        v["starred"] = json!(now_secs());
    }
    v
}

struct AlbumAgg {
    id: String,
    name: String,
    artist: String,
    artist_id: String,
    genre: String,
    year: i64,
    songs: Vec<usize>,
}

fn albums(lib: &Library) -> Vec<AlbumAgg> {
    let mut map: HashMap<String, AlbumAgg> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for (i, song) in lib.songs.iter().enumerate() {
        let entry = map.entry(song.album_id.clone()).or_insert_with(|| {
            order.push(song.album_id.clone());
            AlbumAgg {
                id: song.album_id.clone(),
                name: album_name(&song.track),
                artist: artist_name(&song.track),
                artist_id: song.artist_id.clone(),
                genre: song.track.genre.clone(),
                year: song
                    .track
                    .year
                    .chars()
                    .take(4)
                    .collect::<String>()
                    .parse()
                    .unwrap_or(0),
                songs: Vec::new(),
            }
        });
        entry.songs.push(i);
    }
    let mut out: Vec<AlbumAgg> = order
        .into_iter()
        .filter_map(|id| map.remove(&id))
        .collect();
    for al in &mut out {
        al.songs.sort_by(|&a, &b| {
            let (ta, tb) = (&lib.songs[a].track, &lib.songs[b].track);
            let na: i64 = ta.track_no.split('/').next().unwrap_or("").trim().parse().unwrap_or(0);
            let nb: i64 = tb.track_no.split('/').next().unwrap_or("").trim().parse().unwrap_or(0);
            na.cmp(&nb).then(ta.path.cmp(&tb.path))
        });
    }
    out
}

fn album_json(lib: &Library, al: &AlbumAgg, persist: &Persist, with_songs: bool) -> Value {
    let cover = al
        .songs
        .first()
        .map(|&i| lib.songs[i].id.clone())
        .unwrap_or_default();
    let mut v = json!({
        "id": al.id,
        "name": al.name,
        "artist": al.artist,
        "artistId": al.artist_id,
        "coverArt": cover,
        "songCount": al.songs.len(),
        "duration": 0,
        "year": al.year,
        "genre": al.genre,
    });
    if persist.starred_albums.contains(&al.id) {
        v["starred"] = json!(now_secs());
    }
    if with_songs {
        v["song"] = Value::Array(
            al.songs
                .iter()
                .map(|&i| song_json(&lib.songs[i], persist))
                .collect(),
        );
    }
    v
}

fn playlist_json(pl: &Playlist, lib: &Library, persist: &Persist, with_entry: bool) -> Value {
    let mut v = json!({
        "id": pl.id,
        "name": pl.name,
        "comment": pl.comment,
        "owner": "admin",
        "public": false,
        "songCount": pl.song_ids.len(),
        "duration": 0,
        "created": pl.created,
        "changed": pl.changed,
        "coverArt": pl.song_ids.first().cloned().unwrap_or_default(),
    });
    if with_entry {
        let by_id: HashMap<&str, &Song> =
            lib.songs.iter().map(|s| (s.id.as_str(), s)).collect();
        v["entry"] = Value::Array(
            pl.song_ids
                .iter()
                .filter_map(|id| by_id.get(id.as_str()))
                .map(|s| song_json(s, persist))
                .collect(),
        );
    }
    v
}

fn audio_mime(ext: &str) -> &'static str {
    match ext {
        "mp3" | "mp2" => "audio/mpeg",
        "flac" => "audio/flac",
        "ogg" | "oga" | "ogx" | "spx" => "audio/ogg",
        "opus" => "audio/opus",
        "m4a" | "m4b" | "m4p" | "aac" => "audio/mp4",
        "wav" | "wave" => "audio/wav",
        "aif" | "aiff" | "aifc" => "audio/aiff",
        "wma" => "audio/x-ms-wma",
        "webm" => "audio/webm",
        "3gp" => "audio/3gpp",
        "amr" => "audio/amr",
        _ => "application/octet-stream",
    }
}

// ---------- 인증 ----------
// 클라이언트(servers.rs)는 토큰(t=md5(비밀번호+salt), s=salt)을 먼저 쓰고
// 거부되면 p=비밀번호, p=enc:<hex> 순으로 다시 시도한다. cover.js는 p를 쓴다.
fn authorized(params: &Params, password: &str) -> bool {
    if password.is_empty() {
        return false;
    }
    if param(params, "u").unwrap_or("") != "admin" {
        return false;
    }
    if let (Some(t), Some(s)) = (param(params, "t"), param(params, "s")) {
        let expect = crate::servers::md5_hex(format!("{password}{s}").as_bytes());
        if t.eq_ignore_ascii_case(&expect) {
            return true;
        }
    }
    if let Some(p) = param(params, "p") {
        if p == password {
            return true;
        }
        if let Some(hex) = p.strip_prefix("enc:") {
            let bytes: Option<Vec<u8>> = (0..hex.len())
                .step_by(2)
                .map(|i| {
                    hex.get(i..i + 2)
                        .and_then(|h| u8::from_str_radix(h, 16).ok())
                })
                .collect();
            if let Some(bytes) = bytes {
                if bytes == password.as_bytes() {
                    return true;
                }
            }
        }
    }
    false
}

// ---------- 응답 ----------

fn envelope(extra: Value) -> Vec<u8> {
    let mut resp = json!({
        "status": "ok",
        "version": "1.16.1",
        "type": "BuffloPlayerEmbedded",
        "serverVersion": env!("CARGO_PKG_VERSION"),
        "openSubsonic": true,
    });
    if let (Some(obj), Value::Object(extra)) = (resp.as_object_mut(), extra) {
        obj.extend(extra);
    }
    json!({ "subsonic-response": resp }).to_string().into_bytes()
}

fn error_body(code: i64, message: &str) -> Vec<u8> {
    json!({
        "subsonic-response": {
            "status": "failed",
            "version": "1.16.1",
            "type": "BuffloPlayerEmbedded",
            "serverVersion": env!("CARGO_PKG_VERSION"),
            "openSubsonic": true,
            "error": { "code": code, "message": message }
        }
    })
    .to_string()
    .into_bytes()
}

fn write_response(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
    extra_headers: &[(String, String)],
    head_only: bool,
) {
    let mut head = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: private, max-age=3600\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    if !head_only {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn write_json(stream: &mut TcpStream, body: Vec<u8>, head_only: bool) {
    write_response(stream, 200, "OK", "application/json; charset=utf-8", &body, &[], head_only);
}

// ---------- 엔드포인트 ----------

fn rescan(shared: &Arc<Shared>) {
    if shared.scanning.swap(true, Ordering::SeqCst) {
        return;
    }
    let root = shared
        .lib
        .read()
        .map(|l| l.root.clone())
        .unwrap_or_default();
    let lib = build_library(&root);
    if let Ok(mut slot) = shared.lib.write() {
        *slot = lib;
    }
    shared.scanning.store(false, Ordering::SeqCst);
}

fn handle_api(
    shared: &Arc<Shared>,
    method: &str,
    params: &Params,
    range: Option<&str>,
    head_only: bool,
    stream: &mut TcpStream,
) {
    if !authorized(params, &shared.password) {
        write_json(stream, error_body(40, "Wrong username or password"), head_only);
        return;
    }
    match method {
        "stream" => handle_stream(shared, params, range, head_only, stream),
        "getCoverArt" => handle_cover(shared, params, head_only, stream),
        _ => {
            let body = dispatch_json(shared, method, params);
            write_json(stream, body, head_only);
        }
    }
}

fn dispatch_json(shared: &Arc<Shared>, method: &str, params: &Params) -> Vec<u8> {
    let lib = match shared.lib.read() {
        Ok(l) => l,
        Err(_) => return error_body(0, "library lock poisoned"),
    };
    // persist를 바꾸는 메서드는 아래에서 따로 잠근다. 읽기용 스냅샷 대신
    // 필요한 곳에서만 잠가서 교착을 피한다.
    match method {
        "ping" => envelope(json!({})),
        "search3" => {
            let q = param(params, "query").unwrap_or("").trim().to_lowercase();
            let matches = |s: &Song| {
                q.is_empty()
                    || q == "*"
                    || s.track.title.to_lowercase().contains(&q)
                    || artist_name(&s.track).to_lowercase().contains(&q)
                    || album_name(&s.track).to_lowercase().contains(&q)
                    || s.track.genre.to_lowercase().contains(&q)
            };
            let song_count = param_usize(params, "songCount", 20).min(5000);
            let song_offset = param_usize(params, "songOffset", 0);
            let album_count = param_usize(params, "albumCount", 20).min(5000);
            let album_offset = param_usize(params, "albumOffset", 0);
            let artist_count = param_usize(params, "artistCount", 20).min(5000);
            let artist_offset = param_usize(params, "artistOffset", 0);
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            let songs: Vec<Value> = lib
                .songs
                .iter()
                .filter(|s| matches(s))
                .skip(song_offset)
                .take(song_count)
                .map(|s| song_json(s, &persist))
                .collect();
            let mut als = albums(&lib);
            als.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            let album_list: Vec<Value> = als
                .iter()
                .filter(|al| {
                    q.is_empty()
                        || q == "*"
                        || al.name.to_lowercase().contains(&q)
                        || al.artist.to_lowercase().contains(&q)
                })
                .skip(album_offset)
                .take(album_count)
                .map(|al| album_json(&lib, al, &persist, false))
                .collect();
            let mut artist_map: HashMap<String, (String, HashSet<String>, String)> = HashMap::new();
            for s in &lib.songs {
                let e = artist_map
                    .entry(s.artist_id.clone())
                    .or_insert_with(|| (artist_name(&s.track), HashSet::new(), s.id.clone()));
                e.1.insert(s.album_id.clone());
            }
            let mut artists: Vec<Value> = artist_map
                .iter()
                .filter(|(_, (name, _, _))| {
                    q.is_empty() || q == "*" || name.to_lowercase().contains(&q)
                })
                .map(|(id, (name, album_ids, cover))| {
                    json!({ "id": id, "name": name, "albumCount": album_ids.len(), "coverArt": cover })
                })
                .collect();
            artists.sort_by(|a, b| {
                a["name"].as_str().unwrap_or("").to_lowercase()
                    .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
            });
            let artists: Vec<Value> = artists
                .into_iter()
                .skip(artist_offset)
                .take(artist_count)
                .collect();
            envelope(json!({
                "searchResult3": { "artist": artists, "album": album_list, "song": songs }
            }))
        }
        "getAlbumList2" => {
            let kind = param(params, "type").unwrap_or("alphabeticalByName");
            let size = param_usize(params, "size", 10).min(500);
            let offset = param_usize(params, "offset", 0);
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            let mut als = albums(&lib);
            match kind {
                "alphabeticalByArtist" => als.sort_by(|a, b| {
                    a.artist.to_lowercase().cmp(&b.artist.to_lowercase())
                        .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                }),
                "byGenre" => {
                    let g = param(params, "genre").unwrap_or("").to_lowercase();
                    als.retain(|al| al.genre.to_lowercase().contains(&g));
                    als.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
                }
                "byYear" => {
                    let from: i64 = param(params, "fromYear").and_then(|v| v.parse().ok()).unwrap_or(0);
                    let to: i64 = param(params, "toYear").and_then(|v| v.parse().ok()).unwrap_or(i64::MAX);
                    let (lo, hi) = if from <= to { (from, to) } else { (to, from) };
                    als.retain(|al| al.year >= lo && al.year <= hi);
                    als.sort_by(|a, b| a.year.cmp(&b.year));
                }
                "frequent" => {
                    let count_of = |al: &AlbumAgg| -> u64 {
                        al.songs
                            .iter()
                            .map(|&i| persist.play_counts.get(&lib.songs[i].id).copied().unwrap_or(0))
                            .sum()
                    };
                    als.sort_by(|a, b| count_of(b).cmp(&count_of(a)));
                }
                "starred" => {
                    als.retain(|al| persist.starred_albums.contains(&al.id));
                    als.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
                }
                // newest/recent/random 등은 이름순으로 대신한다 (클라이언트는 alphabeticalByName만 쓴다)
                _ => als.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase())),
            }
            let list: Vec<Value> = als
                .iter()
                .skip(offset)
                .take(size)
                .map(|al| album_json(&lib, al, &persist, false))
                .collect();
            envelope(json!({ "albumList2": { "album": list } }))
        }
        "getAlbum" => {
            let id = param(params, "id").unwrap_or("");
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            match albums(&lib).iter().find(|al| al.id == id) {
                Some(al) => envelope(json!({ "album": album_json(&lib, al, &persist, true) })),
                None => error_body(70, "Album not found"),
            }
        }
        "getPlaylists" => {
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            let list: Vec<Value> = persist
                .playlists
                .iter()
                .map(|pl| playlist_json(pl, &lib, &persist, false))
                .collect();
            envelope(json!({ "playlists": { "playlist": list } }))
        }
        "getPlaylist" => {
            let id = param(params, "id").unwrap_or("");
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            match persist.playlists.iter().find(|pl| pl.id == id) {
                Some(pl) => envelope(json!({ "playlist": playlist_json(pl, &lib, &persist, true) })),
                None => error_body(70, "Playlist not found"),
            }
        }
        "createPlaylist" => {
            let name = param(params, "name").unwrap_or("").trim().to_string();
            if name.is_empty() {
                return error_body(10, "Required parameter is missing: name");
            }
            let song_ids: Vec<String> = param_all(params, "songId")
                .into_iter()
                .map(|s| s.to_string())
                .collect();
            let pl = {
                let mut persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
                persist.next_playlist += 1;
                let pl = Playlist {
                    id: stable_id("pl", &format!("{}-{}", now_secs(), persist.next_playlist)),
                    name,
                    comment: String::new(),
                    song_ids,
                    created: now_secs(),
                    changed: now_secs(),
                };
                persist.playlists.push(pl.clone());
                pl
            };
            save_persist(shared);
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            envelope(json!({ "playlist": playlist_json(&pl, &lib, &persist, true) }))
        }
        "updatePlaylist" => {
            let id = param(params, "playlistId").unwrap_or("").to_string();
            let adds: Vec<String> = param_all(params, "songIdToAdd")
                .into_iter()
                .map(|s| s.to_string())
                .collect();
            let mut removes: Vec<usize> = param_all(params, "songIndexToRemove")
                .into_iter()
                .filter_map(|s| s.trim().parse::<usize>().ok())
                .collect();
            removes.sort_unstable_by(|a, b| b.cmp(a));
            removes.dedup();
            let found = {
                let mut persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
                match persist.playlists.iter_mut().find(|pl| pl.id == id) {
                    Some(pl) => {
                        if let Some(name) = param(params, "name") {
                            if !name.trim().is_empty() {
                                pl.name = name.trim().to_string();
                            }
                        }
                        if let Some(comment) = param(params, "comment") {
                            pl.comment = comment.to_string();
                        }
                        for idx in removes {
                            if idx < pl.song_ids.len() {
                                pl.song_ids.remove(idx);
                            }
                        }
                        pl.song_ids.extend(adds);
                        pl.changed = now_secs();
                        true
                    }
                    None => false,
                }
            };
            if !found {
                return error_body(70, "Playlist not found");
            }
            save_persist(shared);
            envelope(json!({}))
        }
        "deletePlaylist" => {
            let id = param(params, "id").unwrap_or("");
            let before = {
                let mut persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
                let before = persist.playlists.len();
                persist.playlists.retain(|pl| pl.id != id);
                before
            };
            let after = shared
                .persist
                .lock()
                .map(|p| p.playlists.len())
                .unwrap_or(before);
            if after == before {
                return error_body(70, "Playlist not found");
            }
            save_persist(shared);
            envelope(json!({}))
        }
        "getGenres" => {
            let mut song_count: HashMap<String, usize> = HashMap::new();
            let mut album_ids: HashMap<String, HashSet<String>> = HashMap::new();
            for s in &lib.songs {
                for g in s.track.genre.split([';', ',']) {
                    let g = g.trim();
                    if g.is_empty() {
                        continue;
                    }
                    *song_count.entry(g.to_string()).or_default() += 1;
                    album_ids
                        .entry(g.to_string())
                        .or_default()
                        .insert(s.album_id.clone());
                }
            }
            let mut list: Vec<Value> = song_count
                .iter()
                .map(|(g, n)| {
                    json!({
                        "value": g,
                        "songCount": n,
                        "albumCount": album_ids.get(g).map(|s| s.len()).unwrap_or(0),
                    })
                })
                .collect();
            list.sort_by(|a, b| {
                a["value"].as_str().unwrap_or("").to_lowercase()
                    .cmp(&b["value"].as_str().unwrap_or("").to_lowercase())
            });
            envelope(json!({ "genres": { "genre": list } }))
        }
        "getSongsByGenre" => {
            let genre = param(params, "genre").unwrap_or("").to_lowercase();
            let count = param_usize(params, "count", 10).min(5000);
            let offset = param_usize(params, "offset", 0);
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            let songs: Vec<Value> = lib
                .songs
                .iter()
                .filter(|s| {
                    s.track
                        .genre
                        .split([';', ','])
                        .any(|g| g.trim().to_lowercase() == genre)
                })
                .skip(offset)
                .take(count)
                .map(|s| song_json(s, &persist))
                .collect();
            envelope(json!({ "songsByGenre": { "song": songs } }))
        }
        "getMusicFolders" => {
            let name = lib
                .root
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| lib.root.to_string_lossy().into_owned());
            envelope(json!({
                "musicFolders": { "musicFolder": [ { "id": "1", "name": name } ] }
            }))
        }
        "getMusicDirectory" => {
            let id = param(params, "id").unwrap_or("1");
            let Some(dir) = lib.dirs.get(id).cloned() else {
                return error_body(70, "Directory not found");
            };
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            let mut children: Vec<Value> = Vec::new();
            let mut subdirs: Vec<(&String, &PathBuf)> = lib
                .dirs
                .iter()
                .filter(|(_, p)| p.parent() == Some(dir.as_path()) && **p != dir)
                .collect();
            subdirs.sort_by(|a, b| a.1.cmp(b.1));
            for (did, path) in subdirs {
                let name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                children.push(json!({
                    "id": did, "parent": id, "isDir": true,
                    "title": name, "name": name,
                }));
            }
            for s in lib
                .songs
                .iter()
                .filter(|s| Path::new(&s.track.path).parent() == Some(dir.as_path()))
            {
                children.push(song_json(s, &persist));
            }
            let name = dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| dir.to_string_lossy().into_owned());
            envelope(json!({
                "directory": { "id": id, "name": name, "child": children }
            }))
        }
        "getScanStatus" => envelope(json!({
            "scanStatus": {
                "scanning": shared.scanning.load(Ordering::SeqCst),
                "count": lib.songs.len(),
            }
        })),
        "startScan" => {
            drop(lib);
            let shared2 = shared.clone();
            std::thread::spawn(move || rescan(&shared2));
            envelope(json!({
                "scanStatus": { "scanning": true, "count": 0 }
            }))
        }
        "getUser" => {
            let username = param(params, "username").unwrap_or("admin");
            envelope(json!({
                "user": {
                    "username": username,
                    "adminRole": true,
                    "settingsRole": true,
                    "downloadRole": true,
                    "uploadRole": false,
                    "playlistRole": true,
                    "coverArtRole": true,
                    "commentRole": true,
                    "podcastRole": false,
                    "streamRole": true,
                    "jukeboxRole": false,
                    "shareRole": false,
                    "folder": [1],
                }
            }))
        }
        "getStarred2" => {
            let persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
            let songs: Vec<Value> = lib
                .songs
                .iter()
                .filter(|s| persist.starred_songs.contains(&s.id))
                .map(|s| song_json(s, &persist))
                .collect();
            let album_list: Vec<Value> = albums(&lib)
                .iter()
                .filter(|al| persist.starred_albums.contains(&al.id))
                .map(|al| album_json(&lib, al, &persist, false))
                .collect();
            let mut artist_map: HashMap<String, (String, HashSet<String>, String)> = HashMap::new();
            for s in &lib.songs {
                let e = artist_map
                    .entry(s.artist_id.clone())
                    .or_insert_with(|| (artist_name(&s.track), HashSet::new(), s.id.clone()));
                e.1.insert(s.album_id.clone());
            }
            let artists: Vec<Value> = artist_map
                .iter()
                .filter(|(id, _)| persist.starred_artists.contains(*id))
                .map(|(id, (name, album_ids, cover))| {
                    json!({ "id": id, "name": name, "albumCount": album_ids.len(), "coverArt": cover, "starred": now_secs() })
                })
                .collect();
            envelope(json!({
                "starred2": { "artist": artists, "album": album_list, "song": songs }
            }))
        }
        "star" | "unstar" => {
            let on = method == "star";
            {
                let mut persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
                for id in param_all(params, "id") {
                    if on {
                        persist.starred_songs.insert(id.to_string());
                    } else {
                        persist.starred_songs.remove(id);
                    }
                }
                for id in param_all(params, "albumId") {
                    if on {
                        persist.starred_albums.insert(id.to_string());
                    } else {
                        persist.starred_albums.remove(id);
                    }
                }
                for id in param_all(params, "artistId") {
                    if on {
                        persist.starred_artists.insert(id.to_string());
                    } else {
                        persist.starred_artists.remove(id);
                    }
                }
            }
            save_persist(shared);
            envelope(json!({}))
        }
        "scrobble" => {
            let submission = param(params, "submission").unwrap_or("true") != "false";
            if submission {
                {
                    let mut persist = shared.persist.lock().unwrap_or_else(|e| e.into_inner());
                    for id in param_all(params, "id") {
                        *persist.play_counts.entry(id.to_string()).or_default() += 1;
                    }
                }
                save_persist(shared);
            }
            envelope(json!({}))
        }
        _ => error_body(0, &format!("지원하지 않는 메서드: {method}")),
    }
}

fn find_song<'a>(lib: &'a Library, id: &str) -> Option<&'a Song> {
    lib.songs.iter().find(|s| s.id == id)
}

fn handle_stream(
    shared: &Arc<Shared>,
    params: &Params,
    range: Option<&str>,
    head_only: bool,
    stream: &mut TcpStream,
) {
    let id = param(params, "id").unwrap_or("");
    let path = {
        let lib = match shared.lib.read() {
            Ok(l) => l,
            Err(_) => {
                write_json(stream, error_body(0, "library lock poisoned"), head_only);
                return;
            }
        };
        match find_song(&lib, id) {
            Some(s) => PathBuf::from(&s.track.path),
            None => {
                write_json(stream, error_body(70, "Song not found"), head_only);
                return;
            }
        }
    };
    let mut file = match std::fs::File::open(&path) {
        Ok(f) => f,
        Err(e) => {
            write_json(stream, error_body(0, &format!("파일을 열 수 없어요: {e}")), head_only);
            return;
        }
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (start, end, partial) = match range.and_then(|r| parse_range(r, len)) {
        Some(Some((s, e))) => (s, e, true),
        Some(None) => {
            // 범위 밖 요청
            let body = error_body(0, "Range not satisfiable");
            write_response(
                stream,
                416,
                "Range Not Satisfiable",
                "application/json; charset=utf-8",
                &body,
                &[("Content-Range".into(), format!("bytes */{len}"))],
                head_only,
            );
            return;
        }
        None => (0, len.saturating_sub(1), false),
    };
    let count = if len == 0 { 0 } else { end - start + 1 };
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n",
        if partial { 206 } else { 200 },
        if partial { "Partial Content" } else { "OK" },
        audio_mime(&ext),
        count
    );
    if partial {
        head.push_str(&format!("Content-Range: bytes {start}-{end}/{len}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    if head_only || count == 0 {
        let _ = stream.flush();
        return;
    }
    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }
    let mut remaining = count;
    let mut buf = vec![0u8; 64 * 1024];
    while remaining > 0 {
        let want = remaining.min(buf.len() as u64) as usize;
        match file.read(&mut buf[..want]) {
            Ok(0) => break,
            Ok(n) => {
                if stream.write_all(&buf[..n]).is_err() {
                    break; // 재생 중단·탐색으로 연결이 끊긴 경우
                }
                remaining -= n as u64;
            }
            Err(_) => break,
        }
    }
    let _ = stream.flush();
}

/// "bytes=start-end" / "bytes=start-" / "bytes=-suffix"
/// Some(Some((start,end))) 정상, Some(None) 범위 밖, None Range 아님
fn parse_range(header: &str, len: u64) -> Option<Option<(u64, u64)>> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let spec = spec.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if len == 0 {
        return Some(None);
    }
    if a.trim().is_empty() {
        let suffix: u64 = b.trim().parse().ok()?;
        if suffix == 0 {
            return Some(None);
        }
        let start = len.saturating_sub(suffix);
        return Some(Some((start, len - 1)));
    }
    let start: u64 = a.trim().parse().ok()?;
    if start >= len {
        return Some(None);
    }
    let end: u64 = if b.trim().is_empty() {
        len - 1
    } else {
        b.trim().parse::<u64>().ok()?.min(len - 1)
    };
    if end < start {
        return Some(None);
    }
    Some(Some((start, end)))
}

fn handle_cover(
    shared: &Arc<Shared>,
    params: &Params,
    head_only: bool,
    stream: &mut TcpStream,
) {
    let id = param(params, "id").unwrap_or("");
    let path = {
        let lib = match shared.lib.read() {
            Ok(l) => l,
            Err(_) => {
                write_json(stream, error_body(0, "library lock poisoned"), head_only);
                return;
            }
        };
        // 곡 id, 앨범 id, 아티스트 id 모두 받는다 (cover.js가 coverArt||albumId||trackId로 보낸다)
        lib.songs
            .iter()
            .find(|s| s.id == id || s.album_id == id || s.artist_id == id)
            .map(|s| PathBuf::from(&s.track.path))
    };
    let img = path.as_deref().and_then(crate::cover_bytes);
    match img {
        Some(bytes) => {
            let mime = crate::img_mime(&bytes).unwrap_or("image/jpeg");
            write_response(stream, 200, "OK", mime, &bytes, &[], head_only);
        }
        None => write_json(stream, error_body(70, "Cover art not found"), head_only),
    }
}

// ---------- HTTP 서버 ----------

fn handle_conn(shared: Arc<Shared>, mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(60)));
    let mut reader = match stream.try_clone() {
        Ok(s) => BufReader::with_capacity(16 * 1024, s),
        Err(_) => return,
    };
    let mut request_line = String::new();
    // updatePlaylist에 곡 100개 id가 실리므로 요청줄 상한을 넉넉히 둔다
    if reader.read_line(&mut request_line).is_err() || request_line.len() > 1_000_000 {
        return;
    }
    let mut parts = request_line.split_whitespace();
    let http_method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();
    let mut range: Option<String> = None;
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                let line = line.trim_end();
                if line.is_empty() {
                    break;
                }
                if let Some((k, v)) = line.split_once(':') {
                    if k.trim().eq_ignore_ascii_case("range") {
                        range = Some(v.trim().to_string());
                    }
                }
            }
            Err(_) => return,
        }
    }
    let head_only = http_method.eq_ignore_ascii_case("HEAD");
    if !http_method.eq_ignore_ascii_case("GET") && !head_only {
        write_json(&mut stream, error_body(0, "GET만 지원해요"), false);
        return;
    }
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target.clone(), String::new()),
    };
    // /rest/<method>.view 와 /rest/<method> 둘 다 받는다
    let method = path
        .strip_prefix("/rest/")
        .map(|m| m.strip_suffix(".view").unwrap_or(m).to_string());
    match method {
        Some(method) if !method.is_empty() && !method.contains('/') => {
            let params = parse_query(&query);
            handle_api(&shared, &method, &params, range.as_deref(), head_only, &mut stream);
        }
        _ => write_json(&mut stream, error_body(0, "알 수 없는 주소예요"), head_only),
    }
}

fn start_server(
    folder: &Path,
    data_dir: &Path,
    password: &str,
    port: u16,
    scan_async: bool,
) -> Result<(Arc<Shared>, Arc<AtomicBool>, u16), String> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("내장 서버 포트 {port}를 열 수 없어요: {e}"))?;
    let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("내장 서버 설정 실패: {e}"))?;
    let persist_path = data_dir.join("embedded-state.json");
    // 실제 앱에서는 빈 라이브러리로 먼저 열고 스캔은 뒤에서 한다.
    // 곡이 많은 폴더를 시작 명령 안에서 다 읽으면 화면이 멈추기 때문이다.
    let initial = if scan_async {
        Library {
            root: folder.to_path_buf(),
            songs: Vec::new(),
            dirs: HashMap::from([("1".to_string(), folder.to_path_buf())]),
        }
    } else {
        build_library(folder)
    };
    let shared = Arc::new(Shared {
        lib: RwLock::new(initial),
        persist: Mutex::new(load_persist(&persist_path)),
        persist_path,
        password: password.to_string(),
        scanning: AtomicBool::new(false),
    });
    if scan_async {
        let shared_scan = shared.clone();
        std::thread::spawn(move || rescan(&shared_scan));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let shared2 = shared.clone();
    std::thread::spawn(move || {
        while !stop2.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let shared3 = shared2.clone();
                    std::thread::spawn(move || handle_conn(shared3, stream));
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                Err(_) => std::thread::sleep(std::time::Duration::from_millis(100)),
            }
        }
    });
    Ok((shared, stop, actual_port))
}

/// Android 내장 서버 시작. 이미 켜져 있으면 폴더만 바꿔 다시 스캔한다.
pub fn start(folder: &str, data_dir: &Path, password: &str) -> Result<(), String> {
    let folder_path = PathBuf::from(folder.trim());
    if !folder_path.is_dir() {
        return Err(format!("음악 폴더를 찾을 수 없어요: {}", folder_path.display()));
    }
    let mut slot = SERVER.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = slot.as_ref() {
        // 이미 실행 중: 폴더가 바뀌었으면 루트만 바꾸고 뒤에서 다시 스캔
        let same = handle
            .shared
            .lib
            .read()
            .map(|l| l.root == folder_path)
            .unwrap_or(false);
        if !same {
            if let Ok(mut l) = handle.shared.lib.write() {
                *l = Library {
                    root: folder_path.clone(),
                    songs: Vec::new(),
                    dirs: HashMap::from([("1".to_string(), folder_path.clone())]),
                };
            }
            let shared_scan = handle.shared.clone();
            std::thread::spawn(move || rescan(&shared_scan));
        }
        return Ok(());
    }
    let (shared, stop, _) = start_server(&folder_path, data_dir, password, PORT, true)?;
    *slot = Some(ServerHandle { stop, shared });
    Ok(())
}

pub fn stop() {
    let mut slot = SERVER.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = slot.take() {
        handle.stop.store(true, Ordering::SeqCst);
    }
}

pub fn running() -> bool {
    SERVER
        .lock()
        .map(|slot| slot.is_some())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "buffloplayer-embedded-test-{}-{}",
            std::process::id(),
            tag
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn http(port: u16, target: &str, range: Option<&str>) -> (u16, String, Vec<u8>) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let mut req = format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n");
        if let Some(r) = range {
            req.push_str(&format!("Range: {r}\r\n"));
        }
        req.push_str("Connection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).unwrap();
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).unwrap();
        let split = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("header end");
        let head = String::from_utf8_lossy(&raw[..split]).into_owned();
        let code: u16 = head
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        (code, head, raw[split + 4..].to_vec())
    }

    fn api(port: u16, method: &str, extra: &str) -> Value {
        let target = format!(
            "/rest/{method}.view?u=admin&p=secret&v=1.16.1&c=BuffloPlayer&f=json{extra}"
        );
        let (code, _, body) = http(port, &target, None);
        assert_eq!(code, 200, "{method}");
        let v: Value = serde_json::from_slice(&body).unwrap();
        v["subsonic-response"].clone()
    }

    #[test]
    fn embedded_server_endpoints() {
        let music = temp_dir("music");
        let data = temp_dir("data");
        let album_dir = music.join("Artist A - Album One");
        std::fs::create_dir_all(&album_dir).unwrap();
        std::fs::write(album_dir.join("01 - Artist A - First Song.mp3"), vec![7u8; 1000]).unwrap();
        std::fs::write(album_dir.join("02 - Artist A - Second Song.mp3"), vec![9u8; 500]).unwrap();
        std::fs::write(music.join("loose.mp3"), vec![3u8; 100]).unwrap();

        let (_shared, stop, port) = start_server(&music, &data, "secret", 0, false).unwrap();

        // 인증: 비밀번호 / 토큰 / enc: / 틀린 비밀번호
        assert_eq!(api(port, "ping", "")["status"], "ok");
        let salt = "abc123";
        let token = crate::servers::md5_hex(format!("secret{salt}").as_bytes());
        let (code, _, body) = http(
            port,
            &format!("/rest/ping.view?u=admin&t={token}&s={salt}&v=1.16.1&c=BuffloPlayer&f=json"),
            None,
        );
        assert_eq!(code, 200);
        assert!(String::from_utf8_lossy(&body).contains("\"ok\""));
        let enc: String = "secret".bytes().map(|b| format!("{b:02x}")).collect();
        let (_, _, body) = http(
            port,
            &format!("/rest/ping.view?u=admin&p=enc:{enc}&v=1.16.1&c=BuffloPlayer&f=json"),
            None,
        );
        assert!(String::from_utf8_lossy(&body).contains("\"ok\""));
        let (_, _, body) = http(
            port,
            "/rest/ping.view?u=admin&p=wrong&v=1.16.1&c=BuffloPlayer&f=json",
            None,
        );
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["subsonic-response"]["error"]["code"], 40);

        // 라이브러리: search3 빈 검색 페이징
        let r = api(port, "search3", "&query=&songCount=2&songOffset=0&albumCount=0&artistCount=0");
        assert_eq!(r["searchResult3"]["song"].as_array().unwrap().len(), 2);
        let r = api(port, "search3", "&query=&songCount=500&songOffset=0&albumCount=0&artistCount=0");
        let songs = r["searchResult3"]["song"].as_array().unwrap().clone();
        assert_eq!(songs.len(), 3);
        let song_id = songs[0]["id"].as_str().unwrap().to_string();
        assert!(!songs[0]["coverArt"].as_str().unwrap().is_empty());
        assert!(!songs[0]["albumId"].as_str().unwrap().is_empty());

        // 앨범
        let r = api(port, "getAlbumList2", "&type=alphabeticalByName&size=500&offset=0");
        let album_id = r["albumList2"]["album"][0]["id"].as_str().unwrap().to_string();
        let r = api(port, "getAlbum", &format!("&id={album_id}"));
        assert!(!r["album"]["song"].as_array().unwrap().is_empty());

        // 장르/폴더/사용자/스캔 상태
        assert_eq!(api(port, "getGenres", "")["status"], "ok");
        let r = api(port, "getMusicFolders", "");
        assert_eq!(r["musicFolders"]["musicFolder"][0]["id"], "1");
        let r = api(port, "getMusicDirectory", "&id=1");
        assert!(!r["directory"]["child"].as_array().unwrap().is_empty());
        assert_eq!(api(port, "getUser", "&username=admin")["user"]["adminRole"], true);
        assert_eq!(api(port, "getScanStatus", "")["scanStatus"]["count"], 3);

        // 플레이리스트 생성 → 곡 추가 → 조회 → 이름 변경 → 삭제
        let r = api(port, "createPlaylist", "&name=TestList");
        let pl_id = r["playlist"]["id"].as_str().unwrap().to_string();
        assert_eq!(
            api(port, "updatePlaylist", &format!("&playlistId={pl_id}&songIdToAdd={song_id}"))["status"],
            "ok"
        );
        let r = api(port, "getPlaylist", &format!("&id={pl_id}"));
        assert_eq!(r["playlist"]["entry"].as_array().unwrap().len(), 1);
        let r = api(port, "getPlaylists", "");
        assert_eq!(r["playlists"]["playlist"].as_array().unwrap().len(), 1);
        assert_eq!(
            api(port, "updatePlaylist", &format!("&playlistId={pl_id}&name=Renamed"))["status"],
            "ok"
        );
        assert_eq!(
            api(port, "updatePlaylist", &format!("&playlistId={pl_id}&songIndexToRemove=0"))["status"],
            "ok"
        );
        let r = api(port, "getPlaylist", &format!("&id={pl_id}"));
        assert_eq!(r["playlist"]["entry"].as_array().unwrap().len(), 0);
        assert_eq!(api(port, "deletePlaylist", &format!("&id={pl_id}"))["status"], "ok");

        // 즐겨찾기 + scrobble
        assert_eq!(api(port, "star", &format!("&id={song_id}"))["status"], "ok");
        let r = api(port, "getStarred2", "");
        assert_eq!(r["starred2"]["song"].as_array().unwrap().len(), 1);
        assert_eq!(api(port, "unstar", &format!("&id={song_id}"))["status"], "ok");
        assert_eq!(
            api(port, "scrobble", &format!("&id={song_id}&submission=true"))["status"],
            "ok"
        );

        // stream 전체 + Range
        let (code, head, body) = http(
            port,
            &format!("/rest/stream.view?u=admin&p=secret&v=1.16.1&c=BuffloPlayer&id={song_id}"),
            None,
        );
        assert_eq!(code, 200);
        assert!(head.contains("Accept-Ranges: bytes"));
        assert!(!body.is_empty());
        let total = body.len();
        let (code, head, part) = http(
            port,
            &format!("/rest/stream.view?u=admin&p=secret&v=1.16.1&c=BuffloPlayer&id={song_id}"),
            Some("bytes=10-19"),
        );
        assert_eq!(code, 206);
        assert_eq!(part.len(), 10);
        assert!(head.contains(&format!("Content-Range: bytes 10-19/{total}")));
        let (code, _, _) = http(
            port,
            &format!("/rest/stream.view?u=admin&p=secret&v=1.16.1&c=BuffloPlayer&id={song_id}"),
            Some("bytes=999999-"),
        );
        assert_eq!(code, 416);

        // 표지 없음 → 오류 JSON (이미지 깨짐으로 처리됨)
        let r = api(port, "getCoverArt", &format!("&id={song_id}&size=300"));
        assert_eq!(r["status"], "failed");

        // startScan 후에도 곡 수 유지
        assert_eq!(api(port, "startScan", "")["status"], "ok");
        for _ in 0..50 {
            if api(port, "getScanStatus", "")["scanStatus"]["scanning"] == false {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert_eq!(api(port, "getScanStatus", "")["scanStatus"]["count"], 3);

        stop.store(true, Ordering::SeqCst);
        let _ = std::fs::remove_dir_all(&music);
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some(Some((0, 99))));
        assert_eq!(parse_range("bytes=100-", 1000), Some(Some((100, 999))));
        assert_eq!(parse_range("bytes=-50", 1000), Some(Some((950, 999))));
        assert_eq!(parse_range("bytes=0-99999", 1000), Some(Some((0, 999))));
        assert_eq!(parse_range("bytes=1000-", 1000), Some(None));
        assert_eq!(parse_range("items=0-1", 1000), None);
    }

    #[test]
    fn stable_ids() {
        assert_eq!(stable_id("s", "/sdcard/Music/a.mp3"), stable_id("s", "/sdcard/Music/a.mp3"));
        assert_ne!(stable_id("s", "/sdcard/Music/a.mp3"), stable_id("s", "/sdcard/Music/b.mp3"));
    }
}

pub fn scanning() -> bool {
    SERVER
        .lock()
        .map(|slot| {
            slot.as_ref()
                .map(|h| h.shared.scanning.load(Ordering::SeqCst))
                .unwrap_or(false)
        })
        .unwrap_or(false)
}

/// 첫 스캔이 끝날 때까지 기다린다 (라이브러리를 바로 불러오기 위해).
/// 시간 안에 안 끝나면 false — 서버는 계속 스캔하고, 목록은 나중에 다시 불러오면 된다.
pub fn wait_ready(timeout: std::time::Duration) -> bool {
    let start = std::time::Instant::now();
    // 스캔 스레드가 scanning을 켜기 전 틈을 피하려고 잠깐 기다렸다 본다
    std::thread::sleep(std::time::Duration::from_millis(100));
    while scanning() {
        if start.elapsed() > timeout {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    true
}
