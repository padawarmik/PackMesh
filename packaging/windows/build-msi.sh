#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 && -n $1 && $1 != /* ]] || { echo "Usage: $0 relative-release-dir" >&2; exit 2; }
source_file="$PWD/packaging/windows/packmesh.wxs"
cd -- "$1"
files=(packmesh-{agent,installer,poll,gui}.exe)
for exe in "${files[@]}"; do
    [[ -f $exe && -s $exe && ! -L $exe ]] || { echo "Missing or invalid $exe" >&2; exit 1; }
done
work=$(mktemp -d .msi.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
msi=packmesh-agent-x64.msi
wixl -a x64 -o "$work/$msi" "$source_file"
msiextract -C "$work/out" "$work/$msi"
[[ $(find "$work/out" -type f | wc -l) == ${#files[@]} ]]
for exe in "${files[@]}"; do
    cmp "$exe" "$work/out/PackMesh/$exe"
done
mv -fT -- "$work/$msi" "$msi"
