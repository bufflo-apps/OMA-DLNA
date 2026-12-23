#!/usr/bin/env bash
# BuffloSonic 빠른 테스트 빌드/실행 (AppImage 없이)
#   ./build-release.sh            cargo build --release 만
#   ./build-release.sh --run      빌드 후 실행
#   ./build-release.sh --run-only 이미 빌드된 실행 파일만 실행
#
# v3: BuffloZip 등 다른 AppImage에서 실행하면 그 마운트(/tmp/.mount_*)를
# 가리키는 환경변수를 물려받아 WebKitGTK가 GStreamer 플러그인
# (appsink/autoaudiosink)과 fcitx 입력기 모듈을 못 찾아 재생이 안 됐다.
# 실행 전에 그런 환경변수를 걷어낸다. 앱 본체도 시작 시 같은 정리를 한다.
set -euo pipefail
cd "$(dirname "$0")"

clean_env() {
  local var val kept e
  for var in GST_PLUGIN_PATH GST_PLUGIN_SYSTEM_PATH GST_PLUGIN_SYSTEM_PATH_1_0 \
             LD_LIBRARY_PATH XDG_DATA_DIRS GTK_PATH; do
    val="${!var:-}"; [ -n "$val" ] || continue
    kept=""
    local IFS=:
    for e in $val; do
      case "$e" in */.mount_*|/tmp/.mount*) ;; *) [ -n "$e" ] && kept="${kept:+$kept:}$e" ;; esac
    done
    if [ -n "$kept" ]; then export "$var=$kept"; else unset "$var"; fi
  done
  for var in GST_PLUGIN_SCANNER GST_REGISTRY GST_REGISTRY_1_0 \
             GTK_IM_MODULE_FILE GDK_PIXBUF_MODULE_FILE GIO_MODULE_DIR \
             WEBKIT_EXEC_PATH WEBKIT_INJECTED_BUNDLE_PATH; do
    val="${!var:-}"
    case "$val" in */.mount_*|/tmp/.mount*) unset "$var" ;; esac
  done
  export GST_REGISTRY_FORK=yes
}

check_gst() {
  # 재생은 WebKitGTK가 GStreamer로 한다. 플러그인이 없으면 소리가 안 난다.
  if command -v gst-inspect-1.0 >/dev/null 2>&1; then
    local missing=""
    for el in appsink autoaudiosink; do
      gst-inspect-1.0 "$el" >/dev/null 2>&1 || missing="$missing $el"
    done
    if [ -n "$missing" ]; then
      echo "주의: GStreamer 요소 없음:$missing — 재생이 안 됩니다."
      echo "  Ubuntu: sudo apt install -y gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-libav gstreamer1.0-pulseaudio"
      echo "  Arch:   sudo pacman -S --needed gst-plugins-base gst-plugins-good gst-plugins-bad gst-plugins-ugly gst-libav gst-plugin-pipewire"
    fi
  fi
}

find_bin() {
  local cand
  for cand in \
    "${CARGO_TARGET_DIR:-}/release/bufflosonic" \
    "$HOME/.cache/cargo-target/release/bufflosonic" \
    "/mnt/data/z/.cache/cargo-target/release/bufflosonic" \
    "src-tauri/target/release/bufflosonic" \
    "target/release/bufflosonic"; do
    [ -n "$cand" ] && [ -x "$cand" ] && { printf '%s\n' "$cand"; return 0; }
  done
  # cargo metadata의 실제 target 폴더
  local td
  td="$(cd src-tauri && cargo metadata --format-version 1 --no-deps 2>/dev/null \
        | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p' | head -1)"
  [ -n "$td" ] && [ -x "$td/release/bufflosonic" ] && { printf '%s\n' "$td/release/bufflosonic"; return 0; }
  return 1
}

case "${1:-}" in
  --run-only) ;;
  --run|"") (cd src-tauri && cargo build --release) ;;
  *) echo "사용법: $0 [--run|--run-only]"; exit 1 ;;
esac

if [ "${1:-}" = "--run" ] || [ "${1:-}" = "--run-only" ]; then
  BIN="$(find_bin)" || { echo "실행 파일을 못 찾았어요. 먼저 ./build-release.sh 로 빌드하세요."; exit 1; }
  echo "실행 파일: $BIN"
  clean_env
  check_gst
  exec "$BIN"
fi
echo "빌드 완료. 실행: ./build-release.sh --run-only"
