#!/usr/bin/env bash
set -euo pipefail
t=$(dirname "$0")/image-tags.sh s=abc123
check() { local want=$1 got; shift; got=$(printf '%s\n' "${TAGS[@]}" | "$t" "$@" | paste -sd' '); [[ $got == "$want" ]] || { echo "FAIL $*: got '$got' want '$want'"; exit 1; }; echo "ok $1 -> $got"; }
TAGS=()
check "main edge sha-${s:0:7} $s" refs/heads/main $s 0.1.1
check "0.1.1 $s 0.1 latest" refs/tags/v0.1.1 $s 0.1.1
TAGS=(v0.1.1 v0.2.0 v0.2.1-rc.1)
check "0.1.2 $s 0.1" refs/tags/v0.1.2 $s 0.1.2           # older line: no latest
TAGS=(v0.1.1 v0.1.3 v0.2.0)
check "0.1.2 $s" refs/tags/v0.1.2 $s 0.1.2              # older patch: no X.Y, no latest
check "0.3.0-rc.1 $s" refs/tags/v0.3.0-rc.1 $s 0.3.0-rc.1  # prerelease: no moving tags
TAGS=(v0.1.10 v0.1.9)
check "0.1.11 $s 0.1 latest" refs/tags/v0.1.11 $s 0.1.11 # numeric, not lexical
for bad in "refs/tags/v0.1.1 $s 0.1.2" "refs/tags/v01.1.1 $s 01.1.1" "refs/heads/dev $s 0.1.1"; do
  if "$t" $bad </dev/null 2>/dev/null; then echo "FAIL accepted: $bad"; exit 1; fi; echo "ok rejected $bad"
done
echo PASS
