#!/bin/bash
cd "$(dirname "$0")" || exit 1
exec ./tools/nano/connect.sh --owner
