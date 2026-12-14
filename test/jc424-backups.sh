#!/usr/bin/env bash
# JC-424 tests (backup guard): tools/check-no-backups.sh, its use in publish.sh, the build.py asset check,
# and the .gitignore backup patterns. PLACEHOLDER values in a temp copy only; never the real
# secret-config.json, never the real backups folder, never the live site, never publishes.
# Usage: bash test/jc424-backups.sh      Needs: bash, python3, jq, find, sha256sum, git.
set -u
REPO=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); chmod 700 "$T"; A=$T/app; mkdir -p "$A"
cleanup(){ chmod -R u+rwx "$T" 2>/dev/null; rm -rf "$T"; }; trap cleanup EXIT
cp -r "$REPO/src" "$REPO/tools" "$REPO/test" "$REPO/publish.sh" "$A/"; rm -rf "$A/test/node_modules"
PT=placeholdertoken0000000000000000abcd; PC=placeholder_coll_000000000000000000abcd
printf '{"slug":"placeholder-slug-0000","path_token":"%s","collection":"%s"}\n' "$PT" "$PC" > "$A/secret-config.json"; chmod 600 "$A/secret-config.json"
export CAT_HEALTH_DIR=$A
pass=0; failn=0
ok(){ echo "PASS: $1"; pass=$((pass+1)); }; no(){ echo "FAIL: $1"; failn=$((failn+1)); }
G=$A/tools/check-no-backups.sh; S=$A/site
build(){ rm -rf "$A/backups"; python3 "$A/tools/build.py" >/dev/null; }
guard(){ out=$(bash "$G" "$A" 2>&1); rc=$?; }
leak(){ printf '%s' "$1" | grep -qF -e "$PT" -e "$PC" -e "BACKUPSECRET"; }

echo "== 1. clean build passes"
build; guard; [ $rc = 0 ] && ok "guard passes on a clean build" || { no "clean build rc=$rc: $out"; }
leak "$out" && no "guard output leaked a value" || ok "guard output has no token/collection"

echo "== 2. each kind of backup-looking file makes it fail (and the output never names the file)"
trip(){ build; ( eval "$2" ); chmod -R u+rw "$S" 2>/dev/null; guard
  [ $rc = 1 ] && printf '%s' "$out" | grep -q "BACKUP GUARD" && ok "fails: $1" || no "accepted: $1 (rc=$rc)"
  leak "$out" && no "output leaked a name/value ($1)"; }
trip "a backups folder" 'mkdir "$S/backups"; echo x > "$S/backups/a.txt"'
trip "a Backup-named folder" 'mkdir "$S/Backup-old"'
trip "owner export json" 'echo "{}" > "$S/old-slug-owner-20260101.json"'
trip "a public dump json" 'echo "{}" > "$S/$PT/old-public-1.json"'
trip "a file with backup in the name" 'echo x > "$S/$PT/backup.txt"'
trip "export file" 'echo x > "$S/$PT/records-export.txt"'
trip "a .zip" 'echo x > "$S/$PT/a.zip"'
trip "a .tar.gz" 'echo x > "$S/$PT/a.tar.gz"'
trip "a .sql" 'echo x > "$S/$PT/a.sql"'
trip "a .sqlite file" 'echo x > "$S/$PT/a.sqlite3"'
trip "a .csv" 'echo x > "$S/a.csv"'
trip "a .bak" 'echo x > "$S/index.html.bak"'
trip "an extra .json (not the manifest)" 'echo "{}" > "$S/$PT/data.json"'
trip "a .json at the top" 'echo "{}" > "$S/records.json"'
trip "a file type the app does not use" 'echo x > "$S/$PT/notes.pdf"'
trip "a symlink" 'ln -s /etc/hostname "$S/link.txt"'
trip "a dangling symlink" 'ln -s /nonexistent "$S/dead.txt"'

echo "== 3. a copy of a file in the backups folder is caught even under an innocent name"
build; mkdir "$A/backups"; echo '{"records":[{"note":"BACKUPSECRET"}]}' > "$A/backups/real-owner-1.json"
guard; [ $rc = 0 ] && ok "passes while no copy exists" || no "backups present but no copy: rc=$rc"
cp "$A/backups/real-owner-1.json" "$S/$PT/logo.txt"; guard
[ $rc = 1 ] && printf '%s' "$out" | grep -q "same contents" && ok "fails on a renamed copy of a backup" || no "renamed copy accepted rc=$rc"
leak "$out" && no "copy check leaked a name/content" || ok "copy check prints a count only"
build; mkdir "$A/backups"; BACKUPS_DIR="$A/elsewhere"; mkdir "$BACKUPS_DIR"; echo same > "$BACKUPS_DIR/x"; echo same > "$S/$PT/y.txt"
out=$(BACKUPS_DIR="$BACKUPS_DIR" bash "$G" "$A" 2>&1); rc=$?; [ $rc = 1 ] && ok "BACKUPS_DIR override is honored" || no "BACKUPS_DIR override ignored rc=$rc"
unset BACKUPS_DIR

echo "== 3b. symlinked backups folder, and symlinks inside it (round-1 must-fixes; run as a normal user, not root)"
if [ "$(id -u)" = 0 ]; then echo "SKIP: running as root (permission probes would pass)"; fi
REAL=$T/realbk; ELSE=$T/elsewhere
fresh(){ build; rm -rf "$REAL" "$ELSE"; mkdir "$REAL" "$ELSE"; echo '{"records":[{"note":"BACKUPSECRET"}]}' > "$ELSE/real.json"; }
expect_fail(){ guard; [ $rc = 1 ] && printf '%s' "$out" | grep -q "BACKUP GUARD" && ok "fails: $1" || no "accepted: $1 (rc=$rc)"; leak "$out" && no "output leaked a name/value ($1)"; }
expect_pass(){ guard; [ $rc = 0 ] && ok "passes: $1" || no "rejected: $1 (rc=$rc: $out)"; }
fresh; cp "$ELSE/real.json" "$REAL/a.json"; ln -s "$REAL" "$A/backups"; expect_pass "backups is a symlink to a folder, no copy in site/"
cp "$REAL/a.json" "$S/$PT/logo.txt"; expect_fail "backups is a symlink to a folder and site/ has a renamed copy (MF-1)"
fresh; ln -s "$T/does-not-exist" "$A/backups"; expect_fail "backups is a dangling symlink (MF-1)"
fresh; ln -s "$ELSE/real.json" "$A/backups"; expect_fail "backups is a symlink to a plain file"
fresh; ln -s "$REAL" "$T/hop"; ln -s "$T/hop" "$A/backups"; cp "$ELSE/real.json" "$REAL/a.json"; cp "$ELSE/real.json" "$S/$PT/logo.txt"; expect_fail "backups is a chain of symlinks and site/ has a copy"
fresh; cp "$ELSE/real.json" "$REAL/a.json"; cp "$ELSE/real.json" "$S/$PT/logo.txt"; ln -s "$REAL" "$T/viaenv"
out=$(BACKUPS_DIR="$T/viaenv" bash "$G" "$A" 2>&1); rc=$?; [ $rc = 1 ] && ok "fails: BACKUPS_DIR is a symlink and site/ has a copy" || no "BACKUPS_DIR symlink accepted rc=$rc"
out=$(BACKUPS_DIR="$T/nope-dangling" bash "$G" "$A" 2>&1); rc=$?; [ $rc = 0 ] && ok "passes: BACKUPS_DIR points at nothing at all (no backups exist)" || no "missing BACKUPS_DIR rejected rc=$rc"
fresh; ln -s "$ELSE/real.json" "$REAL/link.json"; ln -s "$REAL" "$A/backups"; expect_pass "a symlink inside backups/ with no copy in site/"
cp "$ELSE/real.json" "$S/$PT/logo.txt"; expect_fail "a backup kept as a symlink inside backups/ and a renamed copy in site/ (MF-2)"
fresh; mkdir "$A/backups"; ln -s "$ELSE/real.json" "$A/backups/link.json"; cp "$ELSE/real.json" "$S/$PT/logo.txt"; expect_fail "same, with a plain backups/ folder (MF-2)"
fresh; mkdir "$A/backups"; ln -s ../../elsewhere/real.json "$A/backups/rel.json"; cp "$ELSE/real.json" "$S/$PT/logo.txt"; expect_fail "a relative symlink in backups/ and a renamed copy in site/"
fresh; mkdir "$A/backups"; ln -s "$ELSE/real.json" "$A/backups/l1"; ln -s "$A/backups/l1" "$A/backups/l2"; cp "$ELSE/real.json" "$S/$PT/logo.txt"; expect_fail "a link to a link inside backups/ and a copy in site/"
fresh; mkdir "$A/backups"; ln -s "$T/gone.json" "$A/backups/dead.json"; expect_fail "a dangling symlink inside backups/ (fails closed)"
fresh; mkdir "$A/backups"; ln -s "$ELSE" "$A/backups/dirlink"; expect_fail "a symlink to a folder inside backups/ (cannot be compared, fails closed)"
fresh; mkdir "$A/backups" "$A/backups/sub"; cp "$ELSE/real.json" "$A/backups/sub/deep.json"; ln -s "$A/backups/sub/deep.json" "$A/backups/top-link"; cp "$ELSE/real.json" "$S/$PT/logo.txt"; expect_fail "copy of a file kept in a subfolder of backups/"
if [ "$(id -u)" != 0 ]; then
  fresh; mkdir "$A/backups"; echo x > "$A/backups/locked.json"; chmod 000 "$A/backups/locked.json"; expect_fail "an unreadable file in backups/"; chmod 600 "$A/backups/locked.json"
  fresh; mkdir -p "$A/backups/sub"; echo x > "$A/backups/sub/f.json"; chmod 000 "$A/backups/sub"; expect_fail "an unreadable subfolder in backups/"; chmod 700 "$A/backups/sub"
  fresh; mkdir "$A/backups"; echo x > "$A/backups/f.json"; chmod 000 "$A/backups"; expect_fail "an unreadable backups/ folder"; chmod 700 "$A/backups"
  fresh; mkdir "$A/backups"; echo x > "$ELSE/locked"; chmod 000 "$ELSE/locked"; ln -s "$ELSE/locked" "$A/backups/l"; expect_fail "a symlink in backups/ to an unreadable file"; chmod 600 "$ELSE/locked"
fi
fresh; mkdir "$A/backups"; expect_pass "an empty backups/ folder"

echo "== 4. guard fails on its own errors"
bash "$G" >/dev/null 2>&1; [ $? = 2 ] && ok "no argument -> exit 2" || no "no-arg"
bash "$G" "$T/nothing-here" >/dev/null 2>&1; [ $? = 2 ] && ok "missing site/ -> exit 2" || no "missing site accepted"
build; mv "$S" "$T/realsite"; ln -s "$T/realsite" "$S"; bash "$G" "$A" >/dev/null 2>&1; [ $? = 2 ] && ok "site/ as a symlink -> exit 2" || no "symlinked site accepted"
rm -f "$S"; mv "$T/realsite" "$S"

echo "== 5. publish.sh uses the guard (dry run, so nothing is published)"
build; out=$(PUBLISH_DRY_RUN=1 bash "$A/publish.sh" 2>&1); rc=$?; [ $rc = 0 ] && ok "dry run passes on a clean build" || no "dry run rc=$rc: $out"
build; echo x > "$S/$PT/old-owner-1.json"; chmod 600 "$S/$PT/old-owner-1.json"
out=$(SKIP_BUILD=1 PUBLISH_DRY_RUN=1 bash "$A/publish.sh" 2>&1); rc=$?
[ $rc != 0 ] && printf '%s' "$out" | grep -q "NOT publishing" && ok "publish refuses with a backup-looking file in site/" || no "publish accepted (rc=$rc)"
leak "$out" && no "publish refusal leaked a value" || ok "publish refusal output has no token/collection"
build; mkdir "$A/backups"; echo '{"x":1}' > "$A/backups/b.json"; cp "$A/backups/b.json" "$S/$PT/b.txt"; chmod 600 "$S/$PT/b.txt"
out=$(SKIP_BUILD=1 PUBLISH_DRY_RUN=1 bash "$A/publish.sh" 2>&1); rc=$?; [ $rc != 0 ] && ok "publish refuses a copy of a backup" || no "publish accepted a backup copy"
build; grep -q 'check-no-backups' "$A/publish.sh" && ok "publish.sh calls the guard before any upload" || no "guard not wired"
[ "$(grep -n 'check-no-backups' "$A/publish.sh" | head -1 | cut -d: -f1)" -lt "$(grep -n 'release-gate' "$A/publish.sh" | head -1 | cut -d: -f1)" ] && ok "guard runs before the release gate/upload" || no "guard order"

echo "== 6. build.py: src/assets must hold plain files only"
rm -f "$A/src/assets/evil-link"; ln -s /etc/hostname "$A/src/assets/evil-link"; out=$(python3 "$A/tools/build.py" 2>&1); rc=$?
[ $rc = 2 ] && printf '%s' "$out" | grep -q "plain files only" && ok "build refuses a symlink in src/assets" || no "build accepted a symlinked asset rc=$rc"
rm -f "$A/src/assets/evil-link"; build; ok "build works again without it"

echo "== 7. .gitignore keeps backup-looking files out of git"
for f in backups/x.json old-slug-owner-20260101.json old-slug-public-20260101.json my-backup.json; do
  git -C "$REPO" check-ignore -q "$f" && ok ".gitignore drops $f" || no "$f not ignored"; done
git -C "$REPO" check-ignore -q secret-config.example.json && no "example config is ignored" || ok "secret-config.example.json stays tracked"
[ -z "$(git -C "$REPO" ls-files | grep -iE 'backup|-owner-|-public-' | grep -vxF -e test/jc424-backups.sh -e tools/check-no-backups.sh)" ] && ok "no backup-looking file is tracked" || no "a backup-looking file is tracked"

echo; echo "TOTAL pass=$pass fail=$failn"; [ $failn = 0 ]
