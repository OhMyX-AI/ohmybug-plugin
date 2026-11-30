#!/usr/bin/env bash
# The macOS upload workflow runs only when a file it tests changes. This check
# fails when the script or its tests read a file beside them that the workflow's
# path lists (pull_request and push) do not name: such a file would change
# without macOS ever running.
set -eu
cd "$(dirname "$0")/.."
H=plugins/bughunter/hooks
W=.github/workflows/upload-macos.yaml
want="$H/omb-upload.sh $H/omb-upload-test.sh $H/omb-paths-test.sh $W"
# Siblings read as $DIR/<file> (the script) or $G/<file> (the tests).
for f in $(grep -ohE '\$(DIR|G)/[A-Za-z0-9_.-]+\.(sh|py)' "$H/omb-upload.sh" "$H/omb-upload-test.sh" "$H/omb-paths-test.sh" | sed -E 's/^\$(DIR|G)\///' | sort -u); do
  want="$want $H/$f"
done
fails=0
for p in $want; do
  n=$(grep -cE "^[[:space:]]*- $p\$" "$W" || true)
  [ "$n" = 2 ] || { echo "FAIL $W lists $p $n times, not once under pull_request and once under push" >&2; fails=$((fails + 1)); }
done
[ "$fails" = 0 ] && echo "macos-paths: ok ($(echo $want | wc -w | tr -d ' ') paths)"
[ "$fails" = 0 ]
