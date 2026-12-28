#!/usr/bin/env bash
# Deploy only the explicitly selected sources. Never transfer local project data.
set -euo pipefail
cd "$(dirname "$0")/../.."
host=${1:-${NANO_SSH_HOST:-nano}}
base=/opt/zamysel/workspace
release=$(date -u +%Y%m%dT%H%M%SZ)-$(git rev-parse --short HEAD)
deps=deps-$(shasum -a 256 package-lock.json | cut -c1-16)
remote() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "$@"; }
pack() { COPYFILE_DISABLE=1 tar --format ustar -czf - "$@"; }
remote "test -x /opt/deepseek-harness/alpine/usr/bin/node && test -f /etc/rc.common && mkdir -p '$base/releases'"
if ! remote "test -f '$base/$deps/ready'"; then
    staging=$(mktemp -d)
    trap 'rm -rf "$staging"' EXIT
    cp package.json package-lock.json "$staging/"
    (
        cd "$staging"
        npm ci --omit=dev --ignore-scripts --os=linux --libc=musl --cpu=arm64 --no-audit --no-fund >&2
        test -f node_modules/@img/sharp-libvips-linuxmusl-arm64/package.json
        pack --exclude='node_modules/onnxruntime*' --exclude='node_modules/@huggingface' node_modules
    ) | remote "mkdir -p '$base/$deps' && cd '$base/$deps' && tar --no-same-owner -xzf - && touch ready"
fi
pack package.json src public migrations scripts/{nano-demo.ts,worker.ts,worker-model.ts} tools/nano/{agent.mjs,rag.mjs,check-services.mjs,install.sh,zamysel-workspace} |
    remote "mkdir '$base/releases/$release' && cd '$base/releases/$release' && tar --no-same-owner -xzf -"
remote "cd '$base/releases/$release' && sh tools/nano/install.sh '$release' '$deps'"
