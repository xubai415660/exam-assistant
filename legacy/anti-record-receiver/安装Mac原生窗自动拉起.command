#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin${PATH:+:$PATH}"

if [ "$(uname -s)" != "Darwin" ]; then
  printf '%s\n' '该脚本仅适用于 macOS。'
  exit 1
fi

chmod +x ./mac_native_host.sh ./mac_native_host.py ./启动Mac原生窗.command

# 预编译原生窗二进制，避免首次在扩展弹窗内打开开关时等待编译
ARCH="$(uname -m)"
BUILD_DIR=".build"
BIN_PATH="${BUILD_DIR}/mac-receiver-${ARCH}"
mkdir -p "$BUILD_DIR"
if [ ! -x "$BIN_PATH" ] || [ ./mac_receiver.swift -nt "$BIN_PATH" ]; then
  if ! command -v swiftc >/dev/null 2>&1; then
    printf '%s\n' '未检测到 swiftc，请先在终端运行 xcode-select --install 后重试。'
    exit 1
  fi
  printf '%s\n' '正在预编译 Mac 原生防录屏窗…'
  TMP_BIN="${BIN_PATH}.tmp.$$"
  if ! swiftc -O -framework AppKit -framework Foundation ./mac_receiver.swift -o "$TMP_BIN"; then
    rm -f "$TMP_BIN"
    printf '%s\n' '编译失败，请确认已完整安装 Xcode Command Line Tools。'
    exit 1
  fi
  mv -f "$TMP_BIN" "$BIN_PATH"
fi

# 安装运行时副本到非 TCC 受限目录（避免项目放在桌面/下载/文稿目录时被 macOS 拦截 Operation not permitted）
INSTALL_DIR="${HOME}/Library/Application Support/ExamAssistantMacWindow"
mkdir -p "${INSTALL_DIR}/.build"
cp -f ./mac_native_host.sh "${INSTALL_DIR}/mac_native_host.sh"
cp -f ./mac_native_host.py "${INSTALL_DIR}/mac_native_host.py"
cp -f ./mac_receiver.swift "${INSTALL_DIR}/mac_receiver.swift"
INSTALL_TMP_BIN="${INSTALL_DIR}/.build/mac-receiver-${ARCH}.tmp.$$"
cp -f "$BIN_PATH" "$INSTALL_TMP_BIN"
chmod +x "${INSTALL_DIR}/mac_native_host.sh" "${INSTALL_DIR}/mac_native_host.py" "$INSTALL_TMP_BIN"
# 确保复制后的二进制时间不早于源码，避免运行期重复编译
touch "$INSTALL_TMP_BIN"
mv -f "$INSTALL_TMP_BIN" "${INSTALL_DIR}/.build/mac-receiver-${ARCH}"

python3 - "$@" <<'PY'
import hashlib
import json
from pathlib import Path
import re
import sys

host_name = "com.examassistant.macwindow"
receiver_dir = Path.cwd().resolve()
ext_dir = (receiver_dir.parent / "chrome-extension").resolve()
home = Path.home()
host_path = (home / "Library/Application Support/ExamAssistantMacWindow/mac_native_host.sh").resolve()

ext_id_re = re.compile(r"^[a-p]{32}$")

def unpacked_extension_id(folder: Path) -> str:
    digest = hashlib.sha256(str(folder).encode("utf-8")).digest()[:16]
    chars = []
    for b in digest:
        chars.append(chr(ord("a") + (b >> 4)))
        chars.append(chr(ord("a") + (b & 0x0F)))
    return "".join(chars)

browsers = [
    ("Google Chrome", home / "Library/Application Support/Google/Chrome"),
    ("Google Chrome Beta", home / "Library/Application Support/Google/Chrome Beta"),
    ("Microsoft Edge", home / "Library/Application Support/Microsoft Edge"),
    ("Brave", home / "Library/Application Support/BraveSoftware/Brave-Browser"),
    ("Vivaldi", home / "Library/Application Support/Vivaldi"),
    ("Chromium", home / "Library/Application Support/Chromium"),
]

ext_ids = set()
if ext_dir.is_dir():
    ext_ids.add(unpacked_extension_id(ext_dir))

# 自动扫描本机已安装的 Chromium 浏览器配置中加载的「考题多模态助手」扩展 ID
for _, base in browsers:
    if not base.exists():
        continue
    for pref_name in ("Secure Preferences", "Preferences"):
        for pref in base.glob(f"*/{pref_name}"):
            try:
                data = json.loads(pref.read_text(encoding="utf-8", errors="ignore"))
            except Exception:
                continue
            settings = (data.get("extensions") or {}).get("settings") or {}
            for eid, info in settings.items():
                if not isinstance(info, dict) or not ext_id_re.match(eid):
                    continue
                path_str = str(info.get("path") or "")
                name = str((info.get("manifest") or {}).get("name") or "")
                if "exam-assistant" in path_str or "考题多模态助手" in name or "知微" in name or "Lucid" in name:
                    ext_ids.add(eid)

# 支持通过命令行参数追加额外扩展 ID（例如解压到其他目录时）
for arg in sys.argv[1:]:
    cand = arg.strip().lower()
    if ext_id_re.match(cand):
        ext_ids.add(cand)

if not ext_ids:
    print("未检测到可用的扩展 ID，请传入扩展 ID 后重试（可在 chrome://extensions 页面查看）。", file=sys.stderr)
    raise SystemExit(1)

manifest = {
    "name": host_name,
    "description": "考题多模态助手 Mac 原生防录屏窗自动启停宿主",
    "path": str(host_path),
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{eid}/" for eid in sorted(ext_ids)],
}

written = []
for bname, base in browsers:
    if not base.exists():
        continue
    hosts_dir = base / "NativeMessagingHosts"
    hosts_dir.mkdir(parents=True, exist_ok=True)
    target = hosts_dir / f"{host_name}.json"
    target.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    written.append((bname, target))

if not written:
    print("未检测到受支持的 Chromium 浏览器配置目录（Chrome / Edge / Brave / Vivaldi / Chromium）。请先安装并打开一次浏览器后重试。", file=sys.stderr)
    raise SystemExit(1)

print("已完成 Mac 原生窗自动拉起注册（Native Messaging）：")
print(f"  宿主运行时: {host_path}")
print(f"  授权扩展 ID: {', '.join(sorted(ext_ids))}")
for bname, target in written:
    print(f"  已写入 {bname}: {target}")
print("\n请回到浏览器扩展管理页点击一次「重新加载」，之后打开「Mac 原生窗」开关即会自动启动，关闭开关自动退出。")
PY
