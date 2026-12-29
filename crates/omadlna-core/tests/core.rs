use omadlna_core::*;

const SSDP_OK: &[u8] = b"HTTP/1.1 200 OK\r\n\
CACHE-CONTROL: max-age=1800\r\n\
LOCATION: http://192.168.0.10:8200/rootDesc.xml\r\n\
SERVER: Linux/5.0 UPnP/1.0 MiniDLNA/1.3.0\r\n\
ST: urn:schemas-upnp-org:device:MediaServer:1\r\n\
USN: uuid:1234-5678::urn:schemas-upnp-org:device:MediaServer:1\r\n\
\r\n";

#[test]
fn ssdp_response_parses_location_st_usn() {
    let d = parse_ssdp_response(SSDP_OK).expect("device");
    assert_eq!(d.location, "http://192.168.0.10:8200/rootDesc.xml");
    assert_eq!(d.st, "urn:schemas-upnp-org:device:MediaServer:1");
    assert!(d.usn.starts_with("uuid:1234-5678"));
    assert!(d.server.contains("MiniDLNA"));
}

#[test]
fn ssdp_without_location_is_none_and_dedupe_by_location() {
    assert!(parse_ssdp_response(b"HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\n\r\n").is_none());
    let a = parse_ssdp_response(SSDP_OK).unwrap();
    let mut b = a.clone();
    b.st = "urn:schemas-upnp-org:service:ContentDirectory:1".into();
    let mut c = a.clone();
    c.location = "http://192.168.0.11:49152/desc.xml".into();
    let out = dedupe_ssdp(vec![a, b, c]);
    assert_eq!(out.len(), 2);
}

#[test]
fn msearch_message_shape() {
    let m = build_msearch("urn:schemas-upnp-org:device:MediaServer:1", 2);
    assert!(m.starts_with("M-SEARCH * HTTP/1.1\r\n"));
    assert!(m.contains("HOST: 239.255.255.250:1900"));
    assert!(m.contains("MAN: \"ssdp:discover\""));
    assert!(m.contains("ST: urn:schemas-upnp-org:device:MediaServer:1"));
    assert!(m.ends_with("\r\n\r\n"));
}

const DEVICE_DESC: &str = r#"<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
 <specVersion><major>1</major><minor>0</minor></specVersion>
 <device>
  <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
  <friendlyName>Bufflo NAS &amp; Music</friendlyName>
  <manufacturer>Example</manufacturer>
  <modelName>ReadyMedia</modelName>
  <UDN>uuid:1234-5678</UDN>
  <serviceList>
   <service>
    <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
    <serviceId>urn:upnp-org:serviceId:ConnectionManager</serviceId>
    <controlURL>/ctl/CM</controlURL>
   </service>
   <service>
    <serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>
    <serviceId>urn:upnp-org:serviceId:ContentDirectory</serviceId>
    <controlURL>/ctl/CD</controlURL>
    <eventSubURL>/evt/CD</eventSubURL>
   </service>
  </serviceList>
 </device>
</root>"#;

#[test]
fn device_description_finds_content_directory() {
    let s = parse_device_description(DEVICE_DESC, "http://192.168.0.10:8200/rootDesc.xml")
        .expect("server");
    assert_eq!(s.friendly_name, "Bufflo NAS & Music");
    assert_eq!(s.model_name, "ReadyMedia");
    assert_eq!(s.control_url, "http://192.168.0.10:8200/ctl/CD");
    assert!(s.service_type.contains("ContentDirectory"));
}

#[test]
fn device_description_relative_control_and_urlbase() {
    let xml = DEVICE_DESC.replace("/ctl/CD", "ctl/CD");
    let s = parse_device_description(&xml, "http://192.168.0.10:8200/upnp/rootDesc.xml").unwrap();
    assert_eq!(s.control_url, "http://192.168.0.10:8200/upnp/ctl/CD");

    let with_base = DEVICE_DESC.replace(
        "<device>",
        "<URLBase>http://192.168.0.10:9999/base/</URLBase><device>",
    );
    let s = parse_device_description(&with_base, "http://192.168.0.10:8200/rootDesc.xml").unwrap();
    assert_eq!(s.control_url, "http://192.168.0.10:9999/ctl/CD");
}

#[test]
fn resolve_url_variants() {
    assert_eq!(
        resolve_url("http://h:1/a/b.xml", "http://other/x"),
        "http://other/x"
    );
    assert_eq!(resolve_url("http://h:1/a/b.xml", "/ctl"), "http://h:1/ctl");
    assert_eq!(resolve_url("http://h/a/b.xml", "ctl"), "http://h/a/ctl");
    assert_eq!(
        resolve_url("http://h/a/b.xml", "//x:2/ctl"),
        "http://x:2/ctl"
    );
}

const DIDL: &str = r#"<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"
 xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">
 <container id="64" parentID="0" restricted="1" childCount="12">
  <dc:title>Music</dc:title>
  <upnp:class>object.container.storageFolder</upnp:class>
 </container>
 <item id="1001" parentID="64" restricted="1">
  <dc:title>Home &amp; Away</dc:title>
  <upnp:artist>Cameron Whitcomb</upnp:artist>
  <upnp:album>Quitter</upnp:album>
  <upnp:genre>Country</upnp:genre>
  <upnp:class>object.item.audioItem.musicTrack</upnp:class>
  <upnp:albumArtURI>http://192.168.0.10:8200/art/1001.jpg</upnp:albumArtURI>
  <res protocolInfo="http-get:*:audio/mpeg:*" duration="0:03:45.000" size="9000000">http://192.168.0.10:8200/MediaItems/1001.mp3</res>
 </item>
 <item id="1002" parentID="64" restricted="1">
  <dc:title>No Duration Song</dc:title>
  <dc:creator>Someone</dc:creator>
  <upnp:class>object.item.audioItem.musicTrack</upnp:class>
  <res protocolInfo="http-get:*:audio/flac:*">http://192.168.0.10:8200/MediaItems/1002.flac?a=1&amp;b=2</res>
 </item>
</DIDL-Lite>"#;

#[test]
fn didl_lite_parses_container_and_tracks() {
    let entries = parse_didl_lite(DIDL);
    assert_eq!(entries.len(), 3);
    assert!(entries[0].is_container);
    assert_eq!(entries[0].title, "Music");
    assert_eq!(entries[0].child_count, Some(12));

    let t = &entries[1];
    assert!(!t.is_container);
    assert_eq!(t.title, "Home & Away");
    assert_eq!(t.artist, "Cameron Whitcomb");
    assert_eq!(t.album, "Quitter");
    assert_eq!(t.duration_secs, Some(225.0));
    assert_eq!(t.res_url, "http://192.168.0.10:8200/MediaItems/1001.mp3");
    assert!(t.protocol_info.contains("audio/mpeg"));
    assert!(t.album_art.ends_with("1001.jpg"));

    // creator fallback + entity in res URL + no duration
    assert_eq!(entries[2].artist, "Someone");
    assert_eq!(entries[2].duration_secs, None);
    assert!(entries[2].res_url.ends_with("a=1&b=2"));
}

fn soap_wrap(result_didl: &str, returned: u32, total: u32) -> String {
    format!(
        r#"<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
 <s:Body>
  <u:BrowseResponse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1">
   <Result>{}</Result>
   <NumberReturned>{returned}</NumberReturned>
   <TotalMatches>{total}</TotalMatches>
   <UpdateID>7</UpdateID>
  </u:BrowseResponse>
 </s:Body>
</s:Envelope>"#,
        xml_escape(result_didl)
    )
}

#[test]
fn browse_response_unescapes_result() {
    let r = parse_browse_response(&soap_wrap(DIDL, 3, 3)).expect("browse");
    assert_eq!(r.entries.len(), 3);
    assert_eq!(r.number_returned, 3);
    assert_eq!(r.total_matches, 3);
    assert_eq!(r.update_id, "7");
    assert_eq!(r.entries[1].title, "Home & Away");
}

#[test]
fn browse_response_double_escaped_and_cdata() {
    let double = soap_wrap(&xml_escape(DIDL), 3, 3);
    // soap_wrap escapes once more, so Result is double-escaped overall.
    let r = parse_browse_response(&double).expect("double escaped");
    assert_eq!(r.entries.len(), 3);

    let cdata = format!(
        "<s:Envelope><s:Body><u:BrowseResponse><Result><![CDATA[{DIDL}]]></Result>\
         <NumberReturned>3</NumberReturned><TotalMatches>3</TotalMatches>\
         </u:BrowseResponse></s:Body></s:Envelope>"
    );
    let r = parse_browse_response(&cdata).expect("cdata");
    assert_eq!(r.entries.len(), 3);
}

#[test]
fn soap_fault_is_an_error_with_code() {
    let fault = r#"<s:Envelope><s:Body><s:Fault>
      <faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring>
      <detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0">
      <errorCode>701</errorCode><errorDescription>No such object</errorDescription>
      </UPnPError></detail></s:Fault></s:Body></s:Envelope>"#;
    let err = parse_browse_response(fault).unwrap_err();
    assert!(err.contains("701"), "{err}");
    assert!(err.contains("No such object"), "{err}");
}

#[test]
fn browse_and_search_soap_bodies() {
    let b = build_browse_soap("64", 0, 200);
    assert!(b.contains("<u:Browse "));
    assert!(b.contains("<ObjectID>64</ObjectID>"));
    assert!(b.contains("<BrowseFlag>BrowseDirectChildren</BrowseFlag>"));
    assert!(b.contains("<RequestedCount>200</RequestedCount>"));
    assert_eq!(
        soap_action_header("Browse"),
        "\"urn:schemas-upnp-org:service:ContentDirectory:1#Browse\""
    );

    // Query with XML specials + a quote: escaped once, quote dropped.
    let s = build_search_soap("0", "a & \"b\"", 0, 100);
    assert!(s.contains("<u:Search "));
    assert!(s.contains("dc:title contains &quot;a &amp; b&quot;"), "{s}");
    assert!(!s.contains("&amp;amp;"), "double escaped: {s}");
}

#[test]
fn search_capabilities_detection() {
    let yes = "<u:GetSearchCapabilitiesResponse><SearchCaps>dc:title,upnp:artist</SearchCaps></u:GetSearchCapabilitiesResponse>";
    assert!(search_supported(yes));
    let no = "<u:GetSearchCapabilitiesResponse><SearchCaps></SearchCaps></u:GetSearchCapabilitiesResponse>";
    assert!(!search_supported(no));
    assert!(!search_supported(
        "<s:Fault><faultstring>x</faultstring></s:Fault>"
    ));
}

#[test]
fn duration_parse_and_format() {
    assert_eq!(parse_duration("0:03:45.000"), Some(225.0));
    assert_eq!(parse_duration("1:02:03"), Some(3723.0));
    assert_eq!(parse_duration("3:45"), Some(225.0));
    assert_eq!(parse_duration(""), None);
    assert_eq!(parse_duration("abc"), None);
    assert_eq!(format_duration(225.0), "3:45");
    assert_eq!(format_duration(3723.0), "1:02:03");
    assert_eq!(format_duration(-1.0), "-:--");
}

#[test]
fn http_url_parse_and_https_refusal() {
    assert_eq!(
        parse_http_url("http://192.168.0.10:8200/rootDesc.xml").unwrap(),
        ("192.168.0.10".into(), 8200, "/rootDesc.xml".into())
    );
    assert_eq!(parse_http_url("http://nas.local").unwrap().1, 80);
    assert!(parse_http_url("https://nas.local/desc").is_err());
    assert!(parse_http_url("nas.local/desc").is_err());
}

#[test]
fn queue_next_prev_no_wrap() {
    assert_eq!(next_index(None, 3), Some(0));
    assert_eq!(next_index(Some(0), 3), Some(1));
    assert_eq!(next_index(Some(2), 3), None);
    assert_eq!(next_index(Some(0), 0), None);
    assert_eq!(prev_index(Some(2), 3), Some(1));
    assert_eq!(prev_index(Some(0), 3), None);
}

#[test]
fn settings_clamp() {
    let mut s = Settings {
        theme: "nope".into(),
        lang: "fr".into(),
        player: "vlc".into(),
        volume: 250,
        discover_timeout_ms: 99999,
        manual_url: "  http://x/desc  ".into(),
        media_folder: "  /home/z/Music  ".into(),
    };
    s.clamp();
    assert_eq!(s.theme, "caramel");
    assert_eq!(s.lang, "en");
    assert_eq!(s.player, "auto");
    assert_eq!(s.volume, 100);
    assert_eq!(s.discover_timeout_ms, 10000);
    assert_eq!(s.manual_url, "http://x/desc");
    assert_eq!(s.media_folder, "/home/z/Music");
}

#[test]
fn didl_prefers_audio_res_over_thumbnail() {
    let didl = r#"<DIDL-Lite><item id="9" parentID="1">
      <dc:title>Song</dc:title>
      <res protocolInfo="http-get:*:image/jpeg:DLNA.ORG_PN=JPEG_TN">http://h/thumb.jpg</res>
      <res protocolInfo="http-get:*:audio/mpeg:*" duration="0:02:00">http://h/song.mp3</res>
    </item></DIDL-Lite>"#;
    let entries = parse_didl_lite(didl);
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].res_url, "http://h/song.mp3");
    assert_eq!(entries[0].duration_secs, Some(120.0));
}


// ---- v4 restoration tests (BuffloMusic v40 parity) ----

#[test]
fn manual_url_candidates_accept_bare_host() {
    // Bare host:port (what a user naturally types) must expand to the
    // common description paths; v1-v3 failed this outright.
    let c = manual_url_candidates("192.168.0.10:8200");
    assert_eq!(c[0], "http://192.168.0.10:8200");
    assert!(c.contains(&"http://192.168.0.10:8200/rootDesc.xml".to_string()));
    assert!(c.contains(&"http://192.168.0.10:8200/description.xml".to_string()));
    // Exact description URL stays a single candidate.
    let c = manual_url_candidates("http://192.168.0.10:8200/rootDesc.xml");
    assert_eq!(c, vec!["http://192.168.0.10:8200/rootDesc.xml".to_string()]);
    assert!(manual_url_candidates("  ").is_empty());
}

#[test]
fn browse_response_resolves_relative_res_and_cover() {
    // Servers that hand out relative <res>/albumArtURI: v1-v3 left them
    // relative and playback failed; the original resolved both.
    let didl = r#"<DIDL-Lite><item id="42" parentID="m">
      <dc:title>Angel &amp; Mine</dc:title>
      <upnp:artist>Odhran Murphy</upnp:artist>
      <upnp:albumArtist>Odhran Murphy</upnp:albumArtist>
      <upnp:album>Angel of Mine</upnp:album>
      <upnp:genre>Folk</upnp:genre><upnp:genre>Country</upnp:genre>
      <dc:date>2025-03-01</dc:date>
      <upnp:albumArtURI>/art/42.jpg</upnp:albumArtURI>
      <upnp:originalTrackNumber>3</upnp:originalTrackNumber>
      <res protocolInfo="http-get:*:image/jpeg:*">/art.jpg</res>
      <res protocolInfo="http-get:*:audio/mpeg:*" duration="0:03:24.5" size="12345">/song.mp3</res>
    </item></DIDL-Lite>"#;
    let xml = soap_wrap(didl, 1, 1);
    let r = parse_browse_response_with_base(&xml, "http://192.168.0.2:8080/control/ContentDirectory")
        .expect("browse");
    let song = &r.entries[0];
    assert_eq!(song.res_url, "http://192.168.0.2:8080/song.mp3");
    assert_eq!(song.album_art, "http://192.168.0.2:8080/art/42.jpg");
    assert_eq!(song.genre, "Folk; Country");
    assert_eq!(song.year, 2025);
    assert_eq!(song.track_no, 3);
    assert_eq!(song.size, 12345);
    assert_eq!(song.suffix, "mp3");
    assert_eq!(song.content_type, "audio/mpeg");
    assert_eq!(song.album_artist, "Odhran Murphy");
}

#[test]
fn dedupe_five_copies_to_one() {
    // Original vuio.rs test, ported: 5 copies (duration +-3s, feat.,
    // artist prefix, brackets, no artist) collapse to the lossless one;
    // a much longer live version and another singer's same-title stay.
    let mk = |id: &str, title: &str, artist: &str, dur: f64, suffix: &str, size: u64| DidlEntry {
        id: id.into(),
        title: title.into(),
        artist: artist.into(),
        album: "A".into(),
        duration_secs: Some(dur),
        suffix: suffix.into(),
        size,
        res_url: format!("http://x/{id}"),
        ..Default::default()
    };
    let items = vec![
        mk("1", "Alibi", "Ella Henderson", 204.0, "mp3", 5_000_000),
        mk("2", "Alibi (feat. Rudimental)", "Ella Henderson feat. Rudimental", 205.0, "mp3", 6_000_000),
        mk("3", "Ella Henderson - Alibi (Official Visualiser)", "Ella Henderson", 207.0, "mp3", 4_000_000),
        mk("4", "Alibi", "", 203.0, "mp3", 5_500_000),
        mk("5", "Alibi", "Ella Henderson", 204.0, "flac", 25_000_000),
        mk("6", "Alibi (Live)", "Ella Henderson", 260.0, "mp3", 7_000_000),
        mk("7", "Alibi", "Other Singer", 204.0, "mp3", 5_000_000),
    ];
    let (out, dups) = dedupe_entries(items);
    assert_eq!(dups, 4);
    assert_eq!(out.len(), 3);
    assert_eq!(out[0].id, "5");
}
