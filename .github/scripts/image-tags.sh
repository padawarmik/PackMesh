#!/usr/bin/env bash
# Usage: image-tags.sh <ref> <sha> <cargo-version>   (existing git tags on stdin)
# Prints one image tag per line.
#   refs/heads/main      -> main, edge, sha-<short>, <sha>
#   refs/tags/vX.Y.Z     -> X.Y.Z, <sha>, plus X.Y / latest only if this is the
#                           highest stable release in that line / overall.
#   refs/tags/vX.Y.Z-pre -> X.Y.Z-pre, <sha> (never moves stable tags)
set -euo pipefail
ref=$1 sha=$2 cargo=$3
case $ref in
  refs/heads/main) printf '%s\n' main edge "sha-${sha:0:7}" "$sha"; exit ;;
  refs/tags/v*) v=${ref#refs/tags/v} ;;
  *) echo "unsupported ref: $ref" >&2; exit 1 ;;
esac
[[ $v =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$ ]] || { echo "not SemVer: v$v" >&2; exit 1; }
[[ $v == "$cargo" ]] || { echo "tag v$v does not match Cargo.toml $cargo" >&2; exit 1; }
printf '%s\n' "$v" "$sha"
[[ -z ${BASH_REMATCH[4]} ]] || exit 0
minor=${BASH_REMATCH[1]}.${BASH_REMATCH[2]}
stable=$( { grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true; echo "v$v"; } | sed 's/^v//' | sort -uV)
[[ $(grep -E "^${minor//./\\.}\." <<<"$stable" | tail -1) == "$v" ]] && echo "$minor"
[[ $(tail -1 <<<"$stable") == "$v" ]] && echo latest
exit 0
