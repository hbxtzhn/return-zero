#!/usr/bin/env bash
set -euo pipefail
locked=false
stopped=false
swapped=false
log=
target=${1:-}
die() { echo "$1" >&2; exit 1; }
finish() {
  local code=$?
  trap - EXIT
  set +e
  if $stopped; then
    if $swapped; then
      systemctl stop "$SERVICE"
      mv -T "$app" "$candidate" || locked=false
    fi
    if [[ -d $lock/live ]]; then
      mv -T "$lock/live" "$app" || locked=false
    fi
    systemctl start "$SERVICE" || echo "Manual restart required" >&2
  fi
  if $locked; then rm -rf -- "$lock"; fi
  if ((code != 0)) && [[ -n $log ]]; then echo "Build and trial log: $log" >&2; fi
  if ((code == 0)); then echo "RESULT ok"; else echo "RESULT failed"; fi
  exit "$code"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

[[ $# == 1 && ( $target == rollback || $target =~ ^[0-9a-f]{40}$ ) ]] || die "Usage: deploy.sh <40-character commit> or rollback"
: "${SERVICE:?}" "${SERVICE_USER:?}" "${HEALTH_URL:?}" "${RABBITHOLE_DIR:?}" "${BACKUP_DIR:?}"
app=$(realpath -m "${APP_DIR:?}")
previous=$app.previous
lock=$app.deploy
scripts=$(dirname "$(realpath "$0")")
[[ $app != / && ! -L $APP_DIR && $SERVICE_USER != root && $SERVICE_USER != 0 ]] || die "Unsafe APP_DIR or SERVICE_USER"
for path in "$RABBITHOLE_DIR" "$BACKUP_DIR" "$scripts"; do
  dir=$(realpath -m "$path")
  [[ $dir/ != "$app/"* && $dir/ != "$previous/"* && $dir/ != "$lock/"* ]] || die "Keep scripts, data and backups outside deployment directories"
done
exec 9>>"$lock.flock"
flock -n 9 || die "Deployment already running or lock unavailable"
# A power loss between renames may leave the only working tree in scratch.
[[ ! -L $lock && ! -L $lock/live ]] || die "Unsafe deployment scratch path"
if [[ -e $lock/live ]]; then
  [[ ! -e $app && -d $lock/live ]] || die "Inspect $app and $lock/live before retrying; both preserved"
  mv -T "$lock/live" "$app"
  systemctl start "$SERVICE"
fi
[[ -d $app ]] || die "APP_DIR is missing or not a directory"
rm -rf -- "$lock"
(umask 066; mkdir "$lock")
locked=true

healthy() {
  curl -fsS --max-time 3 "$HEALTH_URL" | node -e '
    try {
      const status = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      process.exitCode = status.version === process.argv[1] ? 0 : 1;
    } catch { process.exitCode = 1; }
  ' "$target"
}

if [[ $target == rollback ]]; then
  candidate=$previous
  target=$(cat "$candidate/web/dist/version.txt")
  [[ $target =~ ^[0-9a-f]{7,40}$ ]] || die "Invalid previous version"
else
  : "${REPO_URL:?}"
  candidate=$lock/build/app
fi
if healthy || [[ $(cat "$app/web/dist/version.txt" 2>/dev/null || true) == "$target" ]]; then
  die "Already live"
fi

if [[ $candidate != "$previous" ]]; then
  mkdir "$lock/build"
  chown "$SERVICE_USER" "$lock/build"
  log=$lock.log
  rm -f -- "$log"
  (umask 077; : >"$log")
  chmod 600 "$log"
  (
    cd "$lock/build"
    runuser -u "$SERVICE_USER" -- git clone --no-checkout -- "$REPO_URL" app
    [[ -d app && ! -L app ]] || die "Invalid checkout directory"
    cd app
    runuser -u "$SERVICE_USER" -- git checkout --detach "$target"
    [[ $(runuser -u "$SERVICE_USER" -- git rev-parse HEAD) == "$target" ]] || die "Checkout version mismatch"
    export RABBITHOLE_COMMIT=$target
    runuser -u "$SERVICE_USER" -- npm ci
    runuser -u "$SERVICE_USER" -- npm run build
    runuser -u "$SERVICE_USER" -- npm prune --omit=dev
    # Port zero lets the kernel reserve a free loopback port without a race.
    runuser -u "$SERVICE_USER" -- node - "$target" <<'JS'
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { resolve } = require("node:path");
const child = spawn(process.execPath, ["bin/web-server.js", "--local"], {
  env: { PATH: process.env.PATH, HOST: "127.0.0.1", PORT: "0", RABBITHOLE_DIR: resolve("../trial") },
  stdio: ["ignore", "inherit", "pipe"],
});
process.exitCode = 1;
const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
child.once("close", () => clearTimeout(timer));
createInterface({ input: child.stderr }).on("line", async line => {
  console.error(line);
  const port = line.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
  if (!port) return;
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/api/status", { redirect: "error" });
    if (response.ok && (await response.json()).version === process.argv[2]) process.exitCode = 0;
    else console.error("Trial status or version mismatch");
  } finally {
    child.kill();
  }
});
JS
  ) >>"$log" 2>&1
  [[ ! -L $candidate && -d $candidate ]] || die "Invalid candidate directory"
fi

stopped=true
systemctl stop "$SERVICE"
bash "$scripts/backup.sh"
mv -T "$app" "$lock/live"
mv -T "$candidate" "$app"
swapped=true
systemctl start "$SERVICE"
for attempt in {1..15}; do
  if healthy; then
    if [[ -d $previous ]]; then mv -T "$previous" "$lock/older"; fi
    mv -T "$lock/live" "$previous"
    stopped=false
    exit 0
  fi
  sleep 1
done
die "Service status or version mismatch; restoring previous version"
