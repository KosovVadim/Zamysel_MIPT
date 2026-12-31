#!/bin/zsh
cd "${0:A:h}" || exit 1
if curl -fsS --max-time 8 http://127.0.0.1:4140/runs >/dev/null; then
  open http://127.0.0.1:4140
  exit
fi
node tools/nano/server.mjs &
server=$!
trap 'kill "$server" 2>/dev/null' EXIT
for i in {1..20}; do
  if curl -fs --max-time 5 http://127.0.0.1:4140/runs >/dev/null; then
    open http://127.0.0.1:4140
    wait "$server"
    exit
  fi
  kill -0 "$server" || exit 1
  sleep 1
done
echo 'Проверьте доступ к Railway и SSH nano.'
exit 1
