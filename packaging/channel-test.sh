#!/usr/bin/env bash
# Offline: a private PATH contains no real downloader or installer.
set -euo pipefail
cd "$(dirname "$0")"
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export HOME=$root TMPDIR=$root log=$root/log
mkdir -p "$root/bin" "$HOME/.config/packmesh"
touch "$HOME/.config/packmesh/agent.env"
# Substitute host detection in the test copy only (also runs in root CI).
sed -e '/^(( EUID /d' -e 's|^source /etc/os-release$|ID=$distro|' install.sh > "$root/install.sh"
for cmd in bash awk mkdir mktemp rm sha256sum; do
    ln -s "$(command -v "$cmd")" "$root/bin/$cmd"
done
cat > "$root/mock" <<'EOF'
#!/bin/bash
set -eu
case ${0##*/} in
    uname) echo x86_64 ;;
    curl)
        echo "${!#}" >> "$log"
        case ${!#} in
            */SHA256SUMS) echo 'hash  ./packmesh-agent_0.8.0-1_amd64.deb' > "$2" ;;
            */install.sh) echo 'exit 1' > "$2" ;;
            *) : > "$2" ;;
        esac ;;
    gpg)
        case " $* " in
            *' --show-keys '*) echo "fpr:::::::::${key_id:-1153E6C17239FDBD4D37627FF00879426E21ADC1}:" ;;
            *' --verify '*) echo "verify ${6##*/} ${7##*/}" >> "$log"; [[ ! ${bad_sig:-} ]] ;;
            *' --import '*) : ;;
            *) exit 2 ;;
        esac ;;
    dpkg) case $1 in
        --print-architecture) echo amd64 ;;
        --compare-versions) [[ $2 == 0.8.0-1 && $3 == le && $4 == 0.9.0~rc.1-1 ]] ;;
        *) exit 2 ;;
    esac ;;
    dpkg-query)
        [[ ! ${query_error:-} ]] || exit 2
        if [[ ${!#} == packmesh-agent ]]; then echo "${installed:-}"
        else echo "packmesh-agent ${installed:-0.8.0-1}"; fi ;;
    dpkg-deb) case $3 in
        Package) echo "${name:-packmesh-agent}" ;;
        Version) echo "${metadata:-0.9.0~rc.1-1}" ;;
        Architecture) echo "${arch:-amd64}" ;;
    esac ;;
    pacman) [[ $* == -Q ]]; echo "packmesh-agent ${installed:-0.8.0-1}" ;;
    vercmp)
        [[ $2 == 0.9.0rc1-1 ]] || exit 2
        case $1 in 0.8.0-1) echo -1 ;; 0.9.0-1|0.9.0rc2-1) echo 1 ;; *) exit 2 ;; esac ;;
    bsdtar)
        [[ ${!#} == .PKGINFO ]]
        echo "pkgname = ${name:-packmesh-agent}"
        echo "pkgver = ${metadata:-0.9.0rc1-1}"
        echo "arch = ${arch:-x86_64}" ;;
    sudo) path=${!#}; echo "sudo ${*:1:$#-1} ${path##*/}" >> "$log" ;;
    *) exit 2 ;;
esac
EOF
chmod +x "$root/mock"
for cmd in uname curl gpg dpkg dpkg-deb dpkg-query sudo apt-get pacman vercmp bsdtar; do
    ln -s "$root/mock" "$root/bin/$cmd"
done
export distro=debian
invoke() {
    : > "$log"
    PATH=$root/bin bash "$root/install.sh" "$@"
}
beta=(--channel beta --version 0.9.0-rc.1)
base=https://github.com/padawarmik/PackMesh/releases/download/v0.9.0-rc.1
deb=packmesh-agent_0.9.0~rc.1-1_amd64.deb
invoke "${beta[@]}"
grep -Fxq "$base/$deb" "$log"
grep -Fxq "$base/$deb.sig" "$log"
grep -Fxq "verify $deb.sig $deb" "$log"
grep -Fxq "sudo apt-get --no-remove install $deb" "$log"
reject() {
    if invoke "$@" > "$root/output" 2>&1 || grep -q '^sudo ' "$log"; then
        echo "Expected refusal: $*" >&2
        cat "$log" >&2
        exit 1
    fi
}
query_error=yes reject "${beta[@]}"
metadata=0.8.0-1 invoke
grep -Fxq 'https://github.com/padawarmik/PackMesh/releases/latest/download/SHA256SUMS' "$log"
export distro=arch
pkg=packmesh-agent-0.9.0rc1-1-x86_64.pkg.tar.zst
invoke "${beta[@]}"
grep -Fxq "$base/$pkg" "$log"
grep -Fxq "$base/$pkg.sig" "$log"
grep -Fxq "verify $pkg.sig $pkg" "$log"
grep -Fxq "sudo pacman -U $pkg" "$log"
installed=0.9.0rc2-1 reject "${beta[@]}"
reject
grep -Fxq 'https://raw.githubusercontent.com/padawarmik/PackMesh/main/packaging/arch/install.sh' "$log"
grep -q 'FAILED' "$root/output"
for distro in arch debian; do
    reject --channel beta
    reject --version 0.9.0-rc.1
    for invalid in 0.9.0 v0.9.0-rc.1 0.9.0-rc.01 0.9.0-rc.1/other 0.9.0-beta.1; do
        reject --channel beta --version "$invalid"
        [[ ! -s $log ]]
    done
    key_id=wrong reject "${beta[@]}"
    bad_sig=yes reject "${beta[@]}"
    name=other reject "${beta[@]}"
    metadata=0.9.0-1 reject "${beta[@]}"
    arch=arm64 reject "${beta[@]}"
    installed=0.9.0-1 reject "${beta[@]}"
done
echo 'Channel checks passed.'