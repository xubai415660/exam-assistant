#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin${PATH:+:$PATH}"

if [ "$(uname -s)" != "Darwin" ]; then
  printf '%s\n' '该脚本仅适用于 macOS。'
  exit 1
fi

if ! command -v swiftc >/dev/null 2>&1; then
  printf '%s\n' '未检测到 Swift 编译器，请先在终端运行以下命令安装命令行工具后重试：'
  printf '%s\n' '  xcode-select --install'
  exit 1
fi

ARCH="$(uname -m)"
BUILD_DIR=".build"
BIN_PATH="${BUILD_DIR}/mac-receiver-${ARCH}"
SRC_PATH="./mac_receiver.swift"

mkdir -p "$BUILD_DIR"

if [ ! -x "$BIN_PATH" ] || [ "$SRC_PATH" -nt "$BIN_PATH" ]; then
  printf '%s\n' '首次启动或源码已更新，正在编译 Mac 原生防录屏窗…'
  TMP_BIN="${BIN_PATH}.tmp.$$"
  if ! swiftc -O -framework AppKit -framework Foundation "$SRC_PATH" -o "$TMP_BIN"; then
    rm -f "$TMP_BIN"
    printf '%s\n' '编译失败，请确认已完整安装 Xcode Command Line Tools。'
    exit 1
  fi
  mv -f "$TMP_BIN" "$BIN_PATH"
fi

exec "$BIN_PATH"
