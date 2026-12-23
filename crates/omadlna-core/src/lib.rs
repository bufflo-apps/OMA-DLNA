//! OMA-DLNA core: pure parsing/building for SSDP discovery, UPnP device
//! descriptions, ContentDirectory SOAP (Browse/Search) and DIDL-Lite.
//! No network or process work lives here, so every function is unit
//! testable with mock payloads. The Tauri layer does UDP/HTTP/playback.

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------- settings

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub theme: String,
    pub lang: String,
    /// "auto" (mpv first, then ffplay), "mpv" or "ffplay".
    pub player: String,
    /// Manual device-description URL typed in settings. Kept verbatim so a
    /// failed connect returns to settings with the input intact.
    pub manual_url: String,
    /// Media folder shared by the embedded VuIO DLNA server (restored
    /// from BuffloMusic v40; kept verbatim so a failed one-click connect
    /// returns to settings with the folder and the reason).
    #[serde(default)]
    pub media_folder: String,
    pub volume: u32,
    pub discover_timeout_ms: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "caramel".into(),
            lang: "en".into(),
            player: "auto".into(),
            manual_url: String::new(),
            media_folder: String::new(),
            volume: 80,
            discover_timeout_ms: 3000,
        }
    }
}

pub const THEMES: [&str; 10] = [
    "black",
    "dark-green",
    "navy",
    "dark-gray",
    "caramel",
    "light-gray",
    "slate",
    "beige-pink",
    "lavender",
    "clean-white",
];

impl Settings {
    pub fn clamp(&mut self) {
        if !THEMES.contains(&self.theme.as_str()) {
            self.theme = "caramel".into();
        }
        if self.lang != "ko" {
            self.lang = "en".into();
        }
        if !["auto", "mpv", "ffplay"].contains(&self.player.as_str()) {
            self.player = "auto".into();
        }
        self.volume = self.volume.min(100);
        self.discover_timeout_ms = self.discover_timeout_ms.clamp(1000, 10000);
        self.manual_url = self.manual_url.trim().to_string();
        self.media_folder = self.media_folder.trim().to_string();
    }
}

// ---------------------------------------------------------------- XML bits

pub fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(c),
        }
    }
    out
}

pub fn xml_unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        let Some(end) = tail.find(';') else {
            out.push_str(tail);
            return out;
        };
        if end > 12 {
            // Not an entity; keep the ampersand and move on.
            out.push('&');
            rest = &tail[1..];
            continue;
        }
        let ent = &tail[1..end];
        match ent {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                if let Some(c) = u32::from_str_radix(&ent[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
                {
                    out.push(c);
                }
            }
            _ if ent.starts_with('#') => {
                if let Some(c) = ent[1..].parse::<u32>().ok().and_then(char::from_u32) {
                    out.push(c);
                }
            }
            _ => {
                out.push('&');
                out.push_str(ent);
                out.push(';');
            }
        }
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

/// Local name of a possibly namespaced tag: "dc:title" -> "title",
/// "upnp:class" -> "class", "container" -> "container".
fn local_name(tag: &str) -> &str {
    tag.rsplit(':').next().unwrap_or(tag)
}

/// Find the inner text of the first element whose local name matches.
/// Handles namespaces, attributes on the open tag, and CDATA.
pub fn xml_tag_text(xml: &str, local: &str) -> Option<String> {
    let mut search = xml;
    loop {
        let lt = search.find('<')?;
        let after = &search[lt + 1..];
        if after.starts_with('/') || after.starts_with('?') || after.starts_with('!') {
            // Closing tag / PI / comment or CDATA opener: skip this '<'.
            // CDATA content is handled by the caller branch below when it
            // appears inside a matched element.
            if let Some(stripped) = after.strip_prefix("![CDATA[") {
                let end = stripped.find("]]>")?;
                search = &stripped[end + 3..];
                continue;
            }
            search = after;
            continue;
        }
        let name_end = after
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .unwrap_or(after.len());
        let name = &after[..name_end];
        if local_name(name) != local {
            search = &after[name_end..];
            continue;
        }
        let gt = after.find('>')?;
        if after[..gt].ends_with('/') {
            return Some(String::new()); // self-closing
        }
        let inner_start = lt + 1 + gt + 1;
        let rest = &search[inner_start..];
        // CDATA body.
        if let Some(stripped) = rest.trim_start().strip_prefix("<![CDATA[") {
            let end = stripped.find("]]>")?;
            return Some(stripped[..end].to_string());
        }
        // Find the matching close tag, tolerating nested same-name tags.
        let mut depth = 1usize;
        let mut scan = rest;
        let mut consumed = 0usize;
        loop {
            let p = scan.find('<')?;
            let tag = &scan[p + 1..];
            if let Some(close) = tag.strip_prefix('/') {
                let cname_end = close
                    .find(|c: char| c.is_whitespace() || c == '>')
                    .unwrap_or(close.len());
                if local_name(&close[..cname_end]) == local {
                    depth -= 1;
                    if depth == 0 {
                        return Some(xml_unescape(rest[..consumed + p].trim()));
                    }
                }
            } else if !tag.starts_with('?') && !tag.starts_with('!') {
                let oname_end = tag
                    .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                    .unwrap_or(tag.len());
                if local_name(&tag[..oname_end]) == local {
                    let gt2 = tag.find('>')?;
                    if !tag[..gt2].ends_with('/') {
                        depth += 1;
                    }
                }
            }
            consumed += p + 1;
            scan = &scan[p + 1..];
        }
    }
}

/// Inner text of every element whose local name matches (e.g. the
/// multiple <upnp:genre> values BuffloMusic joined with "; ").
pub fn xml_tag_all(xml: &str, local: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = xml;
    loop {
        // Find the next opening tag with this local name, then reuse
        // xml_tag_text on the slice starting there.
        let mut found: Option<usize> = None;
        let mut scan = rest;
        let mut offset = 0usize;
        while let Some(lt) = scan.find('<') {
            let after = &scan[lt + 1..];
            if after.starts_with('/') || after.starts_with('?') || after.starts_with('!') {
                offset += lt + 1;
                scan = after;
                continue;
            }
            let name_end = after
                .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                .unwrap_or(after.len());
            if local_name(&after[..name_end]) == local {
                found = Some(offset + lt);
                break;
            }
            offset += lt + 1 + name_end;
            scan = &after[name_end..];
        }
        let Some(start) = found else { break };
        let slice = &rest[start..];
        match xml_tag_text(slice, local) {
            Some(v) => {
                if !v.is_empty() && !out.contains(&v) {
                    out.push(v);
                }
            }
            None => break,
        }
        // Advance past this element's close tag (or just past '<').
        let close = format!(":{local}>");
        let plain = format!("</{local}>");
        let adv = [slice.find(&plain).map(|i| i + plain.len()),
                   slice.find(&close).map(|i| i + close.len())]
            .into_iter().flatten().min().unwrap_or(1);
        rest = &slice[adv.max(1)..];
    }
    out
}

/// Attribute value from one open-tag string (the part inside `< ... >`).
fn attr_value(tag_inner: &str, attr: &str) -> Option<String> {
    let mut search = tag_inner;
    loop {
        let pos = search.find(attr)?;
        // Must be a whole attribute name (preceded by whitespace).
        let before_ok = pos == 0
            || search[..pos]
                .chars()
                .last()
                .map(|c| c.is_whitespace())
                .unwrap_or(false);
        let after = &search[pos + attr.len()..];
        let after_trim = after.trim_start();
        if before_ok && after_trim.starts_with('=') {
            let v = after_trim[1..].trim_start();
            let quote = v.chars().next()?;
            if quote == '"' || quote == '\'' {
                let end = v[1..].find(quote)?;
                return Some(xml_unescape(&v[1..1 + end]));
            }
            return None;
        }
        search = &search[pos + attr.len()..];
    }
}

// ---------------------------------------------------------------- URLs

/// Split "http://host:port/path?query" into (host, port, path).
/// Only http is supported: DLNA on a LAN is plain HTTP, and refusing
/// https loudly beats silently failing.
pub fn parse_http_url(url: &str) -> Result<(String, u16, String), String> {
    let url = url.trim();
    if let Some(rest) = url.strip_prefix("https://") {
        let _ = rest;
        return Err(format!(
            "https is not supported for DLNA servers; use the http:// LAN address: {url}"
        ));
    }
    let rest = url
        .strip_prefix("http://")
        .ok_or_else(|| format!("not an http:// URL: {url}"))?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    // Strip any userinfo; DLNA servers do not use it.
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port) = if let Some(stripped) = authority.strip_prefix('[') {
        // IPv6 literal [::1]:8200
        let end = stripped.find(']').ok_or("bad IPv6 host in URL")?;
        let host = &stripped[..end];
        let port = stripped[end + 1..]
            .strip_prefix(':')
            .map(|p| p.parse::<u16>().map_err(|_| "bad port in URL".to_string()))
            .transpose()?
            .unwrap_or(80);
        (host.to_string(), port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => (
                h.to_string(),
                p.parse::<u16>()
                    .map_err(|_| "bad port in URL".to_string())?,
            ),
            _ => (authority.to_string(), 80),
        }
    };
    if host.is_empty() {
        return Err(format!("missing host in URL: {url}"));
    }
    Ok((
        host,
        port,
        if path.is_empty() {
            "/".into()
        } else {
            path.to_string()
        },
    ))
}

/// Resolve a possibly-relative UPnP URL (controlURL etc.) against the
/// device description URL (or its URLBase when present).
pub fn resolve_url(base: &str, rel: &str) -> String {
    let rel = rel.trim();
    if rel.starts_with("http://") || rel.starts_with("https://") {
        return rel.to_string();
    }
    let Ok((host, port, base_path)) = parse_http_url(base) else {
        return rel.to_string();
    };
    let authority = if host.contains(':') {
        format!("[{host}]:{port}")
    } else if port == 80 {
        host
    } else {
        format!("{host}:{port}")
    };
    if let Some(stripped) = rel.strip_prefix("//") {
        return format!("http://{stripped}");
    }
    if rel.starts_with('/') {
        return format!("http://{authority}{rel}");
    }
    // Relative to the directory of the base path.
    let dir = match base_path.rfind('/') {
        Some(i) => &base_path[..=i],
        None => "/",
    };
    format!("http://{authority}{dir}{rel}")
}

// ---------------------------------------------------------------- SSDP

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SsdpDevice {
    pub location: String,
    pub st: String,
    pub usn: String,
    pub server: String,
}

pub fn build_msearch(st: &str, mx_secs: u32) -> String {
    format!(
        "M-SEARCH * HTTP/1.1\r\n\
         HOST: 239.255.255.250:1900\r\n\
         MAN: \"ssdp:discover\"\r\n\
         MX: {mx_secs}\r\n\
         ST: {st}\r\n\
         USER-AGENT: Linux/1.0 UPnP/1.0 OMADLNA/0.1\r\n\
         \r\n"
    )
}

/// Parse one SSDP response (or NOTIFY) datagram. Returns None when there
/// is no LOCATION header (nothing we could connect to).
pub fn parse_ssdp_response(data: &[u8]) -> Option<SsdpDevice> {
    let text = String::from_utf8_lossy(data);
    let mut location = String::new();
    let mut st = String::new();
    let mut usn = String::new();
    let mut server = String::new();
    for line in text.lines() {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim().to_string();
        match name.trim().to_ascii_uppercase().as_str() {
            "LOCATION" => location = value,
            "ST" | "NT" => st = value,
            "USN" => usn = value,
            "SERVER" => server = value,
            _ => {}
        }
    }
    if location.is_empty() {
        return None;
    }
    Some(SsdpDevice {
        location,
        st,
        usn,
        server,
    })
}

/// Dedupe discovered devices by LOCATION (servers answer once per ST).
pub fn dedupe_ssdp(devices: Vec<SsdpDevice>) -> Vec<SsdpDevice> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for d in devices {
        if seen.contains(&d.location) {
            continue;
        }
        seen.push(d.location.clone());
        out.push(d);
    }
    out
}

// ---------------------------------------------------------------- device description

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ServerInfo {
    /// Device description URL (SSDP LOCATION or the manual URL).
    pub location: String,
    pub friendly_name: String,
    pub manufacturer: String,
    pub model_name: String,
    pub udn: String,
    /// Absolute ContentDirectory control URL; empty when the device has
    /// no ContentDirectory service (not a media server we can browse).
    pub control_url: String,
    pub service_type: String,
    /// Filled when description fetch/parse failed during discovery.
    #[serde(default)]
    pub error: String,
}

/// Parse a UPnP device description document and pull out the
/// ContentDirectory service. `location` is where the document came from.
pub fn parse_device_description(xml: &str, location: &str) -> Result<ServerInfo, String> {
    if !xml.contains('<') {
        return Err("device description is not XML".into());
    }
    let url_base = xml_tag_text(xml, "URLBase").filter(|s| !s.is_empty());
    let base = url_base.as_deref().unwrap_or(location);

    // Walk every <service> block and keep the ContentDirectory one.
    let mut control_url = String::new();
    let mut service_type = String::new();
    let mut search = xml;
    while let Some(pos) = search.find("<service>") {
        let block_start = pos + "<service>".len();
        let rest = &search[block_start..];
        let end = rest.find("</service>").unwrap_or(rest.len());
        let block = &rest[..end];
        let stype = xml_tag_text(block, "serviceType").unwrap_or_default();
        if stype.contains("ContentDirectory") {
            service_type = stype;
            if let Some(ctrl) = xml_tag_text(block, "controlURL") {
                control_url = resolve_url(base, &ctrl);
            }
            break;
        }
        search = &rest[end..];
    }

    let friendly = xml_tag_text(xml, "friendlyName").unwrap_or_default();
    Ok(ServerInfo {
        location: location.to_string(),
        friendly_name: if friendly.is_empty() {
            // Fall back to host:port so the list row is never blank.
            match parse_http_url(location) {
                Ok((h, p, _)) => format!("{h}:{p}"),
                Err(_) => location.to_string(),
            }
        } else {
            friendly
        },
        manufacturer: xml_tag_text(xml, "manufacturer").unwrap_or_default(),
        model_name: xml_tag_text(xml, "modelName").unwrap_or_default(),
        udn: xml_tag_text(xml, "UDN").unwrap_or_default(),
        control_url,
        service_type,
        error: String::new(),
    })
}

// ---------------------------------------------------------------- DIDL-Lite

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct DidlEntry {
    pub id: String,
    pub parent_id: String,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub album_artist: String,
    pub album: String,
    pub genre: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub year: u32,
    #[serde(default)]
    pub track_no: u32,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub suffix: String,
    #[serde(default)]
    pub content_type: String,
    /// upnp:class, e.g. object.container.storageFolder / object.item.audioItem.musicTrack
    pub class: String,
    pub is_container: bool,
    pub child_count: Option<u32>,
    /// Stream URL from <res>; empty for containers.
    pub res_url: String,
    pub protocol_info: String,
    pub duration_secs: Option<f64>,
    pub album_art: String,
}

/// "0:03:45.000" / "3:45" -> seconds.
pub fn parse_duration(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    let mut total = 0f64;
    for part in s.split(':') {
        total = total * 60.0 + part.trim().parse::<f64>().ok()?;
    }
    Some(total)
}

pub fn format_duration(secs: f64) -> String {
    if !secs.is_finite() || secs < 0.0 {
        return "-:--".into();
    }
    let t = secs.round() as u64;
    if t >= 3600 {
        format!("{}:{:02}:{:02}", t / 3600, (t % 3600) / 60, t % 60)
    } else {
        format!("{}:{:02}", t / 60, t % 60)
    }
}

/// Parse a DIDL-Lite document (the unescaped Result of Browse/Search).
pub fn parse_didl_lite(xml: &str) -> Vec<DidlEntry> {
    let mut out = Vec::new();
    let mut search = xml;
    loop {
        // Next <container ...> or <item ...> (namespaces tolerated).
        let next = ["<container", "<item"]
            .iter()
            .filter_map(|tag| search.find(tag).map(|p| (p, *tag)))
            .min_by_key(|(p, _)| *p);
        let Some((pos, tag)) = next else { break };
        let is_container = tag == "<container";
        // The character after the tag name must end the name, so that
        // e.g. <itemCount> is not mistaken for <item>.
        let after_name = &search[pos + tag.len()..];
        match after_name.chars().next() {
            Some(c) if c.is_whitespace() || c == '>' || c == '/' => {}
            _ => {
                search = &search[pos + tag.len()..];
                continue;
            }
        }
        let Some(gt) = after_name.find('>') else {
            break;
        };
        let open_tag = &after_name[..gt];
        let body_start = pos + tag.len() + gt + 1;
        let close_tag = if is_container {
            "</container>"
        } else {
            "</item>"
        };
        let (body, advance) = if open_tag.trim_end().ends_with('/') {
            ("", body_start)
        } else {
            match search[body_start..].find(close_tag) {
                Some(end) => (
                    &search[body_start..body_start + end],
                    body_start + end + close_tag.len(),
                ),
                None => break,
            }
        };

        let date = xml_tag_text(body, "date")
            .or_else(|| xml_tag_text(body, "year"))
            .or_else(|| xml_tag_text(body, "originalReleaseDate"))
            .unwrap_or_default();
        let year = date
            .as_bytes()
            .windows(4)
            .find(|w| w.iter().all(|b| b.is_ascii_digit()))
            .and_then(|w| std::str::from_utf8(w).ok())
            .and_then(|y| y.parse::<u32>().ok())
            .unwrap_or(0);
        let mut entry = DidlEntry {
            id: attr_value(open_tag, "id").unwrap_or_default(),
            parent_id: attr_value(open_tag, "parentID").unwrap_or_default(),
            title: xml_tag_text(body, "title").unwrap_or_default(),
            artist: xml_tag_text(body, "artist")
                .or_else(|| xml_tag_text(body, "creator"))
                .or_else(|| xml_tag_text(body, "author"))
                .unwrap_or_default(),
            album_artist: xml_tag_text(body, "albumArtist")
                .or_else(|| xml_tag_text(body, "albumartist"))
                .unwrap_or_default(),
            album: xml_tag_text(body, "album").unwrap_or_default(),
            // Original joined every <upnp:genre> with "; ".
            genre: xml_tag_all(body, "genre").join("; "),
            date,
            year,
            track_no: xml_tag_text(body, "originalTrackNumber")
                .or_else(|| xml_tag_text(body, "trackNumber"))
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(0),
            class: xml_tag_text(body, "class").unwrap_or_default(),
            is_container,
            child_count: attr_value(open_tag, "childCount").and_then(|v| v.parse::<u32>().ok()),
            album_art: xml_tag_text(body, "albumArtURI")
                .or_else(|| xml_tag_text(body, "albumArtUri"))
                .or_else(|| xml_tag_text(body, "icon"))
                .unwrap_or_default(),
            ..Default::default()
        };

        // Pick a <res> with the original scoring: audio protocol and an
        // audio extension score up, image/thumbnail scores down, so a
        // cover-art <res> listed first is never chosen as the stream.
        let mut res_options: Vec<(i32, String, String, Option<f64>, u64)> = Vec::new();
        let mut res_search = body;
        while let Some(res_pos) = res_search.find("<res") {
            let res_after = &res_search[res_pos + 4..];
            match res_after.chars().next() {
                Some(c) if c.is_whitespace() || c == '>' || c == '/' => {}
                _ => {
                    res_search = res_after;
                    continue;
                }
            }
            let Some(res_gt) = res_after.find('>') else {
                break;
            };
            let res_tag = &res_after[..res_gt];
            let protocol = attr_value(res_tag, "protocolInfo").unwrap_or_default();
            let duration = attr_value(res_tag, "duration").and_then(|d| parse_duration(&d));
            let mut url = String::new();
            if !res_tag.trim_end().ends_with('/') {
                let url_start = res_gt + 1;
                if let Some(url_end) = res_after[url_start..].find("</res>") {
                    url = xml_unescape(res_after[url_start..url_start + url_end].trim());
                }
            }
            if !url.is_empty() {
                let size = attr_value(res_tag, "size")
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                let lower = format!("{protocol} {url}").to_ascii_lowercase();
                let mut score = 0i32;
                if lower.contains("audio/") || lower.contains("audio:") {
                    score += 4;
                }
                if [".mp3", ".flac", ".m4a", ".ogg", ".opus", ".wav", ".aac", ".wma"]
                    .iter()
                    .any(|e| lower.contains(e))
                {
                    score += 3;
                }
                if lower.contains("image/") || lower.contains(".jpg") || lower.contains(".png") {
                    score -= 8;
                }
                res_options.push((score, url, protocol, duration, size));
            }
            res_search = &res_after[res_gt + 1..];
        }
        let chosen = res_options.iter().max_by_key(|o| o.0);
        if let Some((_, url, protocol, duration, size)) = chosen {
            entry.res_url = url.clone();
            entry.protocol_info = protocol.clone();
            entry.duration_secs = *duration;
            entry.size = *size;
            entry.content_type = protocol
                .split(':')
                .nth(2)
                .unwrap_or("")
                .to_string();
            let clean = url.split(['?', '#']).next().unwrap_or(url);
            entry.suffix = clean
                .rsplit('.')
                .next()
                .filter(|e| e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_else(|| {
                    entry
                        .content_type
                        .rsplit('/')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase()
                });
        }
        if entry.title.is_empty() {
            entry.title = entry.id.clone();
        }
        out.push(entry);
        search = &search[advance..];
    }
    out
}

// ---------------------------------------------------------------- SOAP

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BrowseResult {
    pub entries: Vec<DidlEntry>,
    pub number_returned: u32,
    pub total_matches: u32,
    pub update_id: String,
    /// Same-song copies removed by dedupe_entries (original reported it).
    #[serde(default)]
    pub duplicates: u32,
    /// True when the 5000-entry cap cut the folder short.
    #[serde(default)]
    pub truncated: bool,
}

fn soap_envelope(action: &str, inner: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
         <s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" \
         s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">\n\
         <s:Body>\n\
         <u:{action} xmlns:u=\"urn:schemas-upnp-org:service:ContentDirectory:1\">\n\
         {inner}\n\
         </u:{action}>\n\
         </s:Body>\n\
         </s:Envelope>"
    )
}

pub fn soap_action_header(action: &str) -> String {
    format!("\"urn:schemas-upnp-org:service:ContentDirectory:1#{action}\"")
}

pub fn build_browse_soap(object_id: &str, starting_index: u32, requested_count: u32) -> String {
    soap_envelope(
        "Browse",
        &format!(
            "<ObjectID>{}</ObjectID>\n\
             <BrowseFlag>BrowseDirectChildren</BrowseFlag>\n\
             <Filter>*</Filter>\n\
             <StartingIndex>{starting_index}</StartingIndex>\n\
             <RequestedCount>{requested_count}</RequestedCount>\n\
             <SortCriteria></SortCriteria>",
            xml_escape(object_id)
        ),
    )
}

/// Search criteria for a title/artist/album substring search. Servers
/// that do not implement Search answer with a SOAP fault (701/402),
/// which the UI reports instead of pretending.
pub fn search_criteria(query: &str) -> String {
    // Quotes would break the criteria string literal; drop them. The
    // whole criteria is XML-escaped once by build_search_soap.
    let q = query.trim().replace('"', "");
    format!(
        "(dc:title contains \"{q}\" or upnp:artist contains \"{q}\" or upnp:album contains \"{q}\")"
    )
}

pub fn build_search_soap(
    container_id: &str,
    query: &str,
    starting_index: u32,
    requested_count: u32,
) -> String {
    soap_envelope(
        "Search",
        &format!(
            "<ContainerID>{}</ContainerID>\n\
             <SearchCriteria>{}</SearchCriteria>\n\
             <Filter>*</Filter>\n\
             <StartingIndex>{starting_index}</StartingIndex>\n\
             <RequestedCount>{requested_count}</RequestedCount>\n\
             <SortCriteria></SortCriteria>",
            xml_escape(container_id),
            // Criteria already contains escaped query text; escape the
            // whole thing once more for the SOAP body.
            xml_escape(&search_criteria(query))
        ),
    )
}

pub fn build_search_caps_soap() -> String {
    soap_envelope("GetSearchCapabilities", "")
}

/// Extract a human-readable SOAP fault, if the response is one.
pub fn parse_soap_fault(xml: &str) -> Option<String> {
    if !xml.contains("Fault") {
        return None;
    }
    let code = xml_tag_text(xml, "errorCode").unwrap_or_default();
    let desc = xml_tag_text(xml, "errorDescription")
        .filter(|s| !s.is_empty())
        .or_else(|| xml_tag_text(xml, "faultstring"))
        .unwrap_or_default();
    if code.is_empty() && desc.is_empty() {
        return Some("SOAP fault (no detail)".into());
    }
    Some(format!("UPnP error {code}: {desc}").trim().to_string())
}

/// Parse a Browse/Search SOAP response into entries + counts.
pub fn parse_browse_response(xml: &str) -> Result<BrowseResult, String> {
    if let Some(fault) = parse_soap_fault(xml) {
        return Err(fault);
    }
    let result = xml_tag_text(xml, "Result")
        .ok_or_else(|| "no <Result> in ContentDirectory response".to_string())?;
    // Result is DIDL-Lite escaped once in the SOAP body; xml_tag_text
    // already unescaped it. Some servers double-escape: unescape again
    // when it still looks escaped.
    let didl = if result.contains("&lt;") {
        xml_unescape(&result)
    } else {
        result
    };
    Ok(BrowseResult {
        entries: parse_didl_lite(&didl),
        number_returned: xml_tag_text(xml, "NumberReturned")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0),
        total_matches: xml_tag_text(xml, "TotalMatches")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0),
        update_id: xml_tag_text(xml, "UpdateID").unwrap_or_default(),
        duplicates: 0,
        truncated: false,
    })
}

/// True when the GetSearchCapabilities answer says search is usable
/// (a non-empty capability list). Empty/missing means "not supported".
pub fn search_supported(caps_response_xml: &str) -> bool {
    if parse_soap_fault(caps_response_xml).is_some() {
        return false;
    }
    xml_tag_text(caps_response_xml, "SearchCaps")
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

// ---------------------------------------------------------------- queue

/// Next index in a queue of `len`, or None at the end (no wrap: playback
/// stops at the last track unless the user picks another).
pub fn next_index(current: Option<usize>, len: usize) -> Option<usize> {
    match current {
        Some(i) if i + 1 < len => Some(i + 1),
        None if len > 0 => Some(0),
        _ => None,
    }
}

pub fn prev_index(current: Option<usize>, len: usize) -> Option<usize> {
    match current {
        Some(i) if i > 0 && len > 0 => Some(i - 1),
        _ => None,
    }
}


/// Parse a Browse/Search response and resolve relative stream/cover URLs
/// against the ContentDirectory control URL. The split v1-v3 skipped this
/// (the original resolve()d both), so servers that hand out relative
/// <res> URLs produced tracks that could not play at all.
pub fn parse_browse_response_with_base(
    xml: &str,
    control_url: &str,
) -> Result<BrowseResult, String> {
    let mut result = parse_browse_response(xml)?;
    for e in &mut result.entries {
        if !e.res_url.is_empty() {
            e.res_url = resolve_url(control_url, &e.res_url);
        }
        if !e.album_art.is_empty() {
            e.album_art = resolve_url(control_url, &e.album_art);
        }
    }
    Ok(result)
}

// ------------------------------------------------- duplicate removal
// Ported from BuffloMusic v40 vuio.rs dedupe_items (v0.14.0): copies of
// the same song differing by 1-5s of duration, feat. credits, an
// "Artist - Title" prefix or bracketed suffixes are one song; keep the
// best copy (lossless > larger file > has cover). A live version with a
// very different duration stays. Containers dedupe by normalized title.

fn norm_text(v: &str) -> String {
    v.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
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
        if let Some(i) = lower.find(pat) {
            return v[..i].to_string();
        }
    }
    v.to_string()
}

fn song_key_parts(e: &DidlEntry) -> (String, String, u64) {
    let mut artist = e.artist.clone();
    if artist.trim().is_empty() {
        artist = e.album_artist.clone();
    }
    let mut title = e.title.clone();
    if let Some((head, tail)) = e.title.split_once(" - ") {
        if artist.trim().is_empty() {
            artist = head.to_string();
        }
        if norm_text(head) == norm_text(&artist) {
            title = tail.to_string();
        }
    }
    (
        norm_text(&strip_feat(&strip_brackets(&title))),
        norm_text(&strip_feat(&strip_brackets(&artist))),
        e.duration_secs.map(|d| d.round() as u64).unwrap_or(0),
    )
}

fn copy_score(e: &DidlEntry) -> (u8, u64, u8) {
    let lossless = matches!(e.suffix.as_str(), "flac" | "wav" | "ape" | "mka") as u8;
    let cover = (!e.album_art.is_empty()) as u8;
    (lossless, e.size, cover)
}

/// Remove same-song copies; returns (kept, removed_count).
pub fn dedupe_entries(entries: Vec<DidlEntry>) -> (Vec<DidlEntry>, u32) {
    let mut out: Vec<DidlEntry> = Vec::new();
    let mut keys: Vec<(String, String, u64)> = Vec::new();
    let mut dir_seen: Vec<String> = Vec::new();
    let mut duplicates = 0u32;
    for entry in entries {
        if entry.is_container {
            let key = norm_text(&entry.title);
            if dir_seen.contains(&key) {
                duplicates += 1;
            } else {
                dir_seen.push(key);
                out.push(entry);
            }
            continue;
        }
        let (title, artist, dur) = song_key_parts(&entry);
        if title.is_empty() {
            keys.push((title, artist, dur));
            out.push(entry);
            continue;
        }
        let mut found: Option<usize> = None;
        for (i, (t, a, d)) in keys.iter().enumerate() {
            if *t != title {
                continue;
            }
            let artist_ok = a.is_empty()
                || artist.is_empty()
                || *a == artist
                || a.contains(&artist)
                || artist.contains(a.as_str());
            if !artist_ok {
                continue;
            }
            let dur_ok = *d == 0 || dur == 0 || d.abs_diff(dur) <= 5;
            if dur_ok {
                found = Some(i);
                break;
            }
        }
        match found {
            Some(i) => {
                duplicates += 1;
                let mut song_idx = 0usize;
                for existing in out.iter_mut() {
                    if existing.is_container {
                        continue;
                    }
                    if song_idx == i {
                        if copy_score(&entry) > copy_score(existing) {
                            *existing = entry;
                            keys[i] = (title, artist, dur);
                        }
                        break;
                    }
                    song_idx += 1;
                }
            }
            None => {
                keys.push((title, artist, dur));
                out.push(entry);
            }
        }
    }
    (out, duplicates)
}

// ------------------------------------------------- manual URL help

/// Candidate device-description URLs for what the user typed in
/// settings. Accepts a bare host:port (no scheme, no path) - the split
/// v1-v3 required the exact description URL, so typing the server
/// address alone always failed. The typed URL itself is tried first;
/// common description paths follow when no path was given.
pub fn manual_url_candidates(input: &str) -> Vec<String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Vec::new();
    }
    let with_scheme = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("http://{raw}")
    };
    let mut out = vec![with_scheme.clone()];
    if let Ok((_host, _port, path)) = parse_http_url(&with_scheme) {
        if path == "/" {
            let base = with_scheme.trim_end_matches('/');
            for p in [
                "/description.xml",
                "/rootDesc.xml",
                "/desc.xml",
                "/device.xml",
                "/upnp/description.xml",
                "/dlna/description.xml",
            ] {
                out.push(format!("{base}{p}"));
            }
        }
    }
    out
}
