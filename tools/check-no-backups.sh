#!/usr/bin/env bash
# Backup guard (JC-424): owner backups (full exports of the shared records) must never be published.
# Usage: check-no-backups.sh <app dir>      Checks <app dir>/site/ (what publish.sh uploads).
# Fails (exit 1) if site/ has: a symlink or odd file type, a folder named backup(s), a file whose name
# looks like a backup/export/archive/database (backup, export, owner/public dump, .bak/.zip/.tar/.gz/.sql/
# .db/...), any .json other than .herenow/data.json, any file type outside the plain web list, or any
# file with the same contents as a file in <app dir>/backups (override: BACKUPS_DIR=<dir>).
# A backups path that is a symlink is followed; one that exists but is dangling or unreadable fails the check.
# Exit 2 for bad arguments or a missing site/. Any internal error also fails the check (fail closed).
# Output: counts and reasons only. It never prints file names (names can hold private values) or contents.
set -uo pipefail
[ $# -eq 1 ] && [ -n "$1" ] || { echo "BACKUP GUARD: usage: check-no-backups.sh <app dir>" >&2; exit 2; }
DIR="$1"; S="$DIR/site"; BK="${BACKUPS_DIR:-$DIR/backups}"; bad=0
[ -d "$S" ] && [ ! -L "$S" ] || { echo "BACKUP GUARD: site/ is missing or is a symlink" >&2; exit 2; }
fail(){ echo "BACKUP GUARD: $1" >&2; bad=1; }
cnt(){ printf '%s' "$1" | grep -c . || true; }

# 1. only plain files and folders (no symlinks, sockets, devices, pipes)
odd=$(find "$S" ! -type f ! -type d -print 2>/dev/null) || fail "could not scan site/ (find failed)"
[ "$(cnt "$odd")" = 0 ] || fail "$(cnt "$odd") symlink(s) or special file(s) under site/"

# 2. folders named like backups
d=$(find "$S" -type d \( -iname 'backup*' -o -iname '*backup' -o -iname 'export*' -o -iname 'dump*' \) -print 2>/dev/null) || fail "find failed (folders)"
[ "$(cnt "$d")" = 0 ] || fail "$(cnt "$d") backup-looking folder(s) under site/"

# 3. files named like backups, exports, owner/public dumps, archives or databases
f=$(find "$S" -type f \( -iname '*backup*' -o -iname '*export*' -o -iname '*dump*' -o -iname '*-owner-*' -o -iname '*-public-*' \
  -o -iname '*.bak' -o -iname '*.old' -o -iname '*.orig' -o -iname '*~' -o -iname '*.zip' -o -iname '*.tar' -o -iname '*.tgz' \
  -o -iname '*.gz' -o -iname '*.bz2' -o -iname '*.xz' -o -iname '*.7z' -o -iname '*.sql' -o -iname '*.db' -o -iname '*.sqlite*' \
  -o -iname '*.csv' -o -iname '*.ndjson' -o -iname '*.jsonl' \) -print 2>/dev/null) || fail "find failed (files)"
[ "$(cnt "$f")" = 0 ] || fail "$(cnt "$f") backup/export/archive-looking file(s) under site/"

# 4. the only .json allowed is the Site Data manifest
j=$(find "$S" -type f -iname '*.json' ! -path "$S/.herenow/data.json" -print 2>/dev/null) || fail "find failed (json)"
[ "$(cnt "$j")" = 0 ] || fail "$(cnt "$j") .json file(s) other than .herenow/data.json under site/"

# 5. only plain web file types (allow-list; add a type here on purpose if the app ever needs one)
t=$(find "$S" -type f ! -iname '*.html' ! -iname '*.js' ! -iname '*.css' ! -iname '*.png' ! -iname '*.ico' ! -iname '*.svg' \
  ! -iname '*.webmanifest' ! -iname '*.txt' ! -iname '_headers' ! -path "$S/.herenow/data.json" -print 2>/dev/null) || fail "find failed (types)"
[ "$(cnt "$t")" = 0 ] || fail "$(cnt "$t") file(s) of a type the app does not use under site/"

# 6. nothing in site/ may be a copy of a file in the owner backups folder.
#    If the backups path exists at all (a folder, a symlink to one, even a dangling link) it must resolve to a
#    readable folder, or the check fails. Symlinks inside it are followed one by one: each must resolve to a
#    readable regular file (its contents are compared); a dangling, unreadable or non-file link fails the check.
if [ -e "$BK" ] || [ -L "$BK" ]; then
  BKR=$(realpath -e -- "$BK" 2>/dev/null) && [ -d "$BKR" ] && [ -r "$BKR" ] && [ -x "$BKR" ] || { fail "backups path exists but does not resolve to a readable folder"; BKR=""; }
  if [ -n "$BKR" ]; then
    case "$BKR/" in "$(realpath -m "$S")"/*) fail "the backups folder is inside site/";; esac
    ERR=$(mktemp) || { echo "BACKUP GUARD: could not create a temp file" >&2; exit 2; }
    hb=""; badl=0
    while IFS= read -r -d '' e; do
      t="$e"; if [ -L "$e" ]; then t=$(realpath -e -- "$e" 2>/dev/null) || { badl=$((badl+1)); continue; }; fi
      if [ -f "$t" ] && [ -r "$t" ]; then h=$(sha256sum -- "$t" 2>/dev/null | cut -d' ' -f1); [ -n "$h" ] && hb="$hb$h"$'\n' || badl=$((badl+1)); else badl=$((badl+1)); fi
    done < <(find "$BKR" \( -type f -o -type l \) -print0 2>"$ERR")
    [ ! -s "$ERR" ] || fail "the backups folder has unreadable entries"
    rm -f "$ERR"
    [ "$badl" = 0 ] || fail "$badl entry(ies) in the backups folder are dangling or unreadable links, or not plain files"
    if hs=$(find "$S" -type f -exec sha256sum {} + 2>/dev/null | cut -d' ' -f1 | sort -u); then
      m=$(comm -12 <(printf '%s' "$hb" | sort -u) <(printf '%s\n' "$hs") | grep -c . || true)
      [ "$m" = 0 ] || fail "$m file(s) under site/ have the same contents as a file in the backups folder"
    else fail "could not compare site/ with the backups folder"; fi
  fi
fi
[ $bad = 0 ] && echo "backup guard: site/ has no backup-looking or export files"
exit $bad
