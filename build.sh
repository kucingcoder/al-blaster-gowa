#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="${ROOT_DIR}/dist"
TOOLS_DIR="${XDG_CACHE_HOME:-${HOME}/.cache}/al-blaster-tools"
CARGO_CACHE_DIR="${XDG_CACHE_HOME:-${HOME}/.cache}/al-blaster-cargo"
BUILDER_IMAGE="al-blaster-cross-builder:latest"

ZIG_VERSION="${ZIG_VERSION:-0.17.1}"
ZIGBUILD_VERSION="${ZIGBUILD_VERSION:-0.24.1}"

TARGET_SEL="all"      # all | amd64 | arm64
LIBC_MODE="musl"      # musl (static binary, recommended) | gnu
BUILD_MODE="auto"     # auto | host | docker
SKIP_WEB="0"
SKIP_RUST="0"
MAKE_ARCHIVE="0"
MAKE_DEB="0"

usage() {
  cat <<'EOF'
Usage: ./build.sh [options]

Build binary al-blaster (Rust + embedded React Web UI) untuk Linux x86_64 (amd64) dan ARM64 (aarch64).

Options:
  --target <all|amd64|arm64>   Target arsitektur (default: all)
  --libc <musl|gnu>            Tipe C library: musl (static, portable) atau gnu (default: musl)
  --mode <auto|host|docker>    Cara build: host zigbuild (auto-bootstrap di ~/.cache) atau docker (default: auto)
  --skip-web                   Lewati build frontend web/dist (gunakan hasil build terakhir)
  --archive                    Buat arsip .tar.gz siap deploy di dist/
  --deb                        Buat paket .deb (instalasi di /etc/al-blaster + systemd daemon) di dist/
  --deb-only                   Kemas ulang binary yang sudah ada di dist/ menjadi .deb tanpa compile ulang
  -h, --help                   Tampilkan bantuan ini

Output:
  dist/al-blaster-linux-amd64          (x86_64)
  dist/al-blaster-linux-arm64          (arm64 / aarch64)
  dist/al-blaster_<ver>_amd64.deb      (jika --deb / --deb-only)
  dist/al-blaster_<ver>_arm64.deb      (jika --deb / --deb-only)
  dist/SHA256SUMS
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      TARGET_SEL="${2:-}"
      shift 2
      ;;
    --libc)
      LIBC_MODE="${2:-}"
      shift 2
      ;;
    --mode)
      BUILD_MODE="${2:-}"
      shift 2
      ;;
    --skip-web)
      SKIP_WEB="1"
      shift
      ;;
    --archive)
      MAKE_ARCHIVE="1"
      shift
      ;;
    --deb)
      MAKE_DEB="1"
      shift
      ;;
    --deb-only)
      MAKE_DEB="1"
      SKIP_WEB="1"
      SKIP_RUST="1"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Opsi tidak dikenal: $1" >&2
      usage
      exit 1
      ;;
  esac
done

case "$TARGET_SEL" in
  all)
    TARGETS=("amd64" "arm64")
    ;;
  amd64|x86_64|x86)
    TARGETS=("amd64")
    ;;
  arm64|aarch64)
    TARGETS=("arm64")
    ;;
  *)
    echo "Target tidak valid: $TARGET_SEL (pilih: all, amd64, arm64)" >&2
    exit 1
    ;;
esac

case "$LIBC_MODE" in
  musl|gnu) ;;
  *)
    echo "Libc tidak valid: $LIBC_MODE (pilih: musl, gnu)" >&2
    exit 1
    ;;
esac

if [[ "$BUILD_MODE" == "auto" ]]; then
  if [[ "$SKIP_RUST" == "1" ]]; then
    if command -v dpkg-deb >/dev/null 2>&1; then
      BUILD_MODE="host"
    elif command -v docker >/dev/null 2>&1; then
      BUILD_MODE="docker"
    else
      echo "Error: Tidak ditemukan dpkg-deb maupun Docker." >&2
      exit 1
    fi
  elif command -v cargo >/dev/null 2>&1 && command -v rustup >/dev/null 2>&1; then
    BUILD_MODE="host"
  elif command -v docker >/dev/null 2>&1; then
    BUILD_MODE="docker"
  else
    echo "Error: Tidak ditemukan Rust toolchain (cargo/rustup) maupun Docker." >&2
    exit 1
  fi
fi

if [[ "$MAKE_DEB" == "1" && "$BUILD_MODE" == "host" ]] && ! command -v dpkg-deb >/dev/null 2>&1; then
  echo "Error: dpkg-deb tidak ditemukan di host. Instal paket 'dpkg' atau gunakan '--mode docker'." >&2
  exit 1
fi

rust_triple_for() {
  local arch="$1"
  if [[ "$arch" == "amd64" ]]; then
    echo "x86_64-unknown-linux-${LIBC_MODE}"
  else
    echo "aarch64-unknown-linux-${LIBC_MODE}"
  fi
}

ensure_host_zigbuild() {
  local host_arch
  host_arch="$(uname -m)"
  local zig_arch
  case "$host_arch" in
    x86_64|amd64) zig_arch="x86_64" ;;
    aarch64|arm64) zig_arch="aarch64" ;;
    *)
      echo "Arsitektur host belum didukung auto-bootstrap zig: $host_arch" >&2
      exit 1
      ;;
  esac

  local bin_dir="${TOOLS_DIR}/bin"
  mkdir -p "$bin_dir"
  export PATH="${bin_dir}:${PATH}"

  if ! command -v zig >/dev/null 2>&1; then
    local zig_dir="${TOOLS_DIR}/zig-${zig_arch}-linux-${ZIG_VERSION}"
    if [[ ! -x "${zig_dir}/zig" ]]; then
      echo "==> Mengunduh Zig ${ZIG_VERSION} ke ${TOOLS_DIR}..."
      curl -fsSL "https://ziglang.org/download/${ZIG_VERSION}/zig-${zig_arch}-linux-${ZIG_VERSION}.tar.xz" \
        | tar -xJ -C "${TOOLS_DIR}"
    fi
    ln -sf "${zig_dir}/zig" "${bin_dir}/zig"
  fi

  if ! command -v cargo-zigbuild >/dev/null 2>&1; then
    local zb_triple="${zig_arch}-unknown-linux-musl"
    local zb_dir="${TOOLS_DIR}/cargo-zigbuild-${zb_triple}"
    if [[ ! -x "${zb_dir}/cargo-zigbuild" ]]; then
      echo "==> Mengunduh cargo-zigbuild v${ZIGBUILD_VERSION} ke ${zb_dir}..."
      mkdir -p "$zb_dir"
      curl -fsSL "https://github.com/rust-cross/cargo-zigbuild/releases/download/v${ZIGBUILD_VERSION}/cargo-zigbuild-${zb_triple}.tar.xz" \
        | tar -xJ --strip-components=1 -C "$zb_dir"
    fi
    chmod +x "${zb_dir}/cargo-zigbuild"
    ln -sf "${zb_dir}/cargo-zigbuild" "${bin_dir}/cargo-zigbuild"
  fi
}

echo "==> Mode build: ${BUILD_MODE} | Libc: ${LIBC_MODE} | Targets: ${TARGETS[*]}"

if [[ "$SKIP_WEB" != "1" ]]; then
  echo "==> [1/3] Build Web UI (React + Vite) -> web/dist"
  if ! command -v npm >/dev/null 2>&1; then
    echo "Error: npm tidak ditemukan untuk mem-build frontend web/." >&2
    exit 1
  fi
  pushd "${ROOT_DIR}/web" >/dev/null
  if [[ ! -d node_modules ]]; then
    npm ci || npm install
  fi
  npm run build
  popd >/dev/null
fi

mkdir -p "$DIST_DIR"

if [[ "$SKIP_RUST" != "1" ]]; then
  if [[ "$BUILD_MODE" == "host" ]]; then
    echo "==> [2/3] Menyiapkan zigbuild & rustup targets"
    ensure_host_zigbuild
    for arch in "${TARGETS[@]}"; do
      triple="$(rust_triple_for "$arch")"
      if ! rustup target list --installed | grep -qx "$triple"; then
        rustup target add "$triple"
      fi
    done

    echo "==> [3/3] Kompilasi Rust via cargo-zigbuild"
    for arch in "${TARGETS[@]}"; do
      triple="$(rust_triple_for "$arch")"
      if [[ "$LIBC_MODE" == "gnu" ]]; then
        zig_target="${triple}.2.28"
      else
        zig_target="${triple}"
      fi
      rm -f "${DIST_DIR}/al-blaster-linux-${arch}" \
        "${DIST_DIR}/al-blaster-linux-${arch}.tar.gz" \
        "${DIST_DIR}/al-blaster_"*"_${arch}.deb"
      echo "--- Building ${arch} (${zig_target}) ---"
      cargo zigbuild --release --target-dir "${ROOT_DIR}/target/cross" --target "$zig_target"
      cp "${ROOT_DIR}/target/cross/${triple}/release/al-blaster" "${DIST_DIR}/al-blaster-linux-${arch}"
    done
  else
    echo "==> [2/3] Menyiapkan Docker cross-builder image (${BUILDER_IMAGE})"
    docker build --load -f "${ROOT_DIR}/Dockerfile.cross" -t "${BUILDER_IMAGE}" "${ROOT_DIR}"

    mkdir -p "${CARGO_CACHE_DIR}"

    echo "==> [3/3] Kompilasi Rust di dalam container"
    TARGET_DIR_IN_CONTAINER="target/cross"
    CMD_STR="set -euo pipefail; mkdir -p dist;"
    for arch in "${TARGETS[@]}"; do
      triple="$(rust_triple_for "$arch")"
      if [[ "$LIBC_MODE" == "gnu" ]]; then
        zig_target="${triple}.2.28"
      else
        zig_target="${triple}"
      fi
      CMD_STR+=" rm -f dist/al-blaster-linux-${arch} dist/al-blaster-linux-${arch}.tar.gz dist/al-blaster_*_${arch}.deb;"
      CMD_STR+=" echo '--- Building ${arch} (${zig_target}) ---';"
      CMD_STR+=" cargo zigbuild --release --target-dir ${TARGET_DIR_IN_CONTAINER} --target ${zig_target};"
      CMD_STR+=" cp ${TARGET_DIR_IN_CONTAINER}/${triple}/release/al-blaster dist/al-blaster-linux-${arch};"
      if [[ "$MAKE_DEB" == "1" ]]; then
        CMD_STR+=" bash packaging/deb/build-deb.sh ${arch} dist/al-blaster-linux-${arch} dist ${LIBC_MODE};"
      fi
    done

    docker run --rm \
      --user "$(id -u):$(id -g)" \
      -e HOME=/tmp \
      -e CARGO_HOME=/cargo-cache \
      -v "${ROOT_DIR}:/work" \
      -v "${CARGO_CACHE_DIR}:/cargo-cache" \
      -w /work \
      "${BUILDER_IMAGE}" \
      bash -c "$CMD_STR"
  fi
elif [[ "$MAKE_DEB" == "1" && "$BUILD_MODE" == "docker" ]]; then
  echo "==> Menyiapkan Docker cross-builder image (${BUILDER_IMAGE}) untuk packaging .deb"
  docker build --load -f "${ROOT_DIR}/Dockerfile.cross" -t "${BUILDER_IMAGE}" "${ROOT_DIR}"

  CMD_STR="set -euo pipefail;"
  for arch in "${TARGETS[@]}"; do
    CMD_STR+=" rm -f dist/al-blaster_*_${arch}.deb;"
    CMD_STR+=" bash packaging/deb/build-deb.sh ${arch} dist/al-blaster-linux-${arch} dist ${LIBC_MODE};"
  done

  docker run --rm \
    --user "$(id -u):$(id -g)" \
    -e HOME=/tmp \
    -v "${ROOT_DIR}:/work" \
    -w /work \
    "${BUILDER_IMAGE}" \
    bash -c "$CMD_STR"
fi

for arch in "${TARGETS[@]}"; do
  bin="${DIST_DIR}/al-blaster-linux-${arch}"
  if [[ ! -f "$bin" ]]; then
    echo "Error: Binary ${bin} tidak ditemukan. Jalankan ./build.sh --deb tanpa --deb-only terlebih dahulu." >&2
    exit 1
  fi
  chmod +x "$bin"
  if [[ "$MAKE_ARCHIVE" == "1" ]]; then
    tar -czf "${DIST_DIR}/al-blaster-linux-${arch}.tar.gz" \
      -C "${DIST_DIR}" "al-blaster-linux-${arch}" \
      -C "${ROOT_DIR}" ".env.example" "README.md"
  fi
  if [[ "$MAKE_DEB" == "1" && "$BUILD_MODE" == "host" ]]; then
    rm -f "${DIST_DIR}/al-blaster_"*"_${arch}.deb"
    bash "${ROOT_DIR}/packaging/deb/build-deb.sh" "$arch" "$bin" "$DIST_DIR" "$LIBC_MODE"
  fi
done

(
  cd "$DIST_DIR"
  shopt -s nullglob
  checksum_files=(al-blaster-linux-* al-blaster_*.deb)
  if [[ ${#checksum_files[@]} -gt 0 ]]; then
    sha256sum "${checksum_files[@]}" > SHA256SUMS
  fi
)

echo ""
echo "==> Build selesai! Artefak di ${DIST_DIR}:"
ls -lh "${DIST_DIR}"
file "${DIST_DIR}"/al-blaster-linux-* 2>/dev/null || true
