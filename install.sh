#!/bin/sh
set -eu

REPO_URL="${AL_BLASTER_APT_URL:-https://kucingcoder.github.io/al-blaster-gowa/apt}"
KEY_URL="${AL_BLASTER_KEY_URL:-${REPO_URL}/al-blaster.gpg}"
SUITE="${AL_BLASTER_APT_SUITE:-stable}"
COMPONENT="${AL_BLASTER_APT_COMPONENT:-main}"

KEYRING_DIR="/etc/apt/keyrings"
KEYRING_PATH="${KEYRING_DIR}/al-blaster.gpg"
SOURCE_LIST="/etc/apt/sources.list.d/al-blaster.list"
LEGACY_SOURCES="/etc/apt/sources.list.d/al-blaster.sources"

if [ "$(id -u)" -ne 0 ]; then
  echo "Error: Harap jalankan script ini sebagai root atau lewat sudo:" >&2
  echo "  curl -fsSL https://kucingcoder.github.io/al-blaster-gowa/install.sh | sudo sh" >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1 || ! command -v dpkg >/dev/null 2>&1; then
  echo "Error: Installer ini hanya mendukung sistem berbasis Debian/Ubuntu (membutuhkan apt-get dan dpkg)." >&2
  exit 1
fi

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  amd64|arm64) ;;
  *)
    echo "Error: Arsitektur '$ARCH' belum didukung. Arsitektur yang tersedia: amd64 dan arm64." >&2
    exit 1
    ;;
esac

need_pkgs=""
if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
  need_pkgs="${need_pkgs} curl"
fi
if [ ! -e /etc/ssl/certs/ca-certificates.crt ]; then
  need_pkgs="${need_pkgs} ca-certificates"
fi

if [ -n "$need_pkgs" ]; then
  echo "==> Menginstall prasyarat sistem:${need_pkgs}"
  apt-get update -qq
  # shellcheck disable=SC2086
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $need_pkgs
fi

TMP_KEY="$(mktemp)"
trap 'rm -f "$TMP_KEY"' EXIT

echo "==> Mengunduh kunci GPG APT dari ${KEY_URL}"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$KEY_URL" -o "$TMP_KEY"
else
  wget -qO "$TMP_KEY" "$KEY_URL"
fi

if [ ! -s "$TMP_KEY" ]; then
  echo "Error: File kunci GPG yang diunduh kosong atau tidak valid." >&2
  exit 1
fi

install -d -m 0755 "$KEYRING_DIR"
if grep -q "BEGIN PGP PUBLIC KEY BLOCK" "$TMP_KEY" 2>/dev/null; then
  if ! command -v gpg >/dev/null 2>&1; then
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gnupg
  fi
  gpg --dearmor --yes -o "$KEYRING_PATH" "$TMP_KEY"
  chmod 0644 "$KEYRING_PATH"
else
  install -m 0644 "$TMP_KEY" "$KEYRING_PATH"
fi

echo "==> Mendaftarkan repository APT di ${SOURCE_LIST}"
printf 'deb [arch=%s signed-by=%s] %s %s %s\n' \
  "$ARCH" "$KEYRING_PATH" "$REPO_URL" "$SUITE" "$COMPONENT" > "$SOURCE_LIST"
chmod 0644 "$SOURCE_LIST"
rm -f "$LEGACY_SOURCES"

echo "==> Memperbarui indeks paket dan menginstall al-blaster (${ARCH})..."
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y \
  -o Dpkg::Options::="--force-confdef" \
  -o Dpkg::Options::="--force-confold" \
  al-blaster

INSTALLED_VERSION="$(dpkg-query -W -f='${Version}' al-blaster 2>/dev/null || echo 'terpasang')"

echo ""
echo "==> Instalasi selesai! (al-blaster ${INSTALLED_VERSION})"
echo "    Cek layanan : sudo systemctl status al-blaster"
echo "    Buka Web UI : http://<IP-SERVER>:16969"
echo "    Update nanti: sudo apt-get update && sudo apt-get upgrade"
