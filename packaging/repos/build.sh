#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
[[ $# == 2 ]] || { echo 'Usage: bash packaging/repos/build.sh repo site' >&2; exit 2; }
: "${GNUPGHOME:?Set a dedicated GnuPG home}" "${GPG_KEY_ID:?Set the release fingerprint}"
[[ $GPG_KEY_ID =~ ^[[:xdigit:]]{40}$ ]] || { echo 'Expected full release fingerprint' >&2; exit 2; }
repo=$(realpath -e -- "$1")
site=$(realpath -m -- "$2")
[[ ! -L $2 ]] || exit 1
if [[ -e $site ]]; then
    [[ -d $site && -z $(find "$site" -mindepth 1 -print -quit) ]] || {
        echo 'Site must be new or empty' >&2; exit 1;
    }
fi
mkdir -p -- "$(dirname "$site")"
tmp=$(mktemp -d "${site}.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
out=$tmp/public
arch=$out/arch/x86_64
apt=$out/apt
mkdir -p "$arch" "$apt"

key=packmesh-signing-key.asc
cp -L -- "$repo/$key" "$out/$key"
grep -qx -- '-----BEGIN PGP PUBLIC KEY BLOCK-----' "$out/$key"
gpg --batch --export "$GPG_KEY_ID" > "$tmp/key.gpg"
[[ -s $tmp/key.gpg ]]
gpg --batch --dearmor < "$out/$key" | cmp - "$tmp/key.gpg"
copy_signed() {
    local dest=$1 file=$2 name=${2##*/}
    cp -L -- "$file" "$file.sig" "$dest/"
    gpgv --keyring "$tmp/key.gpg" "$dest/$name.sig" "$dest/$name"
}
for f in "$repo"/*.pkg.tar.zst "$repo"/packmesh.{db,files}; do copy_signed "$arch" "$f"; done
for f in "$repo"/*.deb; do copy_signed "$apt" "$f"; done

(
    cd "$apt"
    dpkg-scanpackages --multiversion . /dev/null > Packages
    grep -q '^Package: ' Packages
    gzip -n -9 -c Packages > Packages.gz
    {
        printf 'Origin: PackMesh\nLabel: PackMesh\nDate: %s\nSHA256:\n' "$(date -Ru)"
        for f in Packages Packages.gz; do
            hash=$(sha256sum "$f")
            printf ' %s %s %s\n' "${hash%% *}" "$(stat -c %s "$f")" "$f"
        done
    } > Release
)
gpg --batch --local-user "$GPG_KEY_ID" --digest-algo SHA256 --clearsign -o "$apt/InRelease" "$apt/Release"
gpgv --keyring "$tmp/key.gpg" "$apt/InRelease"
chmod -R a+rX "$out"
mv -T -- "$out" "$site"
