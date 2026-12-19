#!/usr/bin/env bash
set -euo pipefail
fail() { printf '%s\n' "$1" >&2; exit 1; }
# Manual beta install/update: bash packaging/install.sh --channel beta --version 0.9.0-rc.1
# On Arch, pacman must also trust the PackMesh signing key for local signatures.
# No channel preference is persisted. Repeat with each desired release candidate.
channel=stable
url=https://github.com/padawarmik/PackMesh/releases/latest/download
if [[ $# == 4 && $1 == --channel && $2 == beta && $3 == --version ]]; then
    number='(0|[1-9][0-9]*)'
    rc_pattern="^$number\.$number\.$number-rc\.[1-9][0-9]*$"
    [[ $4 =~ $rc_pattern ]] || fail 'Expected X.Y.Z-rc.N.'
    release=${4%-rc.*}
    rc=${4##*.}
    channel=beta
    url=https://github.com/padawarmik/PackMesh/releases/download/v$4
elif (( $# )) && ! [[ $# == 2 && $1 == --channel && $2 == stable ]]; then
    fail 'Usage: install.sh [--channel stable | --channel beta --version X.Y.Z-rc.N]'
fi
(( EUID != 0 )) || fail 'Run as your regular user, without sudo.'
[[ $(uname -m) == x86_64 ]] || fail 'Only x86_64 is supported.'
ID= ID_LIKE=
source /etc/os-release
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
fetch() {
    curl -fsSLo "$work/$1" --proto '=https' --proto-redir '=https' "$2/$1"
}
case " $ID $ID_LIKE " in
    *' arch '*|*' archlinux '*|*' cachyos '*|*' manjaro '*)
        if [[ $channel == stable ]]; then
            fetch install.sh https://raw.githubusercontent.com/padawarmik/PackMesh/main/packaging/arch
            # Never execute an unreviewed replacement from the moving branch.
            arch_sha=50b41c7353e588f7dc3fd8acb3132d1d5727161aedc0cea6374f8f79386a78b1
            (cd "$work" && printf '%s  install.sh\n' "$arch_sha" | sha256sum -c -)
            bash "$work/install.sh"
            exit 0
        fi
        native=arch
        tools=(pacman vercmp bsdtar) ;;
    *' debian '*|*' ubuntu '*)
        native=deb
        tools=(apt-get dpkg dpkg-deb dpkg-query) ;;
    *) fail "Unsupported distribution: $ID" ;;
esac
for cmd in "${tools[@]}" sudo curl gpg; do
    command -v "$cmd" >/dev/null || fail "Missing command: $cmd"
done
if [[ $native == deb ]]; then
    [[ $(dpkg --print-architecture) == amd64 ]] || fail 'Only amd64 is supported.'
fi
fingerprint=1153E6C17239FDBD4D37627FF00879426E21ADC1
fetch packmesh-signing-key.asc "$url"
key=$work/packmesh-signing-key.asc
mkdir -m700 "$work/gpg"
gpg_local() { gpg --no-options --homedir "$work/gpg" --batch "$@"; }
actual=$(gpg_local --show-keys --with-colons "$key" | awk -F: '$1=="fpr" {print $10}')
[[ $actual == "$fingerprint" ]] || fail 'Unexpected PackMesh signing key.'
gpg_local --import "$key"
if [[ $native == arch ]]; then
    version=${release}rc$rc-1
    package=packmesh-agent-$version-x86_64.pkg.tar.zst
elif [[ $channel == beta ]]; then
    version=$release~rc.$rc-1
    package=packmesh-agent_${version}_amd64.deb
else
    # SHA256SUMS supplies a filename, not trust. Authenticate the package itself.
    fetch SHA256SUMS "$url"
    package=$(awk '$2 ~ /^\.\/packmesh-agent_.*_amd64\.deb$/ {print substr($2,3)}' "$work/SHA256SUMS")
    [[ $package =~ ^packmesh-agent_([0-9]+\.[0-9]+\.[0-9]+-[0-9]+)_amd64\.deb$ ]] || fail 'Expected one Debian release package.'
    version=${BASH_REMATCH[1]}
fi
fetch "$package" "$url"
fetch "$package.sig" "$url"
file=$work/$package
gpg_local --verify "$file.sig" "$file"
if [[ $native == arch ]]; then
    info=$(bsdtar -xOf "$file" .PKGINFO)
    field() { awk -F ' = ' -v key="$1" '$1 == key {print substr($0,length(key)+4)}' <<< "$info"; }
    [[ $(field pkgname) == packmesh-agent && $(field pkgver) == "$version" &&
       $(field arch) == x86_64 ]] || fail 'Unexpected package metadata.'
    installed=$(pacman -Q | awk '$1 == "packmesh-agent" {print $2}')
    if [[ -n $installed ]]; then
        order=$(vercmp "$installed" "$version")
        [[ $order == -1 || $order == 0 ]] || fail "Refusing to downgrade packmesh-agent from $installed to $version."
    fi
    sudo pacman -U "$file"
else
    [[ $(dpkg-deb -f "$file" Package) == packmesh-agent &&
       $(dpkg-deb -f "$file" Version) == "$version" &&
       $(dpkg-deb -f "$file" Architecture) == amd64 ]] || fail 'Unexpected package metadata.'
    if [[ $channel == beta ]]; then
        # Query the database rather than treating a failed lookup as a fresh install.
        installed=$(dpkg-query -W -f='${Package} ${Version}\n' | awk '$1 == "packmesh-agent" {print $2}')
        if [[ -n $installed ]]; then
            dpkg --compare-versions "$installed" le "$version" ||
                fail "Refusing to downgrade packmesh-agent from $installed to $version."
        fi
    else
        installed=$(dpkg-query -W -f='${Version}' packmesh-agent 2>/dev/null || true)
        if [[ -n $installed ]] && dpkg --compare-versions "$installed" gt "$version"; then
            fail "Refusing to downgrade packmesh-agent from $installed to $version."
        fi
    fi
    sudo apt-get --no-remove install "$file"
fi
if [[ -e $HOME/.config/packmesh/agent.env || -L $HOME/.config/packmesh/agent.env ]]; then
    echo 'Keeping existing configuration.'
else
    packmesh-setup
fi