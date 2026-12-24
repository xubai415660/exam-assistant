#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v python3 >/dev/null 2>&1; then
  printf '%s\n' '请先安装 Python 3.9 或更新版本。'
  exit 1
fi

# 二维码依赖装到项目的虚拟环境，已有依赖可在断网时继续使用。
if ! python3 -c 'import qrcode' >/dev/null 2>&1; then
  if [ -x .venv/bin/python ] || python3 -m venv .venv; then
    if .venv/bin/python -c 'import qrcode' >/dev/null 2>&1 ||
       .venv/bin/python -m pip install --disable-pip-version-check -r requirements.txt; then
      exec .venv/bin/python ./phone_receiver.py
    fi
  fi
  printf '%s\n' '二维码依赖暂时不可用，可以复制终端打印的配对信息。'
fi

exec python3 ./phone_receiver.py
