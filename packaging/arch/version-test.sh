#!/usr/bin/env bash
# Exercise the release gate without modifying the checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/packaging"
cp -r packaging/arch "$work/packaging/"
cd "$work"
fixture() {
    printf '[package]\nname = "packmesh"\nversion = "%s"\n' "$1" > Cargo.toml
    printf '[[package]]\nname = "packmesh"\nversion = "%s"\n' "${3:-$1}" > Cargo.lock
    printf 'pkgver=%s\npkgrel=%s\n' "$2" "${4:-1}" > packaging/arch/PKGBUILD
}
reject() {
    if packaging/arch/test.sh "$@" >/dev/null 2>&1; then
        echo "Unexpectedly accepted $*" >&2; exit 1
    fi
}
fixture 1.2.3-rc.10 1.2.3rc10
packaging/arch/test.sh v1.2.3-rc.10
reject v1.2.3
reject v1.2.3rc10
fixture 1.2.3-rc.10 1.2.3rc10 '' 2
reject v1.2.3-rc.10
fixture 1.2.3 1.2.3
packaging/arch/test.sh v1.2.3
reject v1.2.3-rc.1
fixture 1.2.3-rc.1 1.2.3
reject v1.2.3-rc.1
fixture 1.2.3 1.2.3 1.2.3-rc.1
reject v1.2.3
for bad in 01.2.3 1.2.3-rc.0 1.2.3-rc.01 1.2.3-beta.1 1.2.3+build; do
    fixture "$bad" "${bad/-rc./rc}"
    reject "v$bad"
done
[[ $(vercmp 1.2.3rc9-1 1.2.3rc10-1) == -1 ]]
[[ $(vercmp 1.2.3rc10-1 1.2.3-1) == -1 ]]
