#!/usr/bin/env bash
# The browser and the server must see the same origin. Bind only loopback.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
host=${NANO_SSH_HOST:-nano}
dir=.local/nano-workspace
if [[ $host != nano ]]; then
  dir="$dir/$(printf '%s' "$host" | shasum -a 256 | cut -c1-10)"
fi
mkdir -p "$dir"
socket="$PWD/$dir/ssh.sock"
if [[ ${1:-} == --close ]]; then
  ssh -S "$socket" -O exit "$host"
  exit
fi
if ! ssh -S "$socket" -O check "$host" >/dev/null 2>&1; then
  ssh -o BatchMode=yes -o ConnectTimeout=10 -o ExitOnForwardFailure=yes \
      -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -fNM -S "$socket" \
      -L 127.0.0.1:18320:127.0.0.1:18320 "$host"
fi
curl -fsS --max-time 10 http://127.0.0.1:18320/ready
printf '\n'
if [[ ${1:-} == --check ]]; then exit; fi
if [[ ${1:-} == --owner ]]; then
  ssh -S "$socket" "$host" 'cat /opt/zamysel/workspace/state/owner.json' >"$dir/owner.tmp"
  mv -f "$dir/owner.tmp" "$dir/owner.json"
  printf 'Учётная запись владельца сохранена в %s/owner.json\n' "$PWD/$dir"
  open 'http://127.0.0.1:18320/?login=1'
else
  ssh -S "$socket" "$host" 'cat /opt/zamysel/workspace/state/link' >"$dir/link"
  # Read the capability only locally. No credential on the command line.
  osascript - "$PWD/$dir/link" <<'APPLESCRIPT'
on run argv
    set chatURL to read (POSIX file (item 1 of argv)) as «class utf8»
    if chatURL starts with "http://127.0.0.1:18320/infobot.html#" then open location chatURL
end run
APPLESCRIPT
fi
