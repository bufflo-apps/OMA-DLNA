#!/usr/bin/env bash
# BuffloSonic AppImage 빌드 스크립트 (Ubuntu / Arch Linux)
# 사용법:
#   ./build-appimage.sh              빌드만
#   ./build-appimage.sh --install    빌드 후 ~/.local 에 설치까지
#   ./build-appimage.sh --install-deps   필요한 패키지까지 설치 (apt/pacman)
#   ./build-appimage.sh --install --no-default   설치하되 기본 앱은 안 바꿈
#
# v83: PC에서 "failed to run linuxdeploy" 로 번들 단계만 실패한 문제 대응.
#   - productName 을 단순한 이름(BuffloSonic)으로 유지
#     (공백·괄호가 AppImage 파일명/desktop 파일에 들어가 linuxdeploy가 깨질 수 있음.
#      창 제목·화면 표시도 BuffloSonic)
#   - linuxdeploy 필요 패키지(libfuse2t64, desktop-file-utils, squashfs-tools 등) 추가
#   - APPIMAGE_EXTRACT_AND_RUN=1, NO_STRIP=1 로 FUSE/strip 때문에 죽지 않게 함
#   - 실패하면 verbose 로그를 build-appimage.log 에 남기고 마지막 부분을 보여줌
#   - CARGO_TARGET_DIR 를 쓰는 환경(~/.cache/cargo-target 등)에서도 결과물을 찾음
# v84: appimagetool이 아이콘 권한 0660(rw-rw----)을 거부해 실패한 문제 대응.
#   - umask 022 로 새로 만들어지는 파일이 누구나 읽을 수 있게 함
#   - 빌드 전에 src-tauri/icons 전체에 chmod a+r
#   - 이전 bundle/appimage 폴더(AppDir 캐시, 옛 desktop 파일 포함)를
#     지우고 새로 번들함
# v85: 빌드는 성공했는데(~/.cache/cargo-target에 완성) 스크립트가
#   src-tauri/target만 보고 못 찾은 문제 대응.
#   CARGO_TARGET_DIR 환경변수, ~/.cargo/config.toml의 target-dir,
#   ~/.cache/cargo-target 순으로 실제 target 폴더를 찾아 결과물을 찾고,
#   그래도 없으면 빌드 로그의 완성 경로를 씀. 찾은 파일로 --install까지 이어짐.
# v87: 공유 cargo target 폴더(~/.cache/cargo-target 등)에 BuffloSRVR_*.AppImage가
#   같이 있어도 BuffloSonic_*.AppImage만 고르고, 빌드 전 정리도 BuffloSonic
#   AppDir와 BuffloSonic_*.AppImage만 지움 (SRVR 결과물은 건드리지 않음).
#   빌드 로그 폴백도 BuffloSonic_ 패턴만 씀.
set -euo pipefail
umask 022
cd "$(dirname "$0")"

INSTALL=0
INSTALL_DEPS=0
NO_DEFAULT=""
for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=1 ;;
    --install-deps) INSTALL_DEPS=1 ;;
    --no-default) NO_DEFAULT="--no-default" ;;
    *) echo "모르는 옵션: $arg (--install / --install-deps / --no-default)"; exit 1 ;;
  esac
done

# --- AppImage 결과물 찾기 ---
# target 폴더는 환경마다 다릅니다. 아래 순서로 후보를 모아 찾습니다.
#   1) CARGO_TARGET_DIR 환경변수
#   2) ~/.cargo/config.toml(.cargo/config)의 [build] target-dir
#   3) ~/.cache/cargo-target
#   4) 프로젝트 .cargo/config.toml의 target-dir, src-tauri/target, target
# 그래도 없으면 build-appimage.log에 찍힌 "Finished 1 bundle at:" 경로를 씁니다.
TARGET_CANDIDATES=()

expand_home_path() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "${1#~/}" ;;
    '$HOME') printf '%s\n' "$HOME" ;;
    '$HOME/'*) printf '%s/%s\n' "$HOME" "${1#\$HOME/}" ;;
    *) printf '%s\n' "$1" ;;
  esac
}

# $1: 경로, $2: 상대경로일 때 기준 폴더 (생략 시 현재 폴더)
add_target_candidate() {
  local dir
  [ -n "${1:-}" ] || return 0
  dir="$(expand_home_path "$1")"
  case "$dir" in
    /*) ;;
    *) dir="${2:-$(pwd)}/$dir" ;;
  esac
  local existing
  for existing in "${TARGET_CANDIDATES[@]:-}"; do
    [ "$existing" = "$dir" ] && return 0
  done
  TARGET_CANDIDATES+=("$dir")
}

# cargo config 파일에서 [build] target-dir 값만 뽑습니다.
config_target_dir() {
  [ -f "$1" ] || return 0
  awk '
    /^[[:space:]]*\[[^]]+\]/ {
      section = $0
      gsub(/[[:space:]\[\]]/, "", section)
      in_build = (section == "build")
      next
    }
    in_build && /^[[:space:]]*target-dir[[:space:]]*=/ {
      if (match($0, /"[^"]*"/) || match($0, /'\''[^'\'']*'\''/)) {
        print substr($0, RSTART + 1, RLENGTH - 2)
        exit
      }
    }
  ' "$1"
}

collect_target_candidates() {
  TARGET_CANDIDATES=()
  add_target_candidate "${CARGO_TARGET_DIR:-}"
  local cfg value
  for cfg in "$HOME/.cargo/config.toml" "$HOME/.cargo/config"; do
    value="$(config_target_dir "$cfg")"
    [ -n "$value" ] && add_target_candidate "$value" "$HOME"
  done
  add_target_candidate "$HOME/.cache/cargo-target"
  for cfg in ".cargo/config.toml" ".cargo/config" \
             "src-tauri/.cargo/config.toml" "src-tauri/.cargo/config"; do
    value="$(config_target_dir "$cfg")"
    if [ -n "$value" ]; then
      # config의 상대경로는 .cargo 폴더의 부모 폴더 기준입니다.
      add_target_candidate "$value" "$(cd "$(dirname "$cfg")/.." && pwd)"
    fi
  done
  add_target_candidate "src-tauri/target"
  add_target_candidate "target"
}

find_appimage() {
  collect_target_candidates
  local dir found
  for dir in "${TARGET_CANDIDATES[@]}"; do
    found="$(ls -t "$dir"/release/bundle/appimage/BuffloSonic_*.AppImage 2>/dev/null | head -1 || true)"
    if [ -n "$found" ] && [ -f "$found" ]; then
      printf '%s\n' "$found"
      return 0
    fi
  done
  # 빌드 로그에 완성 경로가 찍혀 있으면 그걸 씁니다.
  if [ -f build-appimage.log ]; then
    found="$(grep -oE '/[^[:space:]]+/BuffloSonic_[^/[:space:]]*\.AppImage' build-appimage.log | tail -1 || true)"
    if [ -n "$found" ] && [ -f "$found" ]; then
      printf '%s\n' "$found"
      return 0
    fi
  fi
  return 1
}

print_searched_places() {
  collect_target_candidates
  local dir
  for dir in "${TARGET_CANDIDATES[@]}"; do
    echo "  $dir/release/bundle/appimage/BuffloSonic_*.AppImage"
  done
}

# BuffloSonic AppImage인지 파일명으로 확인합니다.
# 공유 폴더의 BuffloSRVR_*.AppImage 등 다른 앱을 결과물로 고르지 않기 위함입니다.
is_bufflosonic_appimage() {
  case "$(basename "$1")" in
    BuffloSonic.AppImage|BuffloSonic_*.AppImage) return 0 ;;
    *) return 1 ;;
  esac
}

# 1) 필요한 시스템 패키지 확인 (Tauri 2 + WebKitGTK + linuxdeploy)
#    Ubuntu(apt)와 Arch(pacman) 둘 다 지원합니다.
if command -v pacman >/dev/null 2>&1 && ! command -v apt >/dev/null 2>&1; then
  PKGS=(base-devel curl wget file patchelf desktop-file-utils squashfs-tools
        fuse2 xdg-utils webkit2gtk-4.1 gtk3 openssl libappindicator-gtk3 librsvg xdotool
        gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad gst-plugins-ugly gst-libav gst-plugin-pipewire)
  MISSING=()
  for p in "${PKGS[@]}"; do
    pacman -Q "$p" >/dev/null 2>&1 || MISSING+=("$p")
  done
  if [ "${#MISSING[@]}" -gt 0 ]; then
    echo "빠진 패키지: ${MISSING[*]}"
    if [ "$INSTALL_DEPS" = 1 ]; then
      sudo pacman -S --needed "${MISSING[@]}"
    else
      echo "아래 명령으로 설치하거나, --install-deps 를 붙여 다시 실행하세요:"
      echo "  sudo pacman -S --needed ${MISSING[*]}"
      exit 1
    fi
  fi
else
  PKGS=(build-essential curl wget file patchelf desktop-file-utils squashfs-tools
        libfuse2t64 xdg-utils libwebkit2gtk-4.1-dev libgtk-3-dev
        libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev
        gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
        gstreamer1.0-plugins-ugly gstreamer1.0-libav gstreamer1.0-pulseaudio gstreamer1.0-tools)
  # 구버전 Ubuntu에는 libfuse2t64가 없고 libfuse2만 있습니다.
  if ! apt-cache show libfuse2t64 >/dev/null 2>&1; then
    PKGS=("${PKGS[@]/libfuse2t64/libfuse2}")
  fi
  MISSING=()
  for p in "${PKGS[@]}"; do
    dpkg -s "$p" >/dev/null 2>&1 || MISSING+=("$p")
  done
  if [ "${#MISSING[@]}" -gt 0 ]; then
    echo "빠진 패키지: ${MISSING[*]}"
    if [ "$INSTALL_DEPS" = 1 ]; then
      sudo apt update
      sudo apt install -y "${MISSING[@]}"
    else
      echo "아래 명령으로 설치하거나, --install-deps 를 붙여 다시 실행하세요:"
      echo "  sudo apt update && sudo apt install -y ${MISSING[*]}"
      exit 1
    fi
  fi
fi

# linuxdeploy가 실제로 쓰는 도구들이 있는지 미리 확인 (없으면 여기서 바로 알려줌)
for tool in file patchelf desktop-file-validate mksquashfs; do
  command -v "$tool" >/dev/null 2>&1 || \
    echo "주의: $tool 명령이 없습니다. --install-deps 를 붙여 다시 실행하세요."
done

# 2) Rust / tauri-cli 확인
command -v cargo >/dev/null || { echo "cargo가 없습니다. https://rustup.rs 에서 Rust를 먼저 설치하세요."; exit 1; }
if ! cargo tauri --version >/dev/null 2>&1; then
  echo "tauri-cli가 없어서 설치합니다 (처음 한 번만, 몇 분 걸립니다)..."
  cargo install tauri-cli --version "^2" --locked
fi

# 3) 빌드 전 정리
#    아이콘 권한이 0660이면 appimagetool이 "mode 0660, needs at least 0664"로
#    거부합니다. 아이콘 전체를 누구나 읽을 수 있게 하고, 이전 AppDir 캐시
#    (옛 desktop 파일이 남아 있을 수 있음)를 지워 새로 번들합니다.
# v17: 내장 바이너리·라이선스 등 리소스 권한이 0660/0750이면 appimagetool이
# Permission denied 경고를 냅니다. 번들 전에 전체 소스/리소스를 누구나 읽을 수 있게 하고,
# 실행 파일은 실행 권한을 유지합니다.
chmod -R a+rX src src-tauri/icons src-tauri/tocata src-tauri/vuio licenses 2>/dev/null || true
chmod a+rx src-tauri/tocata/tocata src-tauri/vuio/vuio build-appimage.sh install-appimage.sh 2>/dev/null || true
find src-tauri/icons -type f -exec chmod a+r {} +
collect_target_candidates
for target_dir in "${TARGET_CANDIDATES[@]}"; do
  bundle_dir="$target_dir/release/bundle/appimage"
  case "$bundle_dir" in
    */release/bundle/appimage)
      # 공유 cargo target 폴더라 BuffloSRVR 결과물은 건드리지 않고
      # BuffloSonic AppDir와 BuffloSonic_*.AppImage만 지웁니다.
      rm -rf "$bundle_dir/BuffloSonic.AppDir" "$bundle_dir"/BuffloSonic_*.AppImage
      ;;
  esac
done

# 재생(WebKitGTK HTML5 audio)은 GStreamer 플러그인이 있어야 합니다.
# appsink=plugins-base, autoaudiosink=plugins-good, 코덱=libav/ugly.
if command -v gst-inspect-1.0 >/dev/null 2>&1; then
  for el in appsink autoaudiosink; do
    gst-inspect-1.0 "$el" >/dev/null 2>&1 || echo "주의: GStreamer $el 없음 — 재생이 안 됩니다. --install-deps 로 설치하세요."
  done
fi

# 4) 빌드
#    linuxdeploy/appimagetool 자체가 AppImage라 FUSE가 없으면 실행이 안 됩니다.
#    APPIMAGE_EXTRACT_AND_RUN=1 로 풀어서 실행하고, NO_STRIP=1 로 strip 단계에서
#    죽지 않게 합니다. --verbose 로 linuxdeploy 실제 에러가 로그에 남게 합니다.
echo "AppImage 빌드 중... (로그: build-appimage.log)"
export APPIMAGE_EXTRACT_AND_RUN=1
export NO_STRIP=1
set +e
cargo tauri build --bundles appimage --verbose 2>&1 | tee build-appimage.log
BUILD_RC=${PIPESTATUS[0]}
set -e
if [ "$BUILD_RC" -ne 0 ]; then
  echo
  echo "빌드 실패 (종료 코드 $BUILD_RC). 로그 마지막 60줄:"
  echo "------------------------------------------------------------"
  tail -n 60 build-appimage.log
  echo "------------------------------------------------------------"
  echo "전체 로그: $(pwd)/build-appimage.log"
  echo "linuxdeploy 단계에서 또 실패하면, 받아둔 linuxdeploy가 깨졌을 수 있습니다:"
  echo "  rm -rf ~/.cache/tauri"
  echo "  ./build-appimage.sh --install-deps --install"
  echo "그래도 안 되면 build-appimage.log 에서 linuxdeploy 에러 부분을 그대로 보내주세요."
  exit "$BUILD_RC"
fi

# 5) 결과물 찾기
#    CARGO_TARGET_DIR, ~/.cargo/config.toml의 target-dir,
#    ~/.cache/cargo-target 순으로 실제 target 폴더를 찾습니다.
APPIMAGE="$(find_appimage || true)"
if [ -z "$APPIMAGE" ]; then
  echo "빌드는 끝났는데 BuffloSonic AppImage 파일을 못 찾았습니다."
  echo "찾아본 곳:"
  print_searched_places
  echo "빌드 로그(build-appimage.log)의 'Finished 1 bundle at:' 아래 경로를 확인하세요."
  exit 1
fi
if ! is_bufflosonic_appimage "$APPIMAGE"; then
  echo "오류: BuffloSonic AppImage가 아닙니다: $APPIMAGE" >&2
  echo "BuffloSonic_*.AppImage 파일만 결과물로 쓸 수 있습니다. BuffloSRVR 등 다른 앱은 고르지 않습니다." >&2
  exit 1
fi
chmod +x "$APPIMAGE"
# 내장 서버 바이너리가 AppImage 안에 실제로 들어갔는지 확인
if "$APPIMAGE" --appimage-list 2>/dev/null | grep -q "tocata/tocata"; then
  echo "내장 바이너리 확인: Tocata 포함"
else
  echo "경고: AppImage 안에서 Tocata 바이너리를 확인하지 못했습니다." >&2
fi
case "$APPIMAGE" in
  /*) echo; echo "완성: $APPIMAGE" ;;
  *)  echo; echo "완성: $(pwd)/$APPIMAGE" ;;
esac

if [ "$INSTALL" = 1 ]; then
  ./install-appimage.sh "$APPIMAGE" $NO_DEFAULT
else
  echo "시스템에 설치하려면: ./install-appimage.sh"
fi
