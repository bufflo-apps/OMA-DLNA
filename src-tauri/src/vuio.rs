// VuIO (DLNA/UPnP media server, MIT OR Apache-2.0) sidecar + DLNA player
// Source: https://github.com/vuiodev/vuio  Release: https://github.com/vuiodev/vuio/releases/tag/v0.0.54
// OMA-DLNA v6 병합 복구: BuffloSonic v21 복사본(v5)의 옛 vuio.rs(324줄)를
// BuffloMusic v40 vuio.rs(877줄, 고친 내장 VuIO 전체)로 되돌리고, OMA-DLNA
// v4의 적응(서버 이름 OMA-DLNA VuIO, 격리 데이터 폴더
// ~/.local/share/omadlna/vuio, OMA-DLNA 리소스 경로, embedded_server_info)과
// v4에서 새로 고친 것(SSDP 3종 ST·반복·멀티캐스트 loop/TTL, 수동 주소
// 호스트:포트 연결 dlna_connect_manual, 서버 Search dlna_search)을 합쳤다.
// 수동 주소 후보와 Search SOAP은 v4 코어 크레이트(omadlna-core)를 쓴다.
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpStream, UdpSocket};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

static CHILD: Mutex<Option<Child>> = Mutex::new(None);
const PORT: u16 = 8080;
const WEB_PORT: u16 = 8090;
// 8080이 다른 프로그램(또는 예전 VuIO 잔류 프로세스)에 잡혀 있으면 VuIO는
// "Address in use"로 즉시 종료한다. 그래서 비어 있는 포트를 골라 쓴다.
static ACTUAL_PORT: Mutex<u16> = Mutex::new(PORT);
// v0.14.0: 지금 내장 VuIO가 서빙 중인 미디어 폴더. 폴더가 바뀌었는데 옛
// 서버가 그대로 떠 있으면 옛 폴더 곡까지 섞여 중복으로 보인다.
static CURRENT_FOLDER: Mutex<String> = Mutex::new(String::new());
fn port() -> u16 { *ACTUAL_PORT.lock().unwrap() }
fn pick_port() -> Option<u16> {
    for p in [8080u16, 8081, 8082, 9090, 9091, 8000, 8001] {
        if std::net::TcpListener::bind(("0.0.0.0", p)).is_ok() { return Some(p); }
    }
    None
}
fn strip_ansi(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for n in chars.by_ref() { if n.is_ascii_alphabetic() { break; } }
        } else { out.push(c); }
    }
    out
}
fn log_tail(path: &std::path::Path, lines: usize) -> String {
    let text = fs::read_to_string(path).unwrap_or_default();
    let clean = strip_ansi(&text);
    let all: Vec<&str> = clean.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = all.len().saturating_sub(lines);
    all[start..].join("\n")
}

fn data_dir() -> PathBuf {
    crate::home_dir().join(".local/share/omadlna/vuio")
}
fn find_binary() -> Option<PathBuf> {
    for var in ["OMADLNA_VUIO_BIN", "BUFFLO_VUIO_BIN"] {
        if let Ok(p) = std::env::var(var) {
            let p = PathBuf::from(p);
            if p.is_file() { return Some(p); }
        }
    }
    // AppImage: exe is $APPDIR/usr/bin/BuffloPlayer, Tauri resources live under
    // $APPDIR/usr/lib/BuffloPlayer/resources/ (older layouts: usr/resources/).
    let mut bases: Vec<PathBuf> = Vec::new();
    // cargo run / dev build: CARGO_MANIFEST_DIR is baked in at compile time and
    // points at src-tauri/ in the source tree, where vuio/vuio lives.
    // This works even when CARGO_TARGET_DIR is outside the source tree, so the
    // exe-ancestor walk below never reaches the project folder.
    bases.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    if let Some(parent) = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent() {
        bases.push(parent.to_path_buf());
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut d = Some(cwd);
        for _ in 0..6 { if let Some(x)=d { bases.push(x.clone()); d=x.parent().map(|p|p.to_path_buf()); } }
    }
    if let Ok(appdir) = std::env::var("APPDIR") { bases.push(PathBuf::from(appdir)); }
    if let Ok(exe) = std::env::current_exe() {
        let mut d = exe.parent().map(|p| p.to_path_buf());
        for _ in 0..6 { if let Some(x)=d { bases.push(x.clone()); d=x.parent().map(|p|p.to_path_buf()); } }
    }
    bases.push(PathBuf::from("."));
    let rels = [
        "vuio/vuio", "vuio",
        "resources/vuio/vuio", "resources/vuio",
        "lib/BuffloPlayer/resources/vuio/vuio", "lib/BuffloPlayer/resources/vuio",
        "lib/OMA-DLNA/resources/vuio/vuio", "lib/OMA-DLNA/resources/vuio",
        "lib/omadlna/resources/vuio/vuio", "lib/omadlna/resources/vuio",
        "usr/lib/OMA-DLNA/resources/vuio/vuio", "usr/lib/OMA-DLNA/resources/vuio",
        "usr/lib/omadlna/resources/vuio/vuio", "usr/lib/omadlna/resources/vuio",
        "lib/BuffloMusic/resources/vuio/vuio", "lib/BuffloMusic/resources/vuio",
        "usr/lib/BuffloMusic/resources/vuio/vuio", "usr/lib/BuffloMusic/resources/vuio",
        "usr/lib/BuffloPlayer/resources/vuio/vuio", "usr/lib/BuffloPlayer/resources/vuio",
        "usr/resources/vuio/vuio", "usr/bin/vuio",
        "src-tauri/vuio/vuio", "../src-tauri/vuio/vuio",
        "buffloplayer/src-tauri/vuio/vuio", "bufflomusic/src-tauri/vuio/vuio",
        "omadlna/src-tauri/vuio/vuio",
    ];
    for b in &bases { for r in rels { let p=b.join(r); if p.is_file() { return Some(p); } } }
    None
}
fn runnable_binary() -> Option<PathBuf> {
    // Copy out of the AppImage mount (may be noexec / vanish on exit) and chmod +x.
    let src = find_binary()?;
    let dst = data_dir().join("vuio-bin");
    let _ = fs::create_dir_all(data_dir());
    let need = match (fs::metadata(&src), fs::metadata(&dst)) {
        (Ok(a), Ok(b)) => a.len() != b.len(),
        _ => true,
    };
    if need && fs::copy(&src, &dst).is_err() { return Some(src); }
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(&dst, fs::Permissions::from_mode(0o755)); }
    if dst.is_file() { Some(dst) } else { Some(src) }
}
fn running() -> bool {
    let mut g = CHILD.lock().unwrap();
    match g.as_mut() {
        Some(c) => match c.try_wait() { Ok(None) => true, _ => { *g = None; false } },
        None => false,
    }
}

// v0.10.0: 예전 앱 창이 남긴 내장 VuIO가 8080·8081·8082…에 하나씩 쌓여
// DLNA 서버가 4개로 잡히고, 옛 DB(옛 폴더 곡)까지 같이 보이던 것을 정리한다.
// 우리 앱이 띄운 VuIO(cmdline에 "OMA-DLNA VuIO"/"BuffloMusic VuIO" 또는 vuio-bin)만 건드린다.
fn orphan_vuio_pids() -> Vec<u32> {
    let ports: Vec<String> = [8080u16, 8081, 8082, 9090, 9091, 8000, 8001, WEB_PORT]
        .iter().map(|p| format!("{p:04X}")).collect();
    let mut inodes: Vec<String> = Vec::new();
    for table in ["/proc/net/tcp", "/proc/net/tcp6"] {
        if let Ok(text) = fs::read_to_string(table) {
            for line in text.lines().skip(1) {
                let f: Vec<&str> = line.split_whitespace().collect();
                if f.len() > 9 && f[3] == "0A"
                    && f[1].rsplit(':').next().map(|x| ports.iter().any(|p| p == x)).unwrap_or(false) {
                    inodes.push(f[9].to_string());
                }
            }
        }
    }
    if inodes.is_empty() { return Vec::new(); }
    let own = std::process::id();
    let mut pids = Vec::new();
    if let Ok(entries) = fs::read_dir("/proc") {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(pid) = name.parse::<u32>() else { continue };
            if pid == own { continue; }
            let cmd = fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
            let cmd = String::from_utf8_lossy(&cmd).replace('\0', " ").to_lowercase();
            if !cmd.contains("bufflomusic vuio") && !cmd.contains("oma-dlna vuio") && !cmd.contains("vuio-bin") { continue; }
            if let Ok(fds) = fs::read_dir(format!("/proc/{pid}/fd")) {
                for fd in fds.flatten() {
                    if let Ok(target) = fs::read_link(fd.path()) {
                        let t = target.display().to_string();
                        if inodes.iter().any(|i| t == format!("socket:[{i}]")) {
                            pids.push(pid);
                            break;
                        }
                    }
                }
            }
        }
    }
    pids
}
fn stop_orphan_vuio() {
    let pids = orphan_vuio_pids();
    if pids.is_empty() { return; }
    for pid in &pids {
        let _ = Command::new("kill").arg("-TERM").arg(pid.to_string())
            .stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    std::thread::sleep(Duration::from_millis(400));
    for pid in orphan_vuio_pids() {
        let _ = Command::new("kill").arg("-KILL").arg(pid.to_string())
            .stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    std::thread::sleep(Duration::from_millis(200));
}

#[tauri::command]
pub fn vuio_status() -> String {
    serde_json::json!({
        "running": running(),
        "url": format!("http://127.0.0.1:{}", port()),
        "location": format!("http://127.0.0.1:{}/description.xml", port()),
        "port": port(),
        "webUrl": format!("http://127.0.0.1:{WEB_PORT}"),
        "folder": CURRENT_FOLDER.lock().unwrap().clone(),
        "binary": find_binary().map(|p| p.display().to_string()).unwrap_or_default(),
        "dataDir": data_dir().display().to_string(),
        "source": "https://github.com/vuiodev/vuio",
        "license": "MIT OR Apache-2.0",
        "version": "0.0.54"
    }).to_string()
}

/// True while our embedded VuIO child is alive (one-source rule:
/// connecting to an external server stops it - v4 connect_server).
pub fn is_running() -> bool { running() }

/// Stop the embedded server and any orphaned copy of ours.
pub fn stop_blocking() {
    {
        let mut g = CHILD.lock().unwrap();
        if let Some(mut c) = g.take() { let _ = c.kill(); let _ = c.wait(); }
    }
    stop_orphan_vuio();
}

/// The embedded server as a discovery row, even when SSDP multicast is
/// blocked (v4 embedded_server_info). None when not running.
pub fn embedded_server_info() -> Option<serde_json::Value> {
    if !running() { return None; }
    let p = port();
    let loc = format!("http://127.0.0.1:{p}/description.xml");
    let mut control = format!("http://127.0.0.1:{p}/control/ContentDirectory");
    let mut name = "OMA-DLNA VuIO (내장)".to_string();
    if let Ok(xml) = http_get(&loc) {
        let friendly = tag(&xml, "friendlyName");
        if !friendly.is_empty() { name = format!("{friendly} (내장)"); }
        for chunk in xml.split("<service>").skip(1) {
            if chunk.contains("ContentDirectory") {
                control = resolve(&loc, &tag(chunk, "controlURL"));
                break;
            }
        }
    }
    Some(serde_json::json!({"name": name, "location": loc, "controlUrl": control}))
}

#[tauri::command]
pub async fn vuio_start(media_folder: String) -> Result<String, String> {
    // v0.10.0: 시작 대기(sleep·HTTP 확인)가 비동기 런타임을 막지 않게 분리한다.
    tauri::async_runtime::spawn_blocking(move || vuio_start_blocking(&media_folder))
        .await
        .map_err(|e| format!("DLNA 서버 시작 실패: {e}"))?
}


// v0.14.0: VuIO 설정 파일에 자동 생성된 기본 미디어 폴더(홈 등)가 남아
// 있으면 고른 폴더와 같이 스캔돼 같은 곡이 여러 번 나올 수 있다.
// [[media.directories]]를 고른 폴더 하나로 교체하고, 사라진 옛 폴더 곡을
// 168시간 붙잡는 unavailable_root_grace_hours를 0으로 만든다.
fn fix_vuio_config(xdg_config: &std::path::Path, folder: &str) {
    if folder.is_empty() { return; }
    let path = xdg_config.join("vuio/config.toml");
    let Ok(text) = fs::read_to_string(&path) else { return };
    let mut out: Vec<String> = Vec::new();
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        let t = line.trim();
        if t == "[[media.directories]]" {
            // 이 블록이 끝날 때까지(다음 섹션 전까지) 건너뛴다.
            while let Some(next) = lines.peek() {
                let nt = next.trim();
                if nt.starts_with('[') { break; }
                lines.next();
            }
            continue;
        }
        if t.starts_with("unavailable_root_grace_hours") {
            out.push("unavailable_root_grace_hours = 0".to_string());
            continue;
        }
        out.push(line.to_string());
    }
    let escaped = folder.replace('\\', "\\\\").replace('"', "\\\"");
    out.push(String::new());
    out.push("[[media.directories]]".to_string());
    out.push(format!("path = \"{escaped}\""));
    out.push("recursive = true".to_string());
    out.push("exclude_patterns = [\".*\", \"*.tmp\", \"*.temp\", \"lost+found\", \".Trash-*\"]".to_string());
    out.push("validation_mode = \"Warn\"".to_string());
    let _ = fs::write(&path, out.join("\n") + "\n");
}

// v0.14.0: 미디어 폴더가 바뀌면(또는 v14 첫 실행이면) 옛 VuIO DB를
// 백업해 두고 새로 스캔한다. 옛 DB에는 이전에 등록했던 폴더들의 곡이
// 남아 있어, 폴더를 바꿀 때마다 같은 곡 복사본이 하나씩 늘었다
// (3개 -> 5개). 음악 파일은 건드리지 않는다.
fn reset_db_if_folder_changed(data: &std::path::Path, xdg_data: &std::path::Path, folder: &str) {
    if folder.is_empty() { return; }
    let marker = data.join("last-media-folder.txt");
    let last = fs::read_to_string(&marker).unwrap_or_default();
    let db_dir = xdg_data.join("vuio");
    let db = db_dir.join("media.db");
    if last.trim() != folder && db.is_file() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs()).unwrap_or(0);
        for suffix in ["media.db", "media.db-wal", "media.db-shm"] {
            let src = db_dir.join(suffix);
            if src.is_file() {
                let _ = fs::rename(&src, db_dir.join(format!("{suffix}.bak-{stamp}")));
            }
        }
    }
    let _ = fs::write(&marker, folder);
}

fn vuio_start_blocking(media_folder: &str) -> Result<String, String> {
    // OMA-DLNA: 내장 VuIO를 실제로 시작한다 ([DLNA 한 번에 연결]을 눌렀을 때만, 자동 시작 없음).
    // v0.14.0: 이미 떠 있어도 미디어 폴더가 바뀌었으면 옛 서버를 끄고
    // 새 폴더로 다시 시작한다. 예전에는 폴더를 바꿔도 옛 서버가 그대로
    // 떠 있어 옛 폴더 곡과 새 폴더 곡이 섞여 중복으로 나왔다.
    if running() {
        let want = media_folder.trim().to_string();
        let cur = CURRENT_FOLDER.lock().unwrap().clone();
        if want.is_empty() || want == cur { return Ok(vuio_status()); }
        {
            let mut g = CHILD.lock().unwrap();
            if let Some(mut c) = g.take() { let _ = c.kill(); let _ = c.wait(); }
        }
        stop_orphan_vuio();
    }
    // 옛 창이 남긴 내장 VuIO부터 정리한다 (서버 4개·중복 곡의 원인 중 하나).
    stop_orphan_vuio();
    let folder = media_folder.trim().to_string();
    if !folder.is_empty() && !std::path::Path::new(&folder).is_dir() {
        return Err(format!(
            "미디어 폴더가 없거나 폴더가 아니에요: {folder}\n경로가 맞는지, 드라이브가 마운트돼 있는지 확인하세요."
        ));
    }
    let bin = runnable_binary().ok_or(
        "VuIO 바이너리를 찾을 수 없어요. 앱 설치(AppImage/빌드)가 온전한지 확인하세요.",
    )?;
    let chosen = pick_port().ok_or(
        "DLNA 포트를 열 수 없어요. 8080·8081·8082·9090·9091·8000·8001이 모두 사용 중이에요.\n다른 DLNA/웹 서버를 끄고 다시 시도하세요.",
    )?;
    *ACTUAL_PORT.lock().unwrap() = chosen;
    let data = data_dir();
    fs::create_dir_all(&data).map_err(|e| format!("데이터 폴더를 만들 수 없어요 ({}): {e}", data.display()))?;
    let log_path = data.join("vuio.log");
    let log = fs::File::create(&log_path).map_err(|e| format!("로그 파일을 만들 수 없어요 ({}): {e}", log_path.display()))?;
    let log2 = log.try_clone().map_err(|e| e.to_string())?;
    // v0.10.0: VuIO DB·설정을 앱 폴더로 격리한다. 예전에는 공용
    // ~/.local/share/vuio/media.db와 ~/.config/vuio/config.toml을 써서,
    // 옛 실행·다른 프로그램이 등록한 폴더(홈 등)의 곡까지 All Music에
    // 섞여 같은 곡이 3번씩 나왔다. 격리하면 고른 폴더만 스캔한다.
    let xdg_data = data.join("xdg-data");
    let xdg_config = data.join("xdg-config");
    let _ = fs::create_dir_all(&xdg_data);
    let _ = fs::create_dir_all(&xdg_config);
    // v0.14.0: 설정의 기본 폴더(홈 등) 제거 + 폴더 변경 시 옛 DB 백업 후 재스캔.
    fix_vuio_config(&xdg_config, &folder);
    reset_db_if_folder_changed(&data, &xdg_data, &folder);
    let mut cmd = Command::new(&bin);
    if !folder.is_empty() { cmd.arg(&folder); }
    cmd.arg("-p").arg(chosen.to_string())
        .arg("-n").arg("OMA-DLNA VuIO")
        .env("VUIO_WEB_UI", "true")
        .env("VUIO_WEB_PORT", WEB_PORT.to_string())
        .env("XDG_DATA_HOME", &xdg_data)
        .env("XDG_CONFIG_HOME", &xdg_config)
        .env("VUIO_MEDIA_DIRS", &folder)
        .current_dir(&data)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log2));
    let child = cmd.spawn().map_err(|e| format!("VuIO 실행 실패 ({}): {e}", bin.display()))?;
    *CHILD.lock().unwrap() = Some(child);
    *CURRENT_FOLDER.lock().unwrap() = folder.clone();
    // 프로세스가 바로 죽는지, HTTP가 실제로 응답하는지 확인한다.
    // 예전에는 1.5초 자고 무조건 성공으로 돌려줘서, 죽은 이유(포트 충돌 등)가
    // 화면에 안 나오고 "폴더를 확인하세요"라는 엉뚱한 안내만 떴다.
    for _ in 0..40 {
        {
            let mut g = CHILD.lock().unwrap();
            if let Some(c) = g.as_mut() {
                if let Ok(Some(status)) = c.try_wait() {
                    *g = None;
                    drop(g);
                    let tail = log_tail(&log_path, 12);
                    return Err(format!(
                        "VuIO가 시작하자마자 종료했어요 (종료 코드: {status}).\n포트: {chosen} · 폴더: {folder}\n--- VuIO 로그 마지막 부분 ---\n{tail}\n로그 파일: {}",
                        log_path.display()
                    ));
                }
            }
        }
        if http_get(&format!("http://127.0.0.1:{chosen}/description.xml")).is_ok() {
            return Ok(vuio_status());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    if running() {
        // 살아 있지만 응답이 늦다(큰 폴더 첫 스캔 등). 성공으로 보고 목록 단계에서 다시 확인한다.
        return Ok(vuio_status());
    }
    Err(format!(
        "VuIO가 응답하지 않아요.\n포트: {chosen} · 폴더: {folder}\n--- VuIO 로그 마지막 부분 ---\n{}\n로그 파일: {}",
        log_tail(&log_path, 12), log_path.display()
    ))
}

#[tauri::command]
pub async fn vuio_stop() -> String {
    tauri::async_runtime::spawn_blocking(|| {
        stop_blocking();
        vuio_status()
    }).await.unwrap_or_else(|_| vuio_status())
}

#[tauri::command]
pub fn vuio_open_web() -> Result<String, String> {
    // Modern web UI (8090) if it answers, otherwise built-in dashboard (8080).
    let url = if http_get(&format!("http://127.0.0.1:{WEB_PORT}/")).is_ok() {
        format!("http://127.0.0.1:{WEB_PORT}/")
    } else {
        format!("http://127.0.0.1:{}/", port())
    };
    Command::new("xdg-open").arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(url)
}

// ---------- minimal HTTP ----------
fn parse_url(url: &str) -> Option<(String, u16, String)> {
    let rest = url.strip_prefix("http://")?;
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) => (h.to_string(), p.parse().ok()?),
        None => (hostport.to_string(), 80),
    };
    Some((host, port, path.to_string()))
}
fn http_req(url: &str, method: &str, body: Option<&str>, headers: &[(&str, &str)]) -> Result<String, String> {
    let (host, port, path) = parse_url(url).ok_or("잘못된 주소")?;
    let mut s = TcpStream::connect((host.as_str(), port)).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(6))).ok();
    s.set_write_timeout(Some(Duration::from_secs(6))).ok();
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\nUser-Agent: BuffloPlayer DLNA\r\n");
    for (k, v) in headers { req += &format!("{k}: {v}\r\n"); }
    if let Some(b) = body { req += &format!("Content-Length: {}\r\n", b.len()); }
    req += "\r\n";
    if let Some(b) = body { req += b; }
    s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&raw).to_string();
    let mut parts = text.splitn(2, "\r\n\r\n");
    let head = parts.next().unwrap_or("").to_string();
    let mut body_s = parts.next().unwrap_or("").to_string();
    if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        body_s = dechunk(&body_s);
    }
    if head.contains(" 200") || head.contains(" 206") { Ok(body_s) } else { Err(format!("HTTP 응답: {}", head.lines().next().unwrap_or(""))) }
}
fn dechunk(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    loop {
        let Some(nl) = rest.find("\r\n") else { break };
        let Ok(size) = usize::from_str_radix(rest[..nl].trim(), 16) else { break };
        if size == 0 { break; }
        let start = nl + 2;
        let end = (start + size).min(rest.len());
        out.push_str(&rest[start..end]);
        rest = &rest[(end + 2).min(rest.len())..];
    }
    if out.is_empty() { s.to_string() } else { out }
}
fn http_get(url: &str) -> Result<String, String> { http_req(url, "GET", None, &[]) }

// ---------- XML helpers ----------
fn decode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        let Some(j) = tail.find(';') else { out.push_str(tail); return out; };
        if j > 12 { out.push('&'); rest = &tail[1..]; continue; }
        let ent = &tail[1..j];
        let ch = match ent {
            "lt" => Some('<'), "gt" => Some('>'), "quot" => Some('"'),
            "apos" => Some('\''), "amp" => Some('&'),
            _ if ent.starts_with("#x") || ent.starts_with("#X") =>
                u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') =>
                ent[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        if let Some(c) = ch { out.push(c); } else { out.push_str(&tail[..=j]); }
        rest = &tail[j + 1..];
    }
    out.push_str(rest);
    out
}
fn tag(xml: &str, name: &str) -> String {
    // matches <name>..</name> and <prefix:name>..</prefix:name>
    for pat in [format!("<{name}>"), format!(":{name}>")] {
        if let Some(i) = xml.find(&pat) {
            let start = i + pat.len();
            if let Some(j) = xml[start..].find('<') {
                return decode(xml[start..start + j].trim());
            }
        }
    }
    String::new()
}
fn attr(s: &str, name: &str) -> String {
    for q in ['"', '\''] {
        let pat = format!("{name}={q}");
        if let Some(i) = s.find(&pat) {
            let start = i + pat.len();
            if let Some(j) = s[start..].find(q) { return decode(&s[start..start + j]); }
        }
    }
    String::new()
}
fn resolve(base: &str, rel: &str) -> String {
    if rel.starts_with("http://") || rel.starts_with("https://") { return rel.to_string(); }
    if let Some((host, port, _)) = parse_url(base) {
        if rel.starts_with('/') { return format!("http://{host}:{port}{rel}"); }
        let dir = base.rsplit_once('/').map(|(d, _)| d).unwrap_or(base);
        return format!("{dir}/{rel}");
    }
    rel.to_string()
}

// ---------- DLNA player ----------
#[tauri::command]
pub async fn dlna_discover() -> String {
    // v0.10.0: 동기 명령은 메인 스레드에서 돌아 서버찾기·목록 불러오기 동안
    // 창이 얼었다. 블로킹 스레드로 분리한다.
    tauri::async_runtime::spawn_blocking(dlna_discover_blocking)
        .await
        .unwrap_or_else(|_| serde_json::json!({"error": "DLNA 서버찾기 실행 실패", "servers": []}).to_string())
}

fn dlna_discover_blocking() -> String {
    // v4에서 고친 찾기: MediaServer:1만 묻던 옛 방식은 rootdevice로만
    // 답하는 서버를 놓쳤다. 3종 ST를 묻고, UDP 한 번 유실로 "서버 없음"이
    // 되지 않게 중간에 한 번 반복하며, 멀티캐스트 loop/TTL을 켜서 내장
    // VuIO와 다른 LAN 구간 서버도 답할 수 있게 한다 (v4 discover_blocking).
    let mut servers = Vec::new();
    let sock = match UdpSocket::bind("0.0.0.0:0") { Ok(s) => s, Err(e) => return serde_json::json!({"error": e.to_string(), "servers": []}).to_string() };
    let _ = sock.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = sock.set_broadcast(true);
    let _ = sock.set_multicast_loop_v4(true);
    let _ = sock.set_multicast_ttl_v4(2);
    let send_all = |sock: &UdpSocket| {
        for st in [
            "urn:schemas-upnp-org:device:MediaServer:1",
            "urn:schemas-upnp-org:service:ContentDirectory:1",
            "upnp:rootdevice",
        ] {
            let msg = format!("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: {st}\r\n\r\n");
            let _ = sock.send_to(msg.as_bytes(), "239.255.255.250:1900");
        }
    };
    send_all(&sock);
    let deadline = std::time::Instant::now() + Duration::from_millis(3000);
    let mut resent = false;
    let mut seen = HashSet::new();
    let mut buf = [0u8; 8192];
    while std::time::Instant::now() < deadline {
        if !resent && std::time::Instant::now() + Duration::from_millis(1500) >= deadline {
            resent = true;
            send_all(&sock);
        }
        match sock.recv_from(&mut buf) {
            Ok((n, _)) => {
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                let loc = text.lines().find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("location") { Some(v.trim().to_string()) } else { None }
                });
                if let Some(loc) = loc {
                    if seen.insert(loc.clone()) {
                        let (mut name, mut control) = (String::new(), String::new());
                        if let Ok(xml) = http_get(&loc) {
                            name = tag(&xml, "friendlyName");
                            for chunk in xml.split("<service>").skip(1) {
                                if chunk.contains("ContentDirectory") {
                                    control = resolve(&loc, &tag(chunk, "controlURL"));
                                    break;
                                }
                            }
                            if control.is_empty() { control = resolve(&loc, &tag(&xml, "controlURL")); }
                        }
                        // ContentDirectory가 없는 장치(rootdevice로 답한
                        // 비미디어 장치)는 목록에 넣지 않는다.
                        if control.is_empty() { continue; }
                        if name.is_empty() { name = loc.clone(); }
                        servers.push(serde_json::json!({"name": name, "location": loc, "controlUrl": control}));
                    }
                }
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock
                || e.kind() == std::io::ErrorKind::TimedOut => continue,
            Err(_) => break,
        }
    }
    // Include embedded VuIO even if SSDP multicast is blocked.
    if let Some(emb) = embedded_server_info() {
        let p = port();
        if !servers.iter().any(|sv| sv["location"].as_str().unwrap_or("").contains(&format!(":{p}/"))) {
            servers.push(emb);
        }
    }
    // 내장 먼저, 그다음 이름순 (v4 정렬).
    servers.sort_by(|a, b| {
        let emb = |sv: &serde_json::Value| {
            !(sv["location"].as_str().unwrap_or("").contains("127.0.0.1")
                || sv["name"].as_str().unwrap_or("").contains("VuIO"))
        };
        emb(a).cmp(&emb(b)).then_with(|| {
            a["name"].as_str().unwrap_or("").to_ascii_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_ascii_lowercase())
        })
    });
    serde_json::json!({"servers": servers}).to_string()
}

fn tag_all(xml: &str, name: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = xml;
    loop {
        let plain = format!("<{name}>");
        let prefixed = format!(":{name}>");
        let found = [rest.find(&plain).map(|i| (i, plain.len())),
                     rest.find(&prefixed).map(|i| (i, prefixed.len()))]
            .into_iter().flatten().min_by_key(|x| x.0);
        let Some((i, len)) = found else { break };
        let start = i + len;
        let Some(j) = rest[start..].find('<') else { break };
        let value = decode(rest[start..start + j].trim());
        if !value.is_empty() && !out.contains(&value) { out.push(value); }
        rest = &rest[start + j..];
    }
    out
}
fn first_tag(xml: &str, names: &[&str]) -> String {
    for name in names {
        let value = tag(xml, name);
        if !value.is_empty() { return value; }
    }
    String::new()
}
fn parse_duration(value: &str) -> u64 {
    let parts: Vec<&str> = value.trim().split(':').collect();
    if parts.len() < 2 || parts.len() > 3 { return 0; }
    let mut secs = 0f64;
    for part in parts {
        let Ok(n) = part.parse::<f64>() else { return 0 };
        secs = secs * 60.0 + n;
    }
    secs.round() as u64
}
fn parse_year(value: &str) -> u64 {
    value.as_bytes().windows(4)
        .find(|w| w.iter().all(|b| b.is_ascii_digit()))
        .and_then(|w| std::str::from_utf8(w).ok())
        .and_then(|y| y.parse().ok()).unwrap_or(0)
}
fn suffix_of(url: &str, protocol: &str) -> String {
    let clean = url.split(['?', '#']).next().unwrap_or(url);
    if let Some(ext) = clean.rsplit('.').next() {
        if ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
            return ext.to_ascii_lowercase();
        }
    }
    protocol.split(':').nth(2).unwrap_or("")
        .rsplit('/').next().unwrap_or("").trim().to_ascii_lowercase()
}
fn parse_didl(didl: &str, control_url: &str) -> Vec<serde_json::Value> {
    let mut items = Vec::new();
    for kind in ["container", "item"] {
        let open = format!("<{kind} ");
        let mut rest = didl;
        while let Some(i) = rest.find(&open) {
            let seg = &rest[i..];
            let end = seg.find(&format!("</{kind}>"))
                .map(|j| j + kind.len() + 3).unwrap_or(seg.len().min(8000));
            let block = &seg[..end.min(seg.len())];
            let head_end = block.find('>').unwrap_or(0);
            let head = &block[..head_end];
            let title = tag(block, "title");
            // res가 여러 개면 앨범사진이 아니라 오디오 스트림을 고른다.
            let mut best: Option<(i32, String, String, String, String)> = None;
            let mut res_rest = block;
            while let Some(ri) = res_rest.find("<res") {
                let Some(gt_rel) = res_rest[ri..].find('>') else { break };
                let gt = ri + gt_rel;
                let res_head = &res_rest[ri..gt];
                let start = gt + 1;
                let Some(lt_rel) = res_rest[start..].find('<') else { break };
                let url = resolve(control_url, &decode(res_rest[start..start + lt_rel].trim()));
                let protocol = attr(res_head, "protocolInfo");
                let lower = format!("{} {}", protocol, url).to_ascii_lowercase();
                let mut score = 0;
                if lower.contains("audio/") || lower.contains("audio:") { score += 4; }
                if [".mp3", ".flac", ".m4a", ".ogg", ".opus", ".wav", ".aac", ".wma"]
                    .iter().any(|e| lower.contains(e)) { score += 3; }
                if lower.contains("image/") || lower.contains(".jpg") || lower.contains(".png") {
                    score -= 8;
                }
                let cand = (score, url, protocol,
                            attr(res_head, "duration"), attr(res_head, "size"));
                if best.as_ref().map(|b| cand.0 > b.0).unwrap_or(true) { best = Some(cand); }
                res_rest = &res_rest[start + lt_rel..];
            }
            let (_, url, protocol, duration, size) = best.unwrap_or_default();
            let artist = first_tag(block, &["artist", "creator", "author"]);
            let album_artist = first_tag(block, &["albumArtist", "albumartist"]);
            let genres = tag_all(block, "genre");
            let date = first_tag(block, &["date", "year", "originalReleaseDate"]);
            let cover = first_tag(block, &["albumArtURI", "albumArtUri", "icon"]);
            items.push(serde_json::json!({
                "id": attr(head, "id"),
                "parentId": attr(head, "parentID"),
                "title": if title.is_empty() { "(제목 없음)".to_string() } else { title },
                "artist": artist,
                "albumArtist": album_artist,
                "album": tag(block, "album"),
                "genre": genres.join("; "),
                "date": date,
                "year": parse_year(&date),
                "duration": parse_duration(&duration),
                "size": size.parse::<u64>().unwrap_or(0),
                "track_no": first_tag(block, &["originalTrackNumber", "trackNumber"])
                    .parse::<u64>().unwrap_or(0),
                "coverUrl": if cover.is_empty() { String::new() } else { resolve(control_url, &cover) },
                "childCount": attr(head, "childCount").parse::<u64>().unwrap_or(0),
                "isContainer": kind == "container",
                "url": url,
                "protocolInfo": protocol,
                "contentType": protocol.split(':').nth(2).unwrap_or(""),
                "suffix": suffix_of(&url, &protocol),
                "class": tag(block, "class")
            }));
            rest = &seg[end.min(seg.len())..];
        }
    }
    items
}

#[tauri::command]
pub async fn dlna_browse(control_url: String, object_id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || dlna_browse_blocking(&control_url, &object_id))
        .await
        .map_err(|e| format!("DLNA 목록 불러오기 실패: {e}"))?
}


// v0.14.0: 같은 곡 중복 판정을 넓힌다. 예전 판정(제목·가수·길이 정확히
// 일치)은 복사본마다 길이 1~2초 차이, feat. 표기, 제목 앞 가수명,
// (Official Visualiser) 같은 괄호 표기가 있으면 빠져나가 같은 곡이
// 5개까지 나왔다. 이제 제목·가수를 정규화하고 길이 ±5초까지 같은
// 곡으로 보며, 복사본 중 가장 좋은 것(무손실 > 큰 파일 > 표지 있음)을
// 남긴다. 길이가 크게 다른 라이브 버전은 그대로 남는다.
fn norm_text(v: &str) -> String {
    v.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}
fn strip_brackets(v: &str) -> String {
    let mut out = String::new();
    let mut depth = 0i32;
    for c in v.chars() {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = (depth - 1).max(0),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}
fn strip_feat(v: &str) -> String {
    let lower = v.to_lowercase();
    for pat in [" feat.", " feat ", " featuring ", " ft.", " ft ", "(feat", "[feat"] {
        if let Some(i) = lower.find(pat) { return v[..i].to_string(); }
    }
    v.to_string()
}
fn song_key_parts(item: &serde_json::Value) -> (String, String, u64) {
    let raw_title = item["title"].as_str().unwrap_or("");
    let mut artist = item["artist"].as_str().unwrap_or("").to_string();
    if artist.trim().is_empty() {
        artist = item["albumArtist"].as_str().unwrap_or("").to_string();
    }
    // 제목이 "가수 - 곡명" 형태면 가수를 떼어내고, 가수가 비었으면 그걸 쓴다.
    let mut title = raw_title.to_string();
    if let Some((head, tail)) = raw_title.split_once(" - ") {
        if artist.trim().is_empty() { artist = head.to_string(); }
        if norm_text(head) == norm_text(&artist) || artist.trim().is_empty() {
            title = tail.to_string();
        }
    }
    let title = norm_text(&strip_feat(&strip_brackets(&title)));
    let artist = norm_text(&strip_feat(&strip_brackets(&artist)));
    (title, artist, item["duration"].as_u64().unwrap_or(0))
}
fn copy_score(item: &serde_json::Value) -> (u8, u64, u8) {
    let suffix = item["suffix"].as_str().unwrap_or("");
    let lossless = matches!(suffix, "flac" | "wav" | "ape" | "mka") as u8;
    let size = item["size"].as_u64().unwrap_or(0);
    let cover = (!item["coverUrl"].as_str().unwrap_or("").is_empty()) as u8;
    (lossless, size, cover)
}
fn dedupe_items(items: Vec<serde_json::Value>) -> (Vec<serde_json::Value>, usize) {
    let mut out: Vec<serde_json::Value> = Vec::new();
    let mut keys: Vec<(String, String, u64)> = Vec::new();
    let mut dir_seen: HashSet<String> = HashSet::new();
    let mut duplicates = 0usize;
    for item in items {
        if item["isContainer"].as_bool().unwrap_or(false) {
            let key = norm_text(item["title"].as_str().unwrap_or(""));
            if dir_seen.insert(key) { out.push(item); } else { duplicates += 1; }
            continue;
        }
        let (title, artist, dur) = song_key_parts(&item);
        if title.is_empty() { out.push(item); keys.push((title, artist, dur)); continue; }
        let mut found: Option<usize> = None;
        for (i, (t, a, d)) in keys.iter().enumerate() {
            if *t != title { continue; }
            let artist_ok = a.is_empty() || artist.is_empty()
                || *a == artist || a.contains(&artist) || artist.contains(a.as_str());
            if !artist_ok { continue; }
            let dur_ok = *d == 0 || dur == 0 || d.abs_diff(dur) <= 5;
            if dur_ok { found = Some(i); break; }
        }
        match found {
            Some(i) => {
                duplicates += 1;
                // 더 좋은 복사본이면 자리(순서)는 그대로 두고 내용만 교체한다.
                // out에는 폴더도 섞여 있어 곡 인덱스와 어긋날 수 있으므로
                // keys와 같은 순서의 곡 위치를 다시 찾는다.
                let mut song_idx = 0usize;
                for (j, existing) in out.iter_mut().enumerate() {
                    if existing["isContainer"].as_bool().unwrap_or(false) { continue; }
                    if song_idx == i {
                        if copy_score(&item) > copy_score(existing) {
                            *existing = item;
                            keys[i] = (title, artist, dur);
                        }
                        break;
                    }
                    song_idx += 1;
                    let _ = j;
                }
            }
            None => { keys.push((title, artist, dur)); out.push(item); }
        }
    }
    (out, duplicates)
}

fn dlna_browse_blocking(control_url: &str, object_id: &str) -> Result<String, String> {
    let control_url = control_url.to_string();
    let object_id = object_id.to_string();
    if control_url.trim().is_empty() {
        return Err("ContentDirectory 주소를 찾지 못했어요. VuIO 웹 UI에서 목록을 확인해 주세요.".into());
    }
    let oid = if object_id.trim().is_empty() { "0".to_string() } else { object_id };
    // Sonic 리스트와 같게 한 폴더 곡을 끝까지 불러온다. 예전에는 200곡에서 잘렸다.
    // 서버가 페이지 응답을 반복하거나 끝을 안 알려줘도 무한히 돌지 않게 상한을 둔다.
    const PAGE: usize = 200;
    const MAX_ITEMS: usize = 5000;
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut total = 0usize;
    let mut start = 0usize;
    let mut duplicates = 0usize;
    loop {
        let body = format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:Browse xmlns:u=\"urn:schemas-upnp-org:service:ContentDirectory:1\"><ObjectID>{oid}</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>{start}</StartingIndex><RequestedCount>{PAGE}</RequestedCount><SortCriteria></SortCriteria></u:Browse></s:Body></s:Envelope>"
        );
        let resp = http_req(&control_url, "POST", Some(&body), &[
            ("Content-Type", "text/xml; charset=\"utf-8\""),
            ("SOAPAction", "\"urn:schemas-upnp-org:service:ContentDirectory:1#Browse\""),
        ])?;
        total = tag(&resp, "TotalMatches").parse().unwrap_or(total);
        let returned = tag(&resp, "NumberReturned").parse::<usize>().unwrap_or(0);
        let didl = decode(&tag(&resp, "Result"));
        let page = parse_didl(&didl, &control_url);
        let page_len = page.len();
        start += page_len;
        let mut added = 0usize;
        for item in page {
            // 페이지가 반복돼 같은 id가 또 오면 여기서 끊는다. 같은 곡
            // 복사본(id가 다름) 중복 제거는 다 받은 뒤 dedupe_items가 한다.
            let key = format!("{}|{}",
                item["id"].as_str().unwrap_or(""), item["url"].as_str().unwrap_or(""));
            if seen.insert(key) { items.push(item); added += 1; }
        }
        if page_len == 0 || items.len() >= MAX_ITEMS { break; }
        if total > 0 && start >= total { break; }
        if returned > 0 && returned < PAGE { break; }
        if total == 0 && page_len < PAGE { break; }
        if added == 0 { break; } // 같은 페이지가 반복되면 중복만 늘어나므로 중단
    }
    let (items, dup_count) = dedupe_items(items);
    duplicates += dup_count;
    Ok(serde_json::json!({
        "items": items, "objectId": oid,
        "total": if total > 0 { total } else { items.len() },
        "duplicates": duplicates,
        "truncated": items.len() >= MAX_ITEMS && total > items.len()
    }).to_string())
}


// ---------- v4에서 되살린 수동 주소 연결 + 서버 Search ----------

fn fetch_server_row(location: &str) -> Result<serde_json::Value, String> {
    let xml = http_get(location)?;
    let mut name = tag(&xml, "friendlyName");
    let mut control = String::new();
    for chunk in xml.split("<service>").skip(1) {
        if chunk.contains("ContentDirectory") {
            control = resolve(location, &tag(chunk, "controlURL"));
            break;
        }
    }
    if control.is_empty() { control = resolve(location, &tag(&xml, "controlURL")); }
    if control.is_empty() {
        return Err(format!(
            "{}에 ContentDirectory 서비스가 없어요 (탐색할 수 있는 DLNA 미디어 서버가 아니에요)",
            if name.is_empty() { location.to_string() } else { name.clone() }
        ));
    }
    if name.is_empty() { name = location.to_string(); }
    Ok(serde_json::json!({"name": name, "location": location, "controlUrl": control}))
}

/// 수동 주소 연결 (v4 connect_server): 맨 호스트:포트(192.168.0.10:8200)도
/// 받고 흔한 설명 경로를 차례로 시도한다. 실패하면 시도한 주소를 전부
/// 적어 돌려줘서, 화면이 입력한 주소와 이유를 들고 설정으로 돌아간다.
/// 외부 서버에 붙으면 한 번에 하나 규칙으로 내장 VuIO를 끈다.
#[tauri::command]
pub async fn dlna_connect_manual(address: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let candidates = omadlna_core::manual_url_candidates(&address);
        if candidates.is_empty() {
            return Err("서버 주소가 비어 있어요".to_string());
        }
        let mut last_err = String::new();
        for cand in &candidates {
            match fetch_server_row(cand) {
                Ok(row) => {
                    let loc = row["location"].as_str().unwrap_or("");
                    let is_embedded = loc.contains("127.0.0.1") || loc.contains("localhost");
                    if !is_embedded && is_running() { stop_blocking(); }
                    return Ok(row.to_string());
                }
                Err(e) => last_err = e,
            }
        }
        Err(format!(
            "{}에 연결하지 못했어요 (시도한 주소: {}): {last_err}",
            address.trim(),
            candidates.join(", ")
        ))
    })
    .await
    .map_err(|e| format!("연결 작업 실패: {e}"))?
}

fn soap_call(control_url: &str, action: &str, body: &str) -> Result<String, String> {
    let header = omadlna_core::soap_action_header(action);
    http_req(control_url, "POST", Some(body), &[
        ("Content-Type", "text/xml; charset=\"utf-8\""),
        ("SOAPAction", &header),
    ])
}

fn dlna_search_blocking(control_url: &str, container_id: &str, query: &str) -> Result<String, String> {
    if control_url.trim().is_empty() {
        return Err("ContentDirectory 주소를 찾지 못했어요.".into());
    }
    // 먼저 능력을 묻는다: 빈 목록이면 Search 미지원이라고 그대로 알린다
    // (없는 결과를 지어내지 않는다). 이 단계 오류는 단정이 아니라서
    // 그래도 Search를 시도한다 (v4 search_blocking).
    if let Ok(caps) = soap_call(control_url, "GetSearchCapabilities",
        &omadlna_core::build_search_caps_soap()) {
        if !omadlna_core::search_supported(&caps) {
            return Err("SEARCH_UNSUPPORTED: 이 서버는 검색(Search)을 지원하지 않아요. 폴더로 찾으세요.".into());
        }
    }
    let cid = if container_id.trim().is_empty() { "0" } else { container_id };
    let body = omadlna_core::build_search_soap(cid, query, 0, 500);
    // 내장 VuIO 0.0.54 실측: SearchCaps는 필드를 나열하지만 Search 자체는
    // HTTP 501 Not implemented로 답한다. 그것도 미지원으로 알린다.
    let resp = soap_call(control_url, "Search", &body).map_err(|e| {
        if e.contains("402") || e.contains("708") || e.contains("501") {
            format!("SEARCH_UNSUPPORTED: 이 서버는 검색(Search)을 지원하지 않아요. 폴더로 찾으세요. ({e})")
        } else { e }
    })?;
    if let Some(fault) = omadlna_core::parse_soap_fault(&resp) {
        if fault.contains("402") || fault.contains("708") || fault.contains("701") {
            return Err(format!("SEARCH_UNSUPPORTED: 이 서버는 검색(Search)을 지원하지 않아요. 폴더로 찾으세요. ({fault})"));
        }
        return Err(fault);
    }
    let didl = decode(&tag(&resp, "Result"));
    let items = parse_didl(&didl, control_url);
    let (items, duplicates) = dedupe_items(items);
    Ok(serde_json::json!({
        "items": items, "duplicates": duplicates,
        "total": items.len(), "truncated": false
    }).to_string())
}

/// 서버 Search (v4 search): 제목/가수/앨범 부분 검색, 지원 안 하면
/// SEARCH_UNSUPPORTED로 알린다. 결과는 browse와 같은 모양·중복 제거·
/// 상대 주소 해결을 거친다.
#[tauri::command]
pub async fn dlna_search(control_url: String, container_id: String, query: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        dlna_search_blocking(&control_url, &container_id, &query)
    })
    .await
    .map_err(|e| format!("검색 작업 실패: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn didl_metadata_for_sonic_list() {
        let didl = r#"<DIDL-Lite><container id="music" parentID="0" childCount="2"><dc:title>Music</dc:title><upnp:class>object.container</upnp:class></container>
        <item id="42" parentID="music"><dc:title>Angel &amp; Mine</dc:title><upnp:artist>Odhran Murphy</upnp:artist><upnp:album>Angel of Mine</upnp:album><upnp:genre>Folk</upnp:genre><upnp:genre>Country</upnp:genre><dc:date>2025-03-01</dc:date><upnp:albumArtURI>/art/42.jpg</upnp:albumArtURI><upnp:originalTrackNumber>3</upnp:originalTrackNumber><res protocolInfo="http-get:*:image/jpeg:*">http://192.168.0.2/art.jpg</res><res protocolInfo="http-get:*:audio/mpeg:*" duration="0:03:24.5" size="12345">http://192.168.0.2/song.mp3</res><upnp:class>object.item.audioItem.musicTrack</upnp:class></item></DIDL-Lite>"#;
        let items = parse_didl(didl, "http://192.168.0.2:8080/control/ContentDirectory");
        assert_eq!(items.len(), 2);
        let song = items.iter().find(|x| x["id"] == "42").unwrap();
        assert_eq!(song["title"], "Angel & Mine");
        assert_eq!(song["artist"], "Odhran Murphy");
        assert_eq!(song["album"], "Angel of Mine");
        assert_eq!(song["genre"], "Folk; Country");
        assert_eq!(song["year"], 2025);
        assert_eq!(song["duration"], 205);
        assert_eq!(song["coverUrl"], "http://192.168.0.2:8080/art/42.jpg");
        assert_eq!(song["url"], "http://192.168.0.2/song.mp3");
        assert_eq!(song["suffix"], "mp3");
    }
    #[test]
    fn dedupe_five_copies_to_one() {
        // 같은 곡 복사본 5개: 길이 1~3초 차이, feat. 표기, 제목 앞 가수명,
        // 괄호 표기, 가수 없음. 전부 하나로 줄고 무손실 복사본이 남아야 한다.
        let mk = |id: &str, title: &str, artist: &str, dur: u64, suffix: &str, size: u64| {
            serde_json::json!({"id": id, "title": title, "artist": artist,
                "albumArtist": "", "album": "A", "duration": dur,
                "suffix": suffix, "size": size, "coverUrl": "",
                "url": format!("http://x/{id}"), "isContainer": false})
        };
        let items = vec![
            mk("1", "Alibi", "Ella Henderson", 204, "mp3", 5_000_000),
            mk("2", "Alibi (feat. Rudimental)", "Ella Henderson feat. Rudimental", 205, "mp3", 6_000_000),
            mk("3", "Ella Henderson - Alibi (Official Visualiser)", "Ella Henderson", 207, "mp3", 4_000_000),
            mk("4", "Alibi", "", 203, "mp3", 5_500_000),
            mk("5", "Alibi", "Ella Henderson", 204, "flac", 25_000_000),
            // 길이가 크게 다른 라이브 버전과 다른 가수의 동명곡은 남는다.
            mk("6", "Alibi (Live)", "Ella Henderson", 260, "mp3", 7_000_000),
            mk("7", "Alibi", "Other Singer", 204, "mp3", 5_000_000),
        ];
        let (out, dups) = dedupe_items(items);
        assert_eq!(dups, 4);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0]["id"], "5");
    }

}
