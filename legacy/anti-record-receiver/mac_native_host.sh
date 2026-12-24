#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin${PATH:+:$PATH}"
exec python3 ./mac_native_host.py
