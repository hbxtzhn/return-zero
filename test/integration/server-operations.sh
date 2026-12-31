#!/usr/bin/env bash
set -euo pipefail
scripts=$PWD/scripts/server
bash -n "$scripts/backup.sh"
bash -n "$scripts/deploy.sh"
cd "$1"
export APP_DIR=$PWD/app RABBITHOLE_DIR=$PWD/data BACKUP_DIR=$PWD/backups
export SERVICE_USER=fixture SERVICE=fixture.service HEALTH_URL=http://localhost/api/status REPO_URL=fixture
mkdir -p tools app/web/dist data/assets/.staging data/server backups
echo '{"name":"test"}' >data/doc.json
echo private >data/server/config
echo image >data/assets/image
echo skip >data/assets/.staging/tmp
touch backups/return-zero-other.tar.gz
export BACKUP_KEEP=1
stub() {
  printf '#!/usr/bin/env bash\nset -eu\n%s\n' "$2" >"tools/$1"
  chmod +x "tools/$1"
}
export PATH="$PWD/tools:$PATH"
backup() { bash "$scripts/backup.sh"; }
if command -v flock >/dev/null; then
  (
    exec 7>>backups/.backup.flock
    flock -n 7
    if backup 2>diagnostic; then exit 1; fi
    grep -q 'Backup already running' diagnostic
  )
else
  stub flock ':'
fi
mkdir -p backups/.backup.lock/check
touch backups/.backup.lock/check/incomplete
backup
test ! -e backups/.backup.lock
archives=(backups/return-zero-2*.tar.gz)
mkdir restored
tar -xzf "${archives[0]}" -C restored
test ! -e restored/assets/.staging
diff -r --exclude=.staging data restored
echo broken >data/doc.json
if backup; then exit 1; fi
test -f "${archives[0]}"
cp restored/doc.json data/
touch backups/return-zero-20000101.tar.gz
backup
test ! -e backups/return-zero-20000101.tar.gz
test -f backups/return-zero-other.tar.gz

export REAL_TAR=$(command -v tar)
stub tar 'if [[ $1 == -czf ]]; then echo corrupt >"$2"; else exec "$REAL_TAR" "$@"; fi'
cp "${archives[0]}" saved.tar.gz
if backup; then exit 1; fi
cmp saved.tar.gz "${archives[0]}"
rm tools/tar
stub runuser 'shift 3; exec "$@"'
stub chown ':'
stub git 'case "$1" in
  clone) mkdir -p "${!#}/bin"; cp "$FIXTURE" "${!#}/bin/web-server.js";;
  checkout) echo "${!#}" >head;;
  rev-parse) cat head;;
  *) exit 1;;
esac'
stub npm 'if [[ "$*" == "run build" ]]; then mkdir -p web/dist; echo "$RABBITHOLE_COMMIT" >web/dist/version.txt; fi'
stub systemctl 'echo "$1" >>operations
if [[ $1 == start && -f fail ]]; then rm fail; exit 1; fi'
stub curl 'if [[ -f wrong ]]; then echo "{\"version\":\"wrong\"}"; else printf "{\"version\":\"%s\"}" "$(cat "$APP_DIR/web/dist/version.txt")"; fi'
stub sleep ':'
export FIXTURE=$PWD/trial.js
old=$(printf 'a%.0s' {1..40})
new=$(printf 'b%.0s' {1..40})
echo "$old" >app/web/dist/version.txt
deploy() {
  local result
  if result=$(bash "$scripts/deploy.sh" "$1"); then
    test "$2" = ok
  else
    test "$2" = failed
  fi
  test "$(tail -1 <<<"$result")" = "RESULT $2"
  test "$(grep -c '^RESULT ' <<<"$result")" = 1
}
mkdir app.deploy
deploy invalid failed 2>diagnostic
grep -q Usage diagnostic
echo 'console.error("failed trial fixture"); process.exit(1)' >trial.js
deploy "$new" failed 2>diagnostic
grep -q 'app.deploy.log' diagnostic
grep -q 'failed trial fixture' app.deploy.log
if [[ $OSTYPE == linux* ]]; then test "$(stat -c %a app.deploy.log)" = 600; fi
test ! -e app.deploy
test ! -e operations
mkdir app.deploy
mv app app.deploy/live
deploy "$old" failed
test "$(cat operations)" = start
test "$(cat app/web/dist/version.txt)" = "$old"
mkdir -p app.deploy/live
echo preserved >app.deploy/live/only-copy
deploy "$new" failed 2>diagnostic
grep -q 'live' diagnostic
test -f app.deploy/live/only-copy
mv app.deploy interrupted
echo 'const version = require("fs").readFileSync("web/dist/version.txt","utf8").trim();
const s = require("http").createServer((req,res)=>res.end(JSON.stringify({version})));
s.listen(0,"127.0.0.1",()=>console.error("listening on http://127.0.0.1:"+s.address().port));' >trial.js
touch fail
deploy "$new" failed
test "$(cat app/web/dist/version.txt)" = "$old"
test "$(tail -1 operations)" = start
touch wrong
deploy "$new" failed
test "$(cat app/web/dist/version.txt)" = "$old"
test "$(tail -4 operations)" = $'stop\nstart\nstop\nstart'
rm wrong
deploy "$new" ok
test "$(cat app/web/dist/version.txt)" = "$new"
deploy "$new" failed
deploy rollback ok
test "$(cat app/web/dist/version.txt)" = "$old"
