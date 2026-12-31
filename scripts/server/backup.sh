#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C
data=$(realpath -e "${RABBITHOLE_DIR:?}")
mkdir -p "${BACKUP_DIR:?}"
dest=$(realpath -e "$BACKUP_DIR")
keep=${BACKUP_KEEP:-14}
[[ -d $data && $data != / && $dest/ != "$data/"* && $keep =~ ^[1-9][0-9]{0,5}$ ]] ||
  { echo "Invalid data directory, backup destination or BACKUP_KEEP" >&2; exit 1; }

exec 8>>"$dest/.backup.flock"
flock -n 8 || { echo "Backup already running or lock unavailable" >&2; exit 1; }
lock=$dest/.backup.lock
[[ $data/ != "$lock/"* ]] || { echo "Data directory inside backup scratch" >&2; exit 1; }
rm -rf -- "$lock"
mkdir "$lock"
trap 'rm -rf -- "$lock"' EXIT
archive=$lock/archive.tar.gz
# An atomic document rename can change directory metadata during traversal.
# Retry a changed snapshot, never publish a tar with warnings about lost files.
for attempt in 1 2 3; do
  if tar -czf "$archive" --exclude='./assets/.staging' --exclude='*.json.*.tmp' --exclude='./assets/*/.*.tmp' -C "$data" .; then
    break
  else
    code=$?
    if [[ $code != 1 || $attempt == 3 ]]; then exit "$code"; fi
  fi
done
chmod 600 "$archive"
tar -tzf "$archive" >/dev/null
mkdir "$lock/check"
tar -xzf "$archive" -C "$lock/check"
node - "$lock/check" <<'JS'
const fs = require("node:fs");
process.chdir(process.argv[2]);
for (const name of fs.readdirSync(".")) {
  if (!name.endsWith(".json")) continue;
  try {
    if (!fs.lstatSync(name).isFile()) throw new Error();
    JSON.parse(fs.readFileSync(name, "utf8"));
  } catch {
    console.error("Invalid JSON in backup");
    process.exit(1);
  }
}
JS
mv -fT "$archive" "$dest/return-zero-$(date -u +%Y%m%d).tar.gz"
shopt -s nullglob
daily=("$dest"/return-zero-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].tar.gz)
for ((i=0; i<${#daily[@]}-keep; i++)); do
  rm -- "${daily[i]}"
done
