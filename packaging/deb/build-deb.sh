#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
  echo "Usage: $0 <amd64|arm64> <binary_path> <output_dir> [musl|gnu]" >&2
  exit 1
fi

ARCH="$1"
BINARY_PATH="$2"
OUTPUT_DIR="$3"
LIBC_MODE="${4:-musl}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

case "$ARCH" in
  amd64|arm64) ;;
  *)
    echo "Arsitektur .deb tidak valid: $ARCH (harus amd64 atau arm64)" >&2
    exit 1
    ;;
esac

if [[ ! -f "$BINARY_PATH" ]]; then
  echo "Error: Binary tidak ditemukan di $BINARY_PATH" >&2
  exit 1
fi

if ! command -v dpkg-deb >/dev/null 2>&1; then
  echo "Error: dpkg-deb tidak ditemukan. Instal paket dpkg atau gunakan --mode docker." >&2
  exit 1
fi

VERSION="$(sed -n 's/^version *= *"\([^"]*\)".*/\1/p' "${ROOT_DIR}/Cargo.toml" | head -n1)"
if [[ -z "$VERSION" ]]; then
  echo "Error: Gagal membaca versi dari Cargo.toml" >&2
  exit 1
fi
DEB_VERSION="${VERSION//-/\~}"

DEPENDS="ca-certificates, passwd"
if [[ "$LIBC_MODE" == "gnu" ]]; then
  DEPENDS="libc6 (>= 2.28), ${DEPENDS}"
fi

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT
chmod 0755 "$STAGE_DIR"

install -d -m 0755 \
  "${STAGE_DIR}/DEBIAN" \
  "${STAGE_DIR}/etc/al-blaster" \
  "${STAGE_DIR}/usr/bin" \
  "${STAGE_DIR}/usr/lib/systemd/system"

install -m 0755 "$BINARY_PATH" "${STAGE_DIR}/etc/al-blaster/al-blaster"
ln -s "/etc/al-blaster/al-blaster" "${STAGE_DIR}/usr/bin/al-blaster"

install -m 0644 "${ROOT_DIR}/.env.example" "${STAGE_DIR}/etc/al-blaster/.env.example"
sed 's|^DATABASE_URL=sqlite://al-blaster\.db|DATABASE_URL=sqlite:///etc/al-blaster/al-blaster.db|' \
  "${ROOT_DIR}/.env.example" > "${STAGE_DIR}/etc/al-blaster/.env"
chmod 0640 "${STAGE_DIR}/etc/al-blaster/.env"

install -m 0644 "${SCRIPT_DIR}/al-blaster.service" "${STAGE_DIR}/usr/lib/systemd/system/al-blaster.service"

for script in postinst prerm postrm; do
  install -m 0755 "${SCRIPT_DIR}/${script}" "${STAGE_DIR}/DEBIAN/${script}"
done

cat > "${STAGE_DIR}/DEBIAN/conffiles" <<'EOF'
/etc/al-blaster/.env
EOF
chmod 0644 "${STAGE_DIR}/DEBIAN/conffiles"

INSTALLED_SIZE="$(du -sk "${STAGE_DIR}/etc" "${STAGE_DIR}/usr" | awk '{sum += $1} END {print sum}')"

cat > "${STAGE_DIR}/DEBIAN/control" <<EOF
Package: al-blaster
Version: ${DEB_VERSION}
Section: net
Priority: optional
Architecture: ${ARCH}
Installed-Size: ${INSTALLED_SIZE}
Maintainer: al-blaster <137396727+kucingcoder@users.noreply.github.com>
Depends: ${DEPENDS}
Recommends: systemd
Description: Smart WhatsApp Queue, Anti-Ban Scheduler & Blaster powered by GoWA
 Smart WhatsApp queue manager, anti-ban scheduler, and message blaster
 built with Rust (Axum + SQLite) and an embedded React Web UI, powered by GoWA.
 .
 Installed to /etc/al-blaster and managed as the al-blaster.service daemon.
EOF
chmod 0644 "${STAGE_DIR}/DEBIAN/control"

mkdir -p "$OUTPUT_DIR"
DEB_PATH="${OUTPUT_DIR}/al-blaster_${DEB_VERSION}_${ARCH}.deb"
dpkg-deb --root-owner-group -Zxz --build "$STAGE_DIR" "$DEB_PATH"
echo "Paket .deb berhasil dibuat: ${DEB_PATH}"
