#!/usr/bin/env bash
set -euo pipefail
fail() { printf '%s\n' "$1" >&2; exit 1; }
(( EUID != 0 )) || fail 'Run as your regular user, without sudo.'
[[ $(uname -m) == x86_64 ]] || fail 'Only x86_64 is supported.'
if (( $# != 0 )); then
    [[ $# == 2 && $1 =~ ^https://[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]{1,5})?/?$ && $2 =~ ^[a-zA-Z0-9_-]+$ ]] || fail 'Usage: install.sh [HTTPS_URL DEVICE]'
fi
ID= ID_LIKE=
source /etc/os-release
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
fetch() {
    curl -fsSLo "$work/$1" --proto '=https' --proto-redir '=https' "$2/$1"
}
case " $ID $ID_LIKE " in
    *' arch '*|*' archlinux '*|*' cachyos '*|*' manjaro '*)
        fetch install.sh https://raw.githubusercontent.com/padawarmik/PackMesh/main/packaging/arch
        # Never execute an unreviewed replacement from the moving branch.
        arch_sha=27c9caf0ae03dd8bf04357991c84c847dd6e4b6ce8ba68a6ac27813a9901c2a3
        (cd "$work" && printf '%s  install.sh\n' "$arch_sha" | sha256sum -c -)
        unset PACKMESH_RELEASE_TAG
        bash "$work/install.sh" "$@"
        exit 0 ;;
    *' debian '*|*' ubuntu '*) ;;
    *) fail "Unsupported distribution: $ID" ;;
esac
for cmd in apt-get dpkg dpkg-deb dpkg-query sudo curl gpg; do
    command -v "$cmd" >/dev/null || fail "Missing command: $cmd"
done
[[ $(dpkg --print-architecture) == amd64 ]] || fail 'Only amd64 is supported.'
url=https://github.com/padawarmik/PackMesh/releases/latest/download
fingerprint=1153E6C17239FDBD4D37627FF00879426E21ADC1
fetch packmesh-signing-key.asc "$url"
key=$work/packmesh-signing-key.asc
mkdir -m700 "$work/gpg"
gpg_local() { gpg --no-options --homedir "$work/gpg" --batch "$@"; }
actual=$(gpg_local --show-keys --with-colons "$key" | awk -F: '$1=="fpr" {print $10}')
[[ $actual == "$fingerprint" ]] || fail 'Unexpected PackMesh signing key.'
gpg_local --import "$key"
# SHA256SUMS supplies a filename, not trust. Authenticate the package itself.
fetch SHA256SUMS "$url"
deb=$(awk '$2 ~ /^\.\/packmesh-agent_.*_amd64\.deb$/ {print substr($2,3)}' "$work/SHA256SUMS")
[[ $deb =~ ^packmesh-agent_([0-9]+\.[0-9]+\.[0-9]+-[0-9]+)_amd64\.deb$ ]] || fail 'Expected one Debian release package.'
version=${BASH_REMATCH[1]}
fetch "$deb" "$url"
fetch "$deb.sig" "$url"
file=$work/$deb
gpg_local --verify "$file.sig" "$file"
[[ $(dpkg-deb -f "$file" Package) == packmesh-agent &&
   $(dpkg-deb -f "$file" Version) == "$version" &&
   $(dpkg-deb -f "$file" Architecture) == amd64 ]] || fail 'Unexpected package metadata.'
installed=$(dpkg-query -W -f='${Version}' packmesh-agent 2>/dev/null || true)
if [[ -n $installed ]] && dpkg --compare-versions "$installed" gt "$version"; then
    fail "Refusing to downgrade packmesh-agent from $installed to $version."
fi
sudo apt-get --no-remove --no-install-recommends install "$file"
packmesh-setup "$@"
