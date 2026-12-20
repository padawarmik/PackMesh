#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
build=$(realpath "$(dirname "$0")/build.sh")
t=$(mktemp -d)
export GNUPGHOME="$t/gpg" HOME="$t" TMPDIR="$t"
trap 'gpgconf --kill gpg-agent || :; rm -rf -- "$t"' EXIT
cd "$t"
mkdir -m700 gpg
mkdir -p repo deb/DEBIAN usr/share/packmesh
printf 'fixture\n' > usr/share/packmesh/probe
cat > deb/DEBIAN/control <<'EOF'
Package: packmesh-probe
Version: 1.0-1
Architecture: amd64
Maintainer: Test <test@example.invalid>
Description: Repository probe
EOF
dpkg-deb --build --root-owner-group deb repo/packmesh-probe_1.0-1_amd64.deb
cat > .PKGINFO <<'EOF'
pkgname = packmesh-probe
pkgver = 1.0-1
pkgdesc = Repository probe
arch = x86_64
size = 8
EOF
bsdtar --zstd -cf repo/packmesh-probe-1.0-1-x86_64.pkg.tar.zst .PKGINFO usr

gpg --batch --generate-key <<'EOF'
%no-protection
Key-Type: eddsa
Key-Curve: ed25519
Key-Usage: sign
Name-Real: Repository Test
Expire-Date: 0
%commit
EOF
GPG_KEY_ID=$(gpg --list-keys --with-colons | awk -F: '/^fpr/{print $10; exit}')
export GPG_KEY_ID
(
    cd repo
    gpg --armor --comment 'Release runner' --export "$GPG_KEY_ID" > packmesh-signing-key.asc
    for f in *.deb *.pkg.tar.zst; do gpg --batch --detach-sign "$f"; done
    repo-add --sign --key "$GPG_KEY_ID" packmesh.db.tar.gz ./*.pkg.tar.zst
    touch private.txt
)
bash "$build" repo site
cmp repo/packmesh-signing-key.asc site/packmesh-signing-key.asc
[[ ! -e site/private.txt && -z $(find site -type l -print) ]]
for f in repo/*.deb{,.sig}; do cmp "$f" "site/apt/${f##*/}"; done
for f in repo/{*.pkg.tar.zst,packmesh.db,packmesh.files}{,.sig}; do
    cmp "$f" "site/arch/x86_64/${f##*/}"
done

mkdir -p lists/partial archives/partial empty
touch status
printf 'deb [arch=amd64 signed-by=%s/site/packmesh-signing-key.asc] file:%s/site/apt ./\n' "$t" "$t" > sources.list
cat > apt.conf <<EOF
Dir::Etc::parts "$t/empty";
Dir::Etc::main "-";
Dir::Etc::sourcelist "$t/sources.list";
Dir::Etc::sourceparts "-";
Dir::State "$t";
Dir::State::status "$t/status";
Dir::Cache "$t";
Dir::Log "$t";
APT::Architecture "amd64";
EOF
export APT_CONFIG="$t/apt.conf"
apt-get -eany update
apt-get download packmesh-probe=1.0-1
cmp repo/*.deb ./*.deb

mkdir -p db/local cache root client
chmod 700 client
gpg --dearmor < site/packmesh-signing-key.asc > client/pubring.gpg
printf '%s:6:\n' "$GPG_KEY_ID" | gpg --homedir "$t/client" --import-ownertrust
cat > pacman.conf <<EOF
[options]
RootDir = $t/root
DBPath = $t/db
CacheDir = $t/cache
LogFile = $t/pacman.log
GPGDir = $t/client
Architecture = x86_64
SigLevel = Required DatabaseRequired
[packmesh]
Server = file://$t/site/arch/x86_64
EOF
fakeroot pacman --config "$t/pacman.conf" -Syw --noconfirm packmesh-probe
cmp repo/*.pkg.tar.zst cache/*.pkg.tar.zst
fakeroot pacman --config "$t/pacman.conf" -Fy
pacman --config "$t/pacman.conf" -Fl packmesh-probe | grep -F 'usr/share/packmesh/probe'

reject() {
    if bash "$build" repo rejected > build.log 2>&1 || [[ -e rejected ]]; then
        echo "Unexpected publication: $1" >&2
        exit 1
    fi
}
printf 'corruption' >> repo/packmesh-probe_1.0-1_amd64.deb
reject 'tampered Debian package'
cp site/apt/*.deb repo/
rm repo/packmesh.files.sig
reject 'missing file database signature'
cp site/arch/x86_64/packmesh.files.sig repo/
cp repo/*.deb.sig repo/packmesh-signing-key.asc
reject 'wrong public key'
echo 'Repository checks passed'
