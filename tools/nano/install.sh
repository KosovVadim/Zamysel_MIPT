#!/bin/sh
# Runs on the designated FriendlyWrt host after copying a release.
set -eu
umask 077
root=/opt/deepseek-harness/alpine
base=/opt/zamysel/workspace
service=/etc/init.d/zamysel-workspace
release=$1
deps=$2
exec 9>"$base/install.lock"
flock -n 9 || { echo 'Another deployment is in progress' >&2; exit 1; }
cd "$base/releases/$release"
test -d "$base/$deps/node_modules"
ln -s "$base/$deps/node_modules" node_modules
run() {
    /usr/sbin/chroot --skip-chdir --userspec=61044:61044 / "$root/lib/ld-musl-aarch64.so.1" \
        --library-path "$root/lib:$root/usr/lib" "$root/usr/bin/node" --no-warnings "$@"
}
for port in 18311 18312; do curl -fsS --max-time 10 "http://127.0.0.1:$port/health" >/dev/null; done
run -e "require('sharp');require('@electric-sql/pglite')"
run --check scripts/worker.ts
run --check tools/nano/agent.mjs
run --check tools/nano/check-services.mjs
previous=$(readlink "$base/current" || true)
if [ -x "$service" ]; then
    cp "$service" "$base/previous-service"
    "$service" stop
fi
switch() {
    ln -s "$1" "$base/next-$$"
    mv -Tf "$base/next-$$" "$base/current"
}
# procd returns from stop before the child closes its WAL and SQLite handles.
wait_stopped() {
    for i in $(seq 1 25); do
        if ! ps w | grep -Eq '^[[:space:]]*[0-9]+[[:space:]]+6104[456][[:space:]]'; then return 0; fi
        sleep 1
    done
    echo 'The previous instance is still stopping' >&2
    return 1
}
rollback() {
    trap - EXIT
    if [ -x "$service" ]; then "$service" stop || true; fi
    wait_stopped || return 1
    if [ -n "$previous" ] && [ -f "$base/previous-service" ]; then
        switch "$previous"
        cp "$base/previous-service" "$service"
        "$service" start
        echo "Restored $previous" >&2
    fi
}
trap rollback EXIT
wait_stopped
if [ -f "$base/state/server.env" ]; then
    # A consistent copy contains the database, attachments, index and access files.
    mkdir -p "$base/backups"
    archive="$base/backups/$release.tar.gz"
    set -- state agent
    if [ -d "$base/editor" ]; then set -- "$@" editor; fi
    tar -C "$base" -czf "$archive.partial" "$@"
    tar -tzf "$archive.partial" >/dev/null
    mv "$archive.partial" "$archive"
fi
if [ ! -e "$base/state/server.env" ] || [ ! -e "$base/state/editor.env" ]; then
    mkdir -p "$base/state" "$base/agent"
    chown 61044:61044 "$base/state"
    chown 61045:61045 "$base/agent"
    DATA_DIR="$base/state" ZAMYSEL_MODE=demo run scripts/nano-demo.ts
fi
if [ ! -e "$base/agent/account.json" ]; then
    cp "$base/state/account.json" "$base/agent/account.json"
    chown 61045:61045 "$base/agent/account.json"
fi
if [ ! -e "$base/editor/worker.env" ]; then
    mkdir -p "$base/editor"
    cp "$base/state/editor.env" "$base/editor/worker.env"
    chown 61046:61046 "$base/editor" "$base/editor/worker.env"
fi
switch "$base/releases/$release"
cp tools/nano/zamysel-workspace "$service"
chmod 755 "$service"
started=$(date +%s)
"$service" start
for i in $(seq 1 90); do
    if status=$(curl -fs --max-time 4 http://127.0.0.1:18320/ready); then
        echo "$status"
        echo "$status" | grep -q '"search":"hybrid"' || { echo 'E5 search unavailable' >&2; exit 1; }
        run tools/nano/check-services.mjs "$base/state" "$started"
        "$service" enable
        trap - EXIT
        echo "$release"
        exit 0
    fi
    sleep 1
done
exit 1
