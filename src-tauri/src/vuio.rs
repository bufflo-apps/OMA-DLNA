// VuIO (DLNA/UPnP media server, MIT OR Apache-2.0) sidecar + DLNA player
// Source: https://github.com/vuiodev/vuio  Release: https://github.com/vuiodev/vuio/releases/tag/v0.0.54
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

fn data_dir() -> PathBuf {
    crate::home_dir().join(".local/share/buffloplayer/vuio")
}
fn find_binary() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("BUFFLO_VUIO_BIN") {
        let p = PathBuf::from(p);
        if p.is_file() { return Some(p); }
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
        "usr/lib/BuffloPlayer/resources/vuio/vuio", "usr/lib/BuffloPlayer/resources/vuio",
        "usr/resources/vuio/vuio", "usr/bin/vuio",
        "src-tauri/vuio/vuio", "../src-tauri/vuio/vuio",
        "buffloplayer/src-tauri/vuio/vuio",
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

#[tauri::command]
pub fn vuio_status() -> String {
    serde_json::json!({
        "running": running(),
        "url": format!("http://127.0.0.1:{PORT}"),
        "webUrl": format!("http://127.0.0.1:{WEB_PORT}"),
        "binary": find_binary().map(|p| p.display().to_string()).unwrap_or_default(),
        "dataDir": data_dir().display().to_string(),
        "source": "https://github.com/vuiodev/vuio",
        "license": "MIT OR Apache-2.0",
        "version": "0.0.54"
    }).to_string()
}

#[tauri::command]
pub fn vuio_start(media_folder: String) -> Result<String, String> {
    if running() { return Ok(vuio_status()); }
    let bin = runnable_binary().ok_or("VuIO 바이너리를 찾을 수 없어요")?;
    let data = data_dir();
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let log = fs::File::create(data.join("vuio.log")).map_err(|e| e.to_string())?;
    let log2 = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&bin);
    if !media_folder.trim().is_empty() { cmd.arg(media_folder.trim()); }
    cmd.arg("-p").arg(PORT.to_string())
        .arg("-n").arg("BuffloPlayer VuIO")
        .env("VUIO_WEB_UI", "true")
        .env("VUIO_WEB_PORT", WEB_PORT.to_string())
        .current_dir(&data)
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log2));
    let child = cmd.spawn().map_err(|e| format!("VuIO 시작 실패: {e}"))?;
    *CHILD.lock().unwrap() = Some(child);
    std::thread::sleep(Duration::from_millis(1500));
    Ok(vuio_status())
}

#[tauri::command]
pub fn vuio_stop() -> String {
    let mut g = CHILD.lock().unwrap();
    if let Some(mut c) = g.take() { let _ = c.kill(); let _ = c.wait(); }
    drop(g);
    vuio_status()
}

#[tauri::command]
pub fn vuio_open_web() -> Result<String, String> {
    // Modern web UI (8090) if it answers, otherwise built-in dashboard (8080).
    let url = if http_get(&format!("http://127.0.0.1:{WEB_PORT}/")).is_ok() {
        format!("http://127.0.0.1:{WEB_PORT}/")
    } else {
        format!("http://127.0.0.1:{PORT}/")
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
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
        .replace("&apos;", "'").replace("&#39;", "'").replace("&amp;", "&")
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
pub fn dlna_discover() -> String {
    let mut servers = Vec::new();
    let sock = match UdpSocket::bind("0.0.0.0:0") { Ok(s) => s, Err(e) => return serde_json::json!({"error": e.to_string(), "servers": []}).to_string() };
    sock.set_read_timeout(Some(Duration::from_millis(700))).ok();
    let msg = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: urn:schemas-upnp-org:device:MediaServer:1\r\n\r\n";
    let _ = sock.send_to(msg.as_bytes(), "239.255.255.250:1900");
    let mut seen = HashSet::new();
    let mut buf = [0u8; 8192];
    loop {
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
                            // find ContentDirectory service block
                            for chunk in xml.split("<service>").skip(1) {
                                if chunk.contains("ContentDirectory") {
                                    control = resolve(&loc, &tag(chunk, "controlURL"));
                                    break;
                                }
                            }
                            if control.is_empty() { control = resolve(&loc, &tag(&xml, "controlURL")); }
                        }
                        if name.is_empty() { name = loc.clone(); }
                        servers.push(serde_json::json!({"name": name, "location": loc, "controlUrl": control}));
                    }
                }
            }
            Err(_) => break,
        }
    }
    // Include embedded VuIO even if SSDP multicast is blocked.
    if running() && !servers.iter().any(|s| s["location"].as_str().unwrap_or("").contains(":8080")) {
        let loc = format!("http://127.0.0.1:{PORT}/description.xml");
        let mut control = format!("http://127.0.0.1:{PORT}/control/ContentDirectory");
        if let Ok(xml) = http_get(&loc) {
            for chunk in xml.split("<service>").skip(1) {
                if chunk.contains("ContentDirectory") { control = resolve(&loc, &tag(chunk, "controlURL")); break; }
            }
        }
        servers.push(serde_json::json!({"name": "BuffloPlayer VuIO (내장)", "location": loc, "controlUrl": control}));
    }
    serde_json::json!({"servers": servers}).to_string()
}

#[tauri::command]
pub fn dlna_browse(control_url: String, object_id: String) -> Result<String, String> {
    if control_url.trim().is_empty() {
        return Err("ContentDirectory 주소를 찾지 못했어요. VuIO 웹 UI에서 목록을 확인해 주세요.".into());
    }
    let oid = if object_id.trim().is_empty() { "0".to_string() } else { object_id };
    let body = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:Browse xmlns:u=\"urn:schemas-upnp-org:service:ContentDirectory:1\"><ObjectID>{oid}</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>0</StartingIndex><RequestedCount>200</RequestedCount><SortCriteria></SortCriteria></u:Browse></s:Body></s:Envelope>"
    );
    let resp = http_req(&control_url, "POST", Some(&body), &[
        ("Content-Type", "text/xml; charset=\"utf-8\""),
        ("SOAPAction", "\"urn:schemas-upnp-org:service:ContentDirectory:1#Browse\""),
    ])?;
    let didl = decode(&tag(&resp, "Result"));
    let mut items = Vec::new();
    for kind in ["container", "item"] {
        let open = format!("<{kind} ");
        let mut rest = didl.as_str();
        while let Some(i) = rest.find(&open) {
            let seg = &rest[i..];
            let end = seg.find(&format!("</{kind}>")).map(|j| j + kind.len() + 3).unwrap_or(seg.len().min(2000));
            let block = &seg[..end.min(seg.len())];
            let head_end = block.find('>').unwrap_or(0);
            let head = &block[..head_end];
            let title = tag(block, "title");
            let res = {
                let mut r = String::new();
                if let Some(ri) = block.find("<res") {
                    if let Some(gt) = block[ri..].find('>') {
                        let s = ri + gt + 1;
                        if let Some(lt) = block[s..].find('<') { r = decode(block[s..s + lt].trim()); }
                    }
                }
                r
            };
            items.push(serde_json::json!({
                "id": attr(head, "id"),
                "parentId": attr(head, "parentID"),
                "title": if title.is_empty() { "(제목 없음)".to_string() } else { title },
                "isContainer": kind == "container",
                "url": res,
                "class": tag(block, "class")
            }));
            rest = &seg[end.min(seg.len())..];
        }
    }
    Ok(serde_json::json!({"items": items, "objectId": oid}).to_string())
}
