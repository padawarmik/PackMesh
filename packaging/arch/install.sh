#!/usr/bin/env bash
set -euo pipefail
fail() { printf '%s\n' "$1" >&2; exit 1; }
(( EUID != 0 )) || fail 'Run as your regular user, without sudo.'
[[ $(uname -m) == x86_64 ]] || fail 'Only x86_64 is supported.'
for cmd in pacman vercmp sudo curl gpg; do
    command -v "$cmd" >/dev/null || fail "Missing command: $cmd"
done
(( $# == 0 || $# == 2 )) || fail 'Usage: install.sh [SERVER DEVICE]'
releases=https://github.com/padawarmik/PackMesh/releases
url=$releases/latest/download
if [[ -v PACKMESH_RELEASE_TAG ]]; then
    [[ $PACKMESH_RELEASE_TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Invalid release tag.'
    url=$releases/download/$PACKMESH_RELEASE_TAG
fi
fingerprint=1153E6C17239FDBD4D37627FF00879426E21ADC1
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -m700 "$work/gpg"
fetch() {
    curl --disable -fsSLo "$work/$1" --proto '=https' --proto-redir '=https' "$url/$1"
}
gpg_local() { gpg --no-options --homedir "$work/gpg" --batch --no-auto-key-retrieve "$@"; }
fetch packmesh-signing-key.asc
key=$work/packmesh-signing-key.asc
actual=$(gpg_local --show-keys --with-colons "$key" | awk -F: '$1=="fpr" {print $10}')
[[ $actual == "$fingerprint" ]] || fail 'Unexpected PackMesh signing key.'
gpg_local --import "$key"

# The unsigned manifest only locates the signed package.
fetch SHA256SUMS
pkg=$(awk '$2 ~ /^\.\/packmesh-agent-.*\.pkg\.tar\.zst$/ {print substr($2,3)}' "$work/SHA256SUMS")
[[ $pkg =~ ^packmesh-agent-([0-9]+\.[0-9]+\.[0-9]+)-([1-9][0-9]*)-x86_64\.pkg\.tar\.zst$ ]] || fail 'Expected one Arch release package.'
version=${BASH_REMATCH[1]}-${BASH_REMATCH[2]}
[[ ! -v PACKMESH_RELEASE_TAG || $PACKMESH_RELEASE_TAG == "v${version%-*}" ]] || fail 'Unexpected release version.'
fetch "$pkg"
fetch "$pkg.sig"
file=$work/$pkg
status=$(gpg_local --status-fd=1 --verify "$file.sig" "$file")
awk -v pin="$fingerprint" '
    $1=="[GNUPG:]" && $2=="NEWSIG" { news++ }
    $1=="[GNUPG:]" && $2=="VALIDSIG" { valid++; signer=$12 }
    END { exit !(news==1 && valid==1 && signer==pin) }
' <<< "$status" || fail 'Unexpected PackMesh signer.'

# Copy into root-controlled storage before pacman reads the files. Never add
# keys to pacman's global trust database or use the user's pacman config.
sudo bash -s -- "$work" "$pkg" "$version" "$fingerprint" <<'ROOT'
set -euo pipefail
source_dir=$1 pkg=$2 version=$3 pin=$4
base=/etc/packmesh
ring=$base/gnupg
umask 077
[[ -e $base ]] || mkdir -m755 "$base"
[[ -d $base && ! -L $base && $(stat -c %u:%a "$base") =~ ^0:7[05][05]$ ]] || exit 1
[[ -e $ring ]] || mkdir -m700 "$ring"
[[ -d $ring && ! -L $ring && $(stat -c %u:%a "$ring") == 0:700 ]] || exit 1
stage=$(mktemp -d "$base/install.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
for name in packmesh-signing-key.asc "$pkg" "$pkg.sig"; do
    install -m600 -- "$source_dir/$name" "$stage/$name"
done
key=$stage/packmesh-signing-key.asc
file=$stage/$pkg
gpg_local() { gpg --no-options --homedir "$ring" --batch --no-auto-key-retrieve "$@"; }
actual=$(gpg_local --show-keys --with-colons "$key" | awk -F: '$1=="fpr" {print $10}')
[[ $actual == "$pin" ]] || exit 1
# libalpm invokes GnuPG separately, without the flags above.
printf 'no-auto-key-retrieve\n' > "$stage/gpg.conf"
mv -fT "$stage/gpg.conf" "$ring/gpg.conf"
gpg_local --import "$key"
printf '%s:6:\n' "$pin" | gpg_local --import-ownertrust
gpg_local --check-trustdb
gpg_local --assert-signer "$pin" --verify "$file.sig" "$file"

# Without sync repositories, missing dependencies abort the transaction.
mkdir "$stage/hooks"
cat > "$stage/local.conf" <<EOF
[options]
Architecture = x86_64
LocalFileSigLevel = Required TrustedOnly
HookDir = /etc/pacman.d/hooks
HookDir = $stage/hooks
EOF
umask 022
pm=(pacman --config "$stage/local.conf" --gpgdir "$ring")
plan=$("${pm[@]}" -Up --print-format '%n %v %a' -- "$file")
[[ $plan == "packmesh-agent $version x86_64" ]] || { echo 'Unexpected Arch package or transaction.' >&2; exit 1; }
# Query the whole local database so a read error cannot look like absence.
installed() { "${pm[@]}" -Q | awk '$1=="packmesh-agent" {print $2}'; }
old=$(installed)
if [[ -n $old ]]; then
    [[ $old =~ ^[a-zA-Z0-9.+_:~-]+$ ]] || exit 1
    order=$(vercmp "$old" "$version")
    case $order in
        0) [[ $old == "$version" ]] && exit 0; exit 1 ;;
        -1) ;;
        *) echo "Refusing to downgrade packmesh-agent from $old to $version." >&2; exit 1 ;;
    esac
fi
# Recheck under libalpm's transaction lock. A concurrent install must
# not turn a fresh install into a downgrade (or vice versa).
blocked=Upgrade
if [[ -n $old ]]; then
    blocked=Install
    cat > "$stage/hooks/01-version.hook" <<EOF
[Trigger]
Operation = Upgrade
Type = Package
Target = packmesh-agent
[Action]
When = PreTransaction
Exec = /usr/bin/test -d /var/lib/pacman/local/packmesh-agent-$old
AbortOnFail
EOF
fi
cat > "$stage/hooks/00-packmesh.hook" <<EOF
[Trigger]
Operation = Remove
Operation = $blocked
Type = Package
Target = *
[Action]
When = PreTransaction
Exec = /usr/bin/false
AbortOnFail
EOF
"${pm[@]}" -U --noconfirm -- "$file"
confirmed=$(installed)
[[ $confirmed == "$version" ]] || { echo 'Agent installation not confirmed.' >&2; exit 1; }
ROOT
packmesh-setup "$@"
