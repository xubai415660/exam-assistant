#!/usr/bin/env python3
"""Chrome / Edge Native Messaging 宿主：供浏览器扩展按需自动启动与关闭 Mac 原生防录屏窗。"""
from http.client import HTTPException
import json
import os
from pathlib import Path
import platform
import struct
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener

BASE_DIR = Path(__file__).resolve().parent
BUILD_DIR = BASE_DIR / ".build"
SRC_PATH = BASE_DIR / "mac_receiver.swift"


def _resolve_port():
    raw = os.environ.get("MAC_RECEIVER_PORT", "").strip()
    if raw:
        try:
            parsed = int(raw)
            if 1024 <= parsed <= 65535:
                return parsed
        except ValueError:
            pass
    return 18766


PORT = _resolve_port()
BASE_URL = f"http://127.0.0.1:{PORT}"
LOCAL_OPENER = build_opener(ProxyHandler({}))


def read_message():
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0 or msg_len > 1024 * 1024:
        return None
    payload = sys.stdin.buffer.read(msg_len)
    if len(payload) < msg_len:
        return None
    return json.loads(payload.decode("utf-8"))


def write_message(obj):
    encoded = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def http_json(method, path, body=None, timeout=0.6):
    data = None
    headers = {"Host": f"127.0.0.1:{PORT}"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = Request(f"{BASE_URL}{path}", data=data, headers=headers, method=method)
    try:
        with LOCAL_OPENER.open(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, (json.loads(raw) if raw else {})
    except (URLError, HTTPException, OSError, ValueError):
        return 0, None


def get_health():
    status, data = http_json("GET", "/health", timeout=0.5)
    if status == 200 and isinstance(data, dict) and data.get("ok") is True:
        return data
    return None


def ensure_binary():
    arch = platform.machine() or "arm64"
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    bin_path = BUILD_DIR / f"mac-receiver-{arch}"
    if bin_path.is_file() and os.access(bin_path, os.X_OK):
        if not SRC_PATH.is_file() or bin_path.stat().st_mtime >= SRC_PATH.stat().st_mtime:
            return bin_path, None

    if not SRC_PATH.is_file():
        return None, f"未找到源码文件：{SRC_PATH}"

    tmp_bin = BUILD_DIR / f"mac-receiver-{arch}.tmp.{os.getpid()}"
    try:
        proc = subprocess.run(
            ["swiftc", "-O", "-framework", "AppKit", "-framework", "Foundation", str(SRC_PATH), "-o", str(tmp_bin)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=60,
        )
    except FileNotFoundError:
        return None, "未检测到 swiftc，请先运行 xcode-select --install。"
    except subprocess.TimeoutExpired:
        tmp_bin.unlink(missing_ok=True)
        return None, "编译 Mac 原生窗超时。"

    if proc.returncode != 0:
        tmp_bin.unlink(missing_ok=True)
        msg = (proc.stdout or "").strip().splitlines()[-1:] or ["编译失败"]
        return None, f"编译 Mac 原生窗失败：{msg[0]}"

    tmp_bin.replace(bin_path)
    return bin_path, None


def handle_start():
    existing = get_health()
    if existing:
        http_json("POST", "/window", {"visible": True}, timeout=0.6)
        return {"ok": True, "alreadyRunning": True, "health": get_health() or existing}

    bin_path, err = ensure_binary()
    if err or not bin_path:
        return {"ok": False, "error": err or "未能准备原生窗程序"}

    log_path = BUILD_DIR / "mac-receiver.log"
    try:
        with open(log_path, "ab") as log_file:
            # 必须关闭继承的文件描述符并新建会话，避免子进程持有 stdout 管道阻塞 Native Messaging 返回。
            subprocess.Popen(
                [str(bin_path)],
                cwd=str(BASE_DIR),
                stdin=subprocess.DEVNULL,
                stdout=log_file,
                stderr=subprocess.STDOUT,
                close_fds=True,
                start_new_session=True,
            )
    except OSError as exc:
        return {"ok": False, "error": f"启动 Mac 原生窗失败：{exc}"}

    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        health = get_health()
        if health:
            return {"ok": True, "started": True, "health": health}
        time.sleep(0.1)

    return {"ok": False, "error": f"Mac 原生窗进程已拉起但 {PORT} 端口未就绪，请查看 .build/mac-receiver.log"}


def handle_stop():
    if not get_health():
        return {"ok": True, "alreadyStopped": True}
    http_json("POST", "/quit", {}, timeout=0.8)
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        if not get_health():
            return {"ok": True, "stopped": True}
        time.sleep(0.08)
    return {"ok": False, "error": "Mac 原生窗未能及时退出"}


def main():
    msg = read_message()
    if not isinstance(msg, dict):
        return 0
    action = str(msg.get("action") or "start").strip().lower()
    if action == "start":
        write_message(handle_start())
    elif action == "stop":
        write_message(handle_stop())
    elif action == "status":
        health = get_health()
        write_message({"ok": True, "running": health is not None, "health": health})
    else:
        write_message({"ok": False, "error": f"不支持的操作：{action}"})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
