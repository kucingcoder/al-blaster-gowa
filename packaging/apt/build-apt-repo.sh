#!/usr/bin/env bash
set -euo pipefail

DEB_DIR="dist"
OUT_DIR="dist/pages/apt"
SUITE="stable"
COMPONENT="main"
GPG_KEY="${APT_GPG_KEY_ID:-}"
ALLOW_UNSIGNED="0"

usage() {
  cat <<'EOF'
Usage: build-apt-repo.sh [options]

Menghasilkan struktur repository APT statis (pool, Packages, Release, Release.gpg, InRelease, al-blaster.gpg)
dari kumpulan file .deb hasil build.

Options:
  --deb-dir <dir>      Direktori sumber file .deb (default: dist)
  --out-dir <dir>      Direktori output repository APT (default: dist/pages/apt)
  --suite <name>       Nama suite/codename APT (default: stable)
  --component <name>   Nama komponen APT (default: main)
  --gpg-key <id>       Key ID / fingerprint GPG penanda tangan (default: APT_GPG_KEY_ID atau otomatis)
  --allow-unsigned     Izinkan build indeks APT tanpa tanda tangan GPG (khusus uji lokal)
  -h, --help           Tampilkan bantuan ini
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --deb-dir)
      DEB_DIR="${2:-}"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="${2:-}"
      shift 2
      ;;
    --suite)
      SUITE="${2:-}"
      shift 2
      ;;
    --component)
      COMPONENT="${2:-}"
      shift 2
      ;;
    --gpg-key)
      GPG_KEY="${2:-}"
      shift 2
      ;;
    --allow-unsigned)
      ALLOW_UNSIGNED="1"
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

for cmd in dpkg-deb dpkg-scanpackages apt-ftparchive gzip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: Perintah '$cmd' tidak ditemukan. Install paket dpkg-dev dan apt-utils." >&2
    exit 1
  fi
done

if [[ "$ALLOW_UNSIGNED" != "1" ]] && ! command -v gpg >/dev/null 2>&1; then
  echo "Error: 'gpg' tidak ditemukan untuk menandatangani repository APT." >&2
  exit 1
fi

if [[ ! -d "$DEB_DIR" ]]; then
  echo "Error: Direktori .deb tidak ditemukan: $DEB_DIR" >&2
  exit 1
fi

mapfile -t DEB_FILES < <(find "$DEB_DIR" -maxdepth 1 -type f -name '*.deb' | sort)
if [[ ${#DEB_FILES[@]} -eq 0 ]]; then
  echo "Error: Tidak ada file .deb ditemukan di $DEB_DIR" >&2
  exit 1
fi

rm -rf "${OUT_DIR}/pool" "${OUT_DIR}/dists"
rm -f "${OUT_DIR}/al-blaster.gpg" "${OUT_DIR}/al-blaster.asc"
mkdir -p "${OUT_DIR}"

declare -A ARCH_SET=()
for deb in "${DEB_FILES[@]}"; do
  pkg_name="$(dpkg-deb -f "$deb" Package)"
  pkg_arch="$(dpkg-deb -f "$deb" Architecture)"
  pkg_initial="${pkg_name:0:1}"
  pool_subdir="${OUT_DIR}/pool/${COMPONENT}/${pkg_initial}/${pkg_name}"
  mkdir -p "$pool_subdir"
  cp -f "$deb" "$pool_subdir/"
  ARCH_SET["$pkg_arch"]=1
done

mapfile -t ARCHES < <(printf '%s\n' "${!ARCH_SET[@]}" | sort)
ARCH_LIST="${ARCHES[*]}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

(
  cd "$OUT_DIR"
  for arch in "${ARCHES[@]}"; do
    bin_dir="dists/${SUITE}/${COMPONENT}/binary-${arch}"
    mkdir -p "$bin_dir"
    dpkg-scanpackages --multiversion --arch "$arch" "pool/${COMPONENT}" > "${bin_dir}/Packages"
    gzip -9c "${bin_dir}/Packages" > "${bin_dir}/Packages.gz"
  done

  apt-ftparchive \
    -o APT::FTPArchive::Release::Origin="al-blaster" \
    -o APT::FTPArchive::Release::Label="al-blaster APT Repository" \
    -o APT::FTPArchive::Release::Suite="${SUITE}" \
    -o APT::FTPArchive::Release::Codename="${SUITE}" \
    -o APT::FTPArchive::Release::Architectures="${ARCH_LIST}" \
    -o APT::FTPArchive::Release::Components="${COMPONENT}" \
    -o APT::FTPArchive::Release::Description="Official APT repository for al-blaster (Pure-Rust WhatsApp Gateway & Anti-Ban Blaster)" \
    release "dists/${SUITE}" > "${TMP_DIR}/Release"

  mv "${TMP_DIR}/Release" "dists/${SUITE}/Release"
)

if [[ "$ALLOW_UNSIGNED" == "1" ]]; then
  echo "==> Peringatan: APT repository dibuat TANPA tanda tangan GPG (--allow-unsigned)."
else
  if [[ -z "$GPG_KEY" ]]; then
    GPG_KEY="$(gpg --batch --with-colons --list-secret-keys 2>/dev/null | awk -F: '/^fpr:/ {print $10; exit}')"
  fi
  if [[ -z "$GPG_KEY" ]]; then
    echo "Error: Tidak ditemukan secret key GPG untuk menandatangani Release APT." >&2
    exit 1
  fi

  run_gpg_sign() {
    if [[ -n "${APT_GPG_PASSPHRASE+x}" ]]; then
      printf '%s' "${APT_GPG_PASSPHRASE}" | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 -u "$GPG_KEY" "$@"
    else
      printf '' | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 -u "$GPG_KEY" "$@"
    fi
  }

  run_gpg_sign --armor --detach-sign \
    --output "${OUT_DIR}/dists/${SUITE}/Release.gpg" \
    "${OUT_DIR}/dists/${SUITE}/Release"

  run_gpg_sign --clearsign \
    --output "${OUT_DIR}/dists/${SUITE}/InRelease" \
    "${OUT_DIR}/dists/${SUITE}/Release"

  gpg --batch --yes --export "$GPG_KEY" > "${OUT_DIR}/al-blaster.gpg"
  gpg --batch --yes --armor --export "$GPG_KEY" > "${OUT_DIR}/al-blaster.asc"

  gpg --batch --verify "${OUT_DIR}/dists/${SUITE}/Release.gpg" "${OUT_DIR}/dists/${SUITE}/Release" >/dev/null 2>&1
  gpg --batch --verify "${OUT_DIR}/dists/${SUITE}/InRelease" >/dev/null 2>&1
  echo "==> Repository APT berhasil ditandatangani dengan GPG key ${GPG_KEY}"
fi

echo "==> Repository APT selesai dibangun di ${OUT_DIR} (suite: ${SUITE}, arch: ${ARCH_LIST})"
