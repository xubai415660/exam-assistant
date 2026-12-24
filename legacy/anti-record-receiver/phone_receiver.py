#!/usr/bin/env python3
"""接收本机扩展推送，向已配对的手机与桌面浏览器提供局域网与公网访问。"""
import base64
from collections import OrderedDict, deque
from datetime import datetime
import errno
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address, IPv4Network, ip_address
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlencode, urlsplit

from mi_push import MiPush

RECEIVER_VERSION = "2.5"
PORT = 18765
MAX_BODY_BYTES = 1024 * 1024
ANSWERS_LIMIT = 200
STREAM_HEARTBEAT_SECONDS = 12
TUNNEL_READY_NOTICE_SECONDS = 20
VALID_DISPLAY_CHANNELS = ("badge", "page", "bookmark")
VALID_TUNNEL_PROTOCOLS = ("auto", "http2", "quic")
CLIENT_DISCONNECT_ERRORS = (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)
CLIENT_DISCONNECT_ERRNOS = frozenset(
    code
    for name in (
        "EPIPE", "ECONNRESET", "ECONNABORTED", "ESHUTDOWN", "ENOTCONN",
        "WSAECONNRESET", "WSAECONNABORTED", "WSAESHUTDOWN", "WSAENOTCONN",
    )
    if (code := getattr(errno, name, None)) is not None
)
TUNNEL_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com\b", re.I)
TUNNEL_CONNECTED = re.compile(r"Registered tunnel connection|Connection registered", re.I)
TUNNEL_REGISTERED_PROTOCOL = re.compile(r"\bprotocol=(quic|http2)\b", re.I)
TUNNEL_INITIAL_PROTOCOL = re.compile(r"\bInitial protocol\s+(quic|http2)\b", re.I)
TUNNEL_FALLBACK = re.compile(r"Switching to fallback protocol\s+(quic|http2)\b", re.I)
TUNNEL_RETRYING = re.compile(r"\bRetrying connection\b|\bretrying in\b", re.I)
TUNNEL_FAILED = re.compile(
    r"failed to dial|TLS handshake with edge error|unable to establish connection|"
    r"failed to create new quic connection|serve tunnel error|"
    r"quick tunnel provisioning failed|failed to request quick tunnel|"
    r"no such host|context deadline exceeded|i/o timeout|connection refused|"
    r"connection reset|proxyconnect|x509:|status 429|too many requests|flag provided but not defined",
    re.I,
)
TUNNEL_LOG_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2}T\S+\s+(DBG|INF|WRN|ERR|FTL)\s+")
TUNNEL_TIMESTAMP_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2}T\S+\s+")
TUNNEL_BANNER_LINE = re.compile(r"^[+|=\-\s]+$")
ANSI_ESCAPE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
VIRTUAL_NIC = re.compile(r"^(lo|utun|tun|tap|vmnet|vboxnet|virbr|bridge|docker|awdl|llw|gif|stf|ipsec|zt|anpi)")
WIN_VIRTUAL_ADAPTER = re.compile(
    r"(vethernet|wsl|vmware|virtualbox|hyper-v|clash|mihomo|meta|wintun|wireguard|tailscale|zerotier|tap-|tun|loopback|bluetooth|teredo|isatap|vpn)",
    re.I,
)
ALLOWED_EXTENSION_ORIGIN = re.compile(
    r"^(?:chrome-extension://[a-p]{32}|extension://[a-p]{32}|moz-extension://[0-9a-f-]{36}|safari-web-extension://[0-9a-f-]{36})$",
    re.I,
)
VIRTUAL_NETWORKS = tuple(map(IPv4Network, ("198.18.0.0/15", "100.64.0.0/10")))
PROXY_HEADERS = ("Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "CF-Connecting-IP", "CF-Ray")
APP_DIR = Path(__file__).resolve().parents[1] / "mobile-app" / "dist"
APP_ASSETS = {
    "/app.js": "application/javascript; charset=utf-8",
    "/app.css": "text/css; charset=utf-8",
    "/app.webmanifest": "application/manifest+json; charset=utf-8",
    "/sw.js": "application/javascript; charset=utf-8",
    "/icon-192.png": "image/png",
    "/icon-512.png": "image/png",
}


class ReceiverState:
    """统一分配 seq，保留最近答案、历史记录与扩展同步状态供流式和轮询客户端读取。"""

    def __init__(self):
        self.instance_id = secrets.token_hex(12)
        self.changed = threading.Condition()
        self.request_id = ""
        self.request_started_at = 0
        self.terminal_requests = OrderedDict()
        self.latest = {
            "seq": 0, "status": "idle", "answer": "等待识题", "qtype": "已就绪",
            "reason": "", "question": "", "label": "", "model": "", "timestamp": 0, "time": "",
        }
        self.history = deque(maxlen=ANSWERS_LIMIT)
        self.updates = deque(maxlen=ANSWERS_LIMIT)
        self.meta_seq = 0
        self.extension_status = {
            "autoRecognizeEnabled": None,
            "displayMode": "",
            "displayChannels": [],
            "pushToPhone": True,
            "browser": "",
            "version": "",
            "updatedAt": 0,
        }

    def _apply_extension_status_unlocked(self, raw):
        if not isinstance(raw, dict):
            return False
        updated = dict(self.extension_status)
        if "autoRecognizeEnabled" in raw and (isinstance(raw["autoRecognizeEnabled"], bool) or raw["autoRecognizeEnabled"] is None):
            updated["autoRecognizeEnabled"] = raw["autoRecognizeEnabled"]
        if isinstance(raw.get("displayMode"), str) and raw["displayMode"] in ("answer_only", "qa", ""):
            updated["displayMode"] = raw["displayMode"]
        if isinstance(raw.get("displayChannels"), list):
            updated["displayChannels"] = [
                ch for ch in raw["displayChannels"]
                if isinstance(ch, str) and ch in VALID_DISPLAY_CHANNELS
            ]
        if isinstance(raw.get("pushToPhone"), bool):
            updated["pushToPhone"] = raw["pushToPhone"]
        if isinstance(raw.get("browser"), str):
            updated["browser"] = raw["browser"].strip()[:40]
        if isinstance(raw.get("version"), str):
            updated["version"] = raw["version"].strip()[:24]
        ts = raw.get("updatedAt")
        updated["updatedAt"] = ts if type(ts) is int and ts > 0 else int(time.time() * 1000)
        self.extension_status = updated
        self.meta_seq += 1
        return True

    def update_extension_status(self, payload):
        """接收本机扩展同步的只读状态（如自动识别总开关、显示通道）。"""
        with self.changed:
            changed = self._apply_extension_status_unlocked(payload)
            if changed:
                self.changed.notify_all()
            return self.meta_seq, dict(self.extension_status)

    def meta_snapshot(self, notifications_configured=False, lan_url="", public_url=""):
        with self.changed:
            return {
                "metaSeq": self.meta_seq,
                "version": RECEIVER_VERSION,
                "notificationsConfigured": bool(notifications_configured),
                "hasLanUrl": bool(lan_url),
                "hasPublicUrl": bool(public_url),
                "extension": dict(self.extension_status),
            }

    def publish(self, payload):
        """接收扩展的一次状态更新，完成的识题结果进入当前会话历史。"""
        now = datetime.now()
        timestamp = payload.get("timestamp")
        if type(timestamp) is not int or timestamp <= 0:
            timestamp = int(now.timestamp() * 1000)
        fields = ("answer", "qtype", "reason", "question", "label", "model")
        entry = {field: str(payload.get(field) or "") for field in fields}
        entry.update(status=payload.get("status", "done"), timestamp=timestamp, time=now.strftime("%H:%M:%S"))
        request_id = payload.get("requestId")
        if not isinstance(request_id, str) or len(request_id) > 128:
            request_id = ""
        started_at = payload.get("startedAt")
        if type(started_at) is not int or not 0 < started_at <= int(now.timestamp() * 1000) + 60_000:
            started_at = 0
        with self.changed:
            meta_updated = self._apply_extension_status_unlocked(payload.get("extensionStatus"))
            status = entry["status"]
            if request_id and request_id in self.terminal_requests:
                if meta_updated:
                    self.changed.notify_all()
                return self.latest["seq"], False
            # 完成请求可以先于加载到达。同一请求的终态或取消到达后，丢弃迟到的状态。
            if status == "idle":
                if request_id and started_at:
                    self._finish_request(request_id)
                if not request_id or request_id != self.request_id or self.latest["status"] != "loading":
                    if meta_updated:
                        self.changed.notify_all()
                    return self.latest["seq"], False
                self.request_id = ""
                entry.update(answer="等待识题", qtype="已就绪")
            elif status == "ping":
                # 连通性检查只确认服务在线，显式测试仍可显示示例结果。
                if payload.get("testNotification") is not True or self.latest["status"] == "loading":
                    if meta_updated:
                        self.changed.notify_all()
                    return self.latest["seq"], False
            elif request_id and started_at:
                if started_at < self.request_started_at:
                    if meta_updated:
                        self.changed.notify_all()
                    return self.latest["seq"], False
                self.request_id = request_id
                self.request_started_at = started_at
            elif status == "loading" or not request_id or not self.request_id or self.latest["status"] != "loading":
                self.request_id = request_id
            elif status in ("done", "error") and request_id != self.request_id:
                if meta_updated:
                    self.changed.notify_all()
                return self.latest["seq"], False
            entry["seq"] = self.latest["seq"] + 1
            self.latest = entry
            self.updates.append(entry)
            if request_id and status in ("done", "error"):
                self._finish_request(request_id)
                if self.request_id == request_id:
                    self.request_id = ""
            accepted_answer = status == "done" and entry["answer"] not in ("", "OK", "···")
            if accepted_answer:
                self.history.appendleft(entry)
            self.changed.notify_all()
            return entry["seq"], accepted_answer

    def _finish_request(self, request_id):
        self.terminal_requests[request_id] = None
        if len(self.terminal_requests) > ANSWERS_LIMIT * 2:
            self.terminal_requests.popitem(last=False)

    def clear_history(self):
        """清空当前会话历史并通知流式/长轮询客户端同步清空。"""
        with self.changed:
            cleared = len(self.history)
            self.history.clear()
            self.request_id = ""
            now = datetime.now()
            entry = {
                "seq": self.latest["seq"] + 1,
                "status": "idle",
                "answer": "等待识题",
                "qtype": "已就绪",
                "reason": "",
                "question": "",
                "label": "",
                "model": "",
                "timestamp": int(now.timestamp() * 1000),
                "time": now.strftime("%H:%M:%S"),
                "clearHistory": True,
            }
            self.latest = entry
            self.updates.clear()
            self.updates.append(entry)
            self.changed.notify_all()
            return entry["seq"], cleared

    def snapshot(self, since=None, wait=0):
        """带有效游标的长轮询等到变更或超时，普通读取返回完整快照（兼容既有 Android 1.3 APK）。"""
        with self.changed:
            if since is not None and self.latest["seq"] == since:
                if wait:
                    self.changed.wait_for(lambda: self.latest["seq"] != since, timeout=wait)
                if self.latest["seq"] == since and wait:
                    return None

            result = {"receiverId": self.instance_id, "latest": self.latest, "history": list(self.history)}
            if since is not None and since < self.latest["seq"]:
                result["updates"] = [entry for entry in self.updates if entry["seq"] > since]
            return result

    def wait_for_updates(self, since):
        """串行推送同一轮内的多个状态，避免快速完成时跳过 loading。"""
        with self.changed:
            self.changed.wait_for(lambda: self.latest["seq"] > since, timeout=STREAM_HEARTBEAT_SECONDS)
            return [entry for entry in self.updates if entry["seq"] > since]

    def wait_for_stream_events(self, since_seq, since_meta_seq):
        """等待新识题状态或扩展元信息变更。"""
        with self.changed:
            self.changed.wait_for(
                lambda: self.latest["seq"] > since_seq or self.meta_seq > since_meta_seq,
                timeout=STREAM_HEARTBEAT_SECONDS,
            )
            updates = [entry for entry in self.updates if entry["seq"] > since_seq]
            meta_changed = self.meta_seq > since_meta_seq
            return updates, meta_changed, self.meta_seq


class ReceiverServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, token, notifications=None):
        super().__init__(addr, ReceiverHandler)
        self.state = ReceiverState()
        self.notifications = notifications
        self.token = token.encode("utf-8")
        self.lan_url = ""
        self.public_url = ""
        self.auth_lock = threading.Lock()
        self.failed_attempts = OrderedDict()

    def accepts_token(self, client, token):
        """限制同一来源短时间内的错误口令尝试。"""
        now = time.monotonic()
        with self.auth_lock:
            deadline, count = self.failed_attempts.get(client, (0, 0))
            if now >= deadline:
                deadline, count = now + 60, 0
            if count >= 20:
                return False
            if secrets.compare_digest(token.encode("utf-8"), self.token):
                self.failed_attempts.pop(client, None)
                return True
            self.failed_attempts[client] = (deadline, count + 1)
            self.failed_attempts.move_to_end(client)
            if len(self.failed_attempts) > 1024:
                self.failed_attempts.popitem(last=False)
            return False


MOBILE_HTML = r"""<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark" data-scale="standard">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="exam-assistant-receiver" content="1" />
  <link rel="icon" href="data:," />
  <title>考题实时接收</title>
  <style>
    :root {
      color-scheme: dark;
      --bg-canvas: #111318;
      --bg-surface: #171a21;
      --bg-elevated: #1f242e;
      --bg-input: #13161d;
      --border-subtle: #262b36;
      --border-strong: #373f50;
      --text-primary: #f1f5f9;
      --text-secondary: #a8b3c4;
      --text-muted: #8894a8;
      --switch-track-off: #2b313e;
      --switch-knob-off: #cbd5e1;
      --accent: #4f6ef7;
      --accent-hover: #3f5ee8;
      --accent-soft: rgba(79, 110, 247, 0.14);
      --accent-text: #c7d2fe;
      --success: #22c55e;
      --success-text: #4ade80;
      --success-soft: rgba(34, 197, 94, 0.12);
      --warning: #f59e0b;
      --warning-text: #fbbf24;
      --warning-soft: rgba(245, 158, 11, 0.12);
      --danger: #ef4444;
      --danger-text: #f87171;
      --danger-soft: rgba(239, 68, 68, 0.12);
      --ans-single: 42px;
      --ans-multi: 24px;
    }

    html[data-theme="light"] {
      color-scheme: light;
      --bg-canvas: #f5f6f8;
      --bg-surface: #ffffff;
      --bg-elevated: #eef1f5;
      --bg-input: #f8fafc;
      --border-subtle: #e2e8f0;
      --border-strong: #cbd5e1;
      --text-primary: #0f172a;
      --text-secondary: #475569;
      --text-muted: #64748b;
      --switch-track-off: #cbd5e1;
      --switch-knob-off: #ffffff;
      --accent: #3b5bdb;
      --accent-hover: #2f4cc4;
      --accent-soft: rgba(59, 91, 219, 0.1);
      --accent-text: #2f4cc4;
      --success: #16a34a;
      --success-text: #15803d;
      --success-soft: rgba(22, 163, 74, 0.1);
      --warning: #d97706;
      --warning-text: #b45309;
      --warning-soft: rgba(217, 119, 6, 0.1);
      --danger: #dc2626;
      --danger-text: #b91c1c;
      --danger-soft: rgba(220, 38, 38, 0.1);
    }

    @media (prefers-color-scheme: light) {
      html[data-theme="auto"] {
        color-scheme: light;
        --bg-canvas: #f5f6f8;
        --bg-surface: #ffffff;
        --bg-elevated: #eef1f5;
        --bg-input: #f8fafc;
        --border-subtle: #e2e8f0;
        --border-strong: #cbd5e1;
        --text-primary: #0f172a;
        --text-secondary: #475569;
        --text-muted: #64748b;
        --switch-track-off: #cbd5e1;
        --switch-knob-off: #ffffff;
        --accent: #3b5bdb;
        --accent-hover: #2f4cc4;
        --accent-soft: rgba(59, 91, 219, 0.1);
        --accent-text: #2f4cc4;
        --success: #16a34a;
        --success-text: #15803d;
        --success-soft: rgba(22, 163, 74, 0.1);
        --warning: #d97706;
        --warning-text: #b45309;
        --warning-soft: rgba(217, 119, 6, 0.1);
        --danger: #dc2626;
        --danger-text: #b91c1c;
        --danger-soft: rgba(220, 38, 38, 0.1);
      }
    }

    html[data-scale="large"] { --ans-single: 50px; --ans-multi: 28px; }
    html[data-scale="xlarge"] { --ans-single: 60px; --ans-multi: 32px; }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    [hidden] { display: none !important; }

    body {
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", "Microsoft YaHei", "Noto Sans SC", sans-serif;
      font-size: 14px;
      line-height: 1.5;
      font-variant-numeric: tabular-nums;
      min-height: 100vh;
      -webkit-font-smoothing: antialiased;
    }

    .ico {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
    }

    /* 顶部栏 */
    .app-header {
      position: sticky;
      top: 0;
      z-index: 20;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
    }
    .header-inner {
      max-width: 1080px;
      margin: 0 auto;
      padding: 11px 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .brand-title {
      font-size: 15px;
      font-weight: 650;
      letter-spacing: -0.01em;
      white-space: nowrap;
    }
    .brand-ver {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-muted);
      background: var(--bg-elevated);
      border: 1px solid var(--border-subtle);
      padding: 1px 7px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .header-status {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-canvas);
      font-size: 12px;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .status-pill.is-on {
      border-color: rgba(34, 197, 94, 0.35);
      background: var(--success-soft);
      color: var(--success-text);
    }
    .status-pill.is-err {
      border-color: rgba(239, 68, 68, 0.35);
      background: var(--danger-soft);
      color: var(--danger-text);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--warning);
      flex-shrink: 0;
    }
    .dot.ok { background: var(--success); }
    .dot.err { background: var(--danger); }
    .dot.muted { background: var(--text-muted); }

    /* 主容器 */
    .workspace {
      max-width: 1080px;
      margin: 0 auto;
      padding: 16px 16px calc(76px + env(safe-area-inset-bottom));
    }

    .panel {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 10px;
      overflow: hidden;
    }

    /* 实时接收主区域 */
    .live-head {
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .live-meta-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .live-type {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .live-model {
      font-size: 11.5px;
      color: var(--text-muted);
      background: var(--bg-elevated);
      border: 1px solid var(--border-subtle);
      padding: 1px 7px;
      border-radius: 999px;
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .live-meta-right {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .live-time {
      font-size: 12px;
      color: var(--text-muted);
    }

    .live-body {
      padding: 22px 18px 20px;
    }
    .alert-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      margin-bottom: 14px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--bg-elevated);
      font-size: 12.5px;
      color: var(--text-secondary);
    }
    .alert-bar.err {
      border-color: rgba(239, 68, 68, 0.35);
      background: var(--danger-soft);
      color: var(--danger-text);
    }

    .answer-stage {
      min-height: 92px;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }
    .answer-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-muted);
      margin-bottom: 6px;
    }
    .answer-value {
      font-size: var(--ans-single);
      font-weight: 750;
      color: var(--success-text);
      letter-spacing: 0.03em;
      line-height: 1.25;
      word-break: break-word;
    }
    .answer-value.compact {
      font-size: var(--ans-multi);
      letter-spacing: 0.01em;
      line-height: 1.4;
    }
    .answer-value.idle {
      font-size: 24px;
      font-weight: 600;
      color: var(--text-muted);
      letter-spacing: 0;
    }
    .answer-value.loading {
      font-size: 24px;
      font-weight: 600;
      color: var(--accent-text);
      letter-spacing: 0;
    }
    .answer-value.error {
      font-size: 22px;
      font-weight: 650;
      color: var(--danger-text);
      letter-spacing: 0;
    }

    .peek-row {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border-subtle);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }

    .detail-block {
      margin-top: 14px;
      padding-top: 14px;
      border-top: 1px solid var(--border-subtle);
    }
    .detail-title {
      font-size: 12px;
      font-weight: 650;
      color: var(--text-muted);
      margin-bottom: 6px;
    }
    .detail-text {
      font-size: 14px;
      color: var(--text-primary);
      line-height: 1.65;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .detail-question {
      font-size: 13.5px;
      color: var(--text-secondary);
      line-height: 1.6;
      white-space: pre-wrap;
      word-break: break-word;
      padding: 12px;
      border-radius: 8px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-subtle);
    }

    /* 通用按钮与表单 */
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 6px 11px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: none;
    }
    .btn:hover:not(:disabled) { border-color: var(--text-muted); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary {
      border-color: var(--accent);
      background: var(--accent);
      color: #ffffff;
    }
    .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
    .btn-sm { padding: 4px 9px; font-size: 12px; }

    /* 右栏桌面页签切换 */
    .side-tabs {
      display: none;
      border-bottom: 1px solid var(--border-subtle);
      background: var(--bg-surface);
    }
    .side-tab {
      flex: 1;
      padding: 11px 12px;
      background: transparent;
      border: none;
      border-bottom: 2px solid transparent;
      color: var(--text-secondary);
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .side-tab.active {
      color: var(--text-primary);
      border-bottom-color: var(--accent);
    }

    /* 历史记录视图 */
    .section-head {
      padding: 13px 16px;
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .section-title {
      font-size: 14px;
      font-weight: 650;
    }
    .section-sub {
      font-size: 12px;
      color: var(--text-muted);
      margin-left: 6px;
      font-weight: 500;
    }
    .toolbar-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .search-wrap {
      padding: 10px 16px;
      border-bottom: 1px solid var(--border-subtle);
    }
    .search-input {
      width: 100%;
      padding: 8px 11px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-input);
      color: var(--text-primary);
      font: inherit;
      font-size: 13px;
      outline: none;
    }
    .search-input:focus { border-color: var(--accent); }

    .hist-list {
      max-height: 560px;
      overflow-y: auto;
    }
    .hist-empty {
      padding: 28px 16px;
      text-align: center;
      color: var(--text-muted);
      font-size: 13px;
    }
    .hist-item {
      border-bottom: 1px solid var(--border-subtle);
    }
    .hist-item:last-child { border-bottom: none; }
    .hist-item summary {
      padding: 11px 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      cursor: pointer;
      list-style: none;
    }
    .hist-item summary::-webkit-details-marker { display: none; }
    .hist-item summary:hover { background: var(--bg-elevated); }
    .hist-main {
      display: flex;
      align-items: baseline;
      gap: 10px;
      min-width: 0;
      flex: 1;
    }
    .hist-label {
      font-size: 12.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .hist-ans {
      font-size: 14px;
      font-weight: 700;
      color: var(--success-text);
      word-break: break-word;
    }
    .hist-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .hist-time {
      font-size: 11.5px;
      color: var(--text-muted);
    }
    .hist-detail {
      padding: 10px 16px 14px;
      background: var(--bg-canvas);
      border-top: 1px solid var(--border-subtle);
      font-size: 13px;
      color: var(--text-secondary);
      line-height: 1.6;
      white-space: pre-wrap;
      word-break: break-word;
    }

    /* 设置视图 */
    .settings-group {
      padding: 14px 16px;
      border-bottom: 1px solid var(--border-subtle);
    }
    .settings-group:last-child { border-bottom: none; }
    .group-title {
      font-size: 12px;
      font-weight: 650;
      color: var(--text-muted);
      margin-bottom: 12px;
    }
    .setting-item {
      margin-bottom: 14px;
    }
    .setting-item:last-child { margin-bottom: 0; }
    .setting-label {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
      font-size: 13px;
      font-weight: 500;
      color: var(--text-primary);
    }
    .setting-hint {
      font-size: 12px;
      color: var(--text-muted);
      margin-top: 5px;
      line-height: 1.45;
    }
    .seg {
      display: grid;
      gap: 6px;
    }
    .seg-2 { grid-template-columns: repeat(2, 1fr); }
    .seg-3 { grid-template-columns: repeat(3, 1fr); }
    .seg-btn {
      padding: 8px 6px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-canvas);
      color: var(--text-secondary);
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      text-align: center;
    }
    .seg-btn.active {
      border-color: var(--accent);
      background: var(--accent-soft);
      color: var(--accent-text);
    }

    /* 开关 */
    .switch-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      cursor: pointer;
    }
    .switch {
      position: relative;
      display: inline-flex;
      width: 40px;
      height: 22px;
      flex-shrink: 0;
    }
    .switch input {
      position: absolute;
      z-index: 2;
      opacity: 0;
      width: 100%;
      height: 100%;
      cursor: pointer;
    }
    .switch-track {
      width: 40px;
      height: 22px;
      border-radius: 999px;
      background: var(--switch-track-off);
      border: 1px solid var(--border-strong);
      position: relative;
      pointer-events: none;
    }
    .switch-track::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: var(--switch-knob-off);
      transition: transform 0.15s;
    }
    .switch input:checked + .switch-track {
      background: var(--success);
      border-color: var(--success);
    }
    .switch input:checked + .switch-track::after {
      transform: translateX(18px);
      background: #ffffff;
    }
    .switch input:disabled + .switch-track { opacity: 0.45; cursor: not-allowed; }

    /* 只读状态键值行 */
    .kv-list { display: flex; flex-direction: column; gap: 9px; }
    .kv-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      font-size: 13px;
    }
    .kv-key { color: var(--text-secondary); white-space: nowrap; flex-shrink: 0; }
    .kv-val {
      color: var(--text-primary);
      font-weight: 600;
      text-align: right;
      word-break: break-word;
    }
    .kv-val.ok { color: var(--success-text); }
    .kv-val.muted { color: var(--text-muted); font-weight: 500; }

    /* 移动端底部导航 */
    .bottom-nav {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 30;
      background: var(--bg-surface);
      border-top: 1px solid var(--border-subtle);
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      padding-bottom: env(safe-area-inset-bottom);
    }
    .nav-btn {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      min-height: 56px;
      padding: 6px 4px;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font: inherit;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .nav-btn.active { color: var(--accent-text); }

    /* 移动端按当前页签隔离列容器，避免空侧栏边框塌陷为多余横线；桌面端双栏常驻 */
    .view-section { display: none; }
    .view-section.mobile-active { display: block; }
    @media (max-width: 879px) {
      .workspace[data-mobile="live"] .side-column { display: none; }
      .workspace:not([data-mobile="live"]) .live-column { display: none; }
    }

    @media (min-width: 880px) {
      .workspace {
        padding: 20px 24px 36px;
        display: grid;
        grid-template-columns: minmax(0, 1.35fr) minmax(340px, 0.95fr);
        gap: 18px;
        align-items: start;
      }
      .bottom-nav { display: none; }
      .live-column {
        position: sticky;
        top: 68px;
      }
      .side-tabs { display: flex; }
      #viewLive { display: block; }
      #viewHistory { display: none; }
      #viewSettings { display: none; }
      .side-column[data-side="history"] #viewHistory { display: block; }
      .side-column[data-side="settings"] #viewSettings { display: block; }
      .side-column .panel { border-radius: 10px; }
      .side-column .view-section { border: none; border-radius: 0; }
      .answer-stage { min-height: 136px; }
    }

    @media (max-width: 520px) {
      .header-inner { padding: 10px 12px; }
      .brand-ver { display: none; }
      .status-pill { padding: 3px 8px; font-size: 11.5px; }
      .live-body { padding: 18px 14px; }
    }
  </style>
</head>
<body>
  <header class="app-header">
    <div class="header-inner">
      <div class="brand">
        <span class="brand-title">考题实时接收</span>
        <span class="brand-ver" id="appVersionTag">v2.5</span>
      </div>
      <div class="header-status">
        <span class="status-pill" id="extAutoPill" title="由浏览器扩展同步，只读展示">
          <span class="dot muted" id="extAutoDot"></span>
          <span id="extAutoTxt">自动识别：待同步</span>
        </span>
        <span class="status-pill" id="connPill">
          <span class="dot" id="liveDot"></span>
          <span id="connTxt">连接中</span>
        </span>
      </div>
    </div>
  </header>

  <main class="workspace" id="workspaceRoot" data-mobile="live">
    <div class="live-column">
      <section class="panel view-section mobile-active" id="viewLive" aria-label="实时接收">
        <div class="live-head">
          <div class="live-meta-left">
            <span class="live-type" id="typeTxt">已就绪</span>
            <span class="live-model" id="modelTxt" hidden></span>
          </div>
          <div class="live-meta-right">
            <span class="live-time" id="clockTxt">--:--:--</span>
            <button type="button" class="btn btn-sm" id="copyAnswerBtn" disabled>复制答案</button>
          </div>
        </div>

        <div class="live-body">
          <div class="alert-bar" id="statusAlert" hidden>
            <span id="statusAlertText"></span>
            <button type="button" class="btn btn-sm" id="alertReconnectBtn">立即重连</button>
          </div>

          <div class="answer-stage">
            <div class="answer-label" id="answerStageLabel">最新结果</div>
            <div class="answer-value idle" id="ansTxt">等待识题</div>
          </div>

          <div class="peek-row" id="peekRow" hidden>
            <span class="setting-hint" style="margin-top:0;">当前为「纯答案」模式，该条结果包含解析或题干。</span>
            <button type="button" class="btn btn-sm" id="peekToggleBtn">展开解析</button>
          </div>

          <div class="detail-block" id="reasonWrap" hidden>
            <div class="detail-title">考点解析</div>
            <div class="detail-text" id="reasonTxt"></div>
          </div>

          <div class="detail-block" id="questionWrap" hidden>
            <div class="detail-title">题干核对</div>
            <div class="detail-question" id="qTxt"></div>
          </div>
        </div>
      </section>
    </div>

    <div class="side-column panel" id="sideColumn" data-side="history">
      <div class="side-tabs" role="tablist">
        <button type="button" class="side-tab active" data-side-tab="history" role="tab" aria-selected="true">识题历史</button>
        <button type="button" class="side-tab" data-side-tab="settings" role="tab" aria-selected="false">设置与状态</button>
      </div>

      <section class="view-section" id="viewHistory" aria-label="识题历史">
        <div class="section-head">
          <div>
            <span class="section-title">识题历史</span>
            <span class="section-sub" id="histCount">0 条</span>
          </div>
          <div class="toolbar-actions">
            <button type="button" class="btn btn-sm" id="exportMdBtn" disabled>导出 MD</button>
            <button type="button" class="btn btn-sm" id="exportJsonBtn" disabled>导出 JSON</button>
            <button type="button" class="btn btn-sm" id="clearHistBtn" disabled>清空</button>
          </div>
        </div>
        <div class="search-wrap">
          <input type="search" class="search-input" id="histSearch" placeholder="按答案、题干或标签筛选..." />
        </div>
        <div class="hist-list" id="histBox">
          <div class="hist-empty">暂无识题记录</div>
        </div>
      </section>

      <section class="view-section" id="viewSettings" aria-label="设置与状态">
        <div class="settings-group">
          <div class="group-title">显示偏好</div>

          <div class="setting-item">
            <div class="setting-label"><span>答案内容</span></div>
            <div class="seg seg-2" id="prefModeGroup">
              <button type="button" class="seg-btn" data-pref-mode="answer_only">纯答案</button>
              <button type="button" class="seg-btn" data-pref-mode="qa">答案、题目与解析</button>
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-label"><span>答案字号</span></div>
            <div class="seg seg-3" id="prefScaleGroup">
              <button type="button" class="seg-btn" data-pref-scale="standard">标准</button>
              <button type="button" class="seg-btn" data-pref-scale="large">偏大</button>
              <button type="button" class="seg-btn" data-pref-scale="xlarge">特大</button>
            </div>
          </div>

          <div class="setting-item">
            <div class="setting-label"><span>外观主题</span></div>
            <div class="seg seg-3" id="prefThemeGroup">
              <button type="button" class="seg-btn" data-pref-theme="dark">深色</button>
              <button type="button" class="seg-btn" data-pref-theme="light">浅色</button>
              <button type="button" class="seg-btn" data-pref-theme="auto">跟随系统</button>
            </div>
          </div>

          <div class="setting-item">
            <label class="switch-row">
              <span>屏幕常亮（防止接收时息屏）</span>
              <span class="switch">
                <input type="checkbox" role="switch" id="wakeToggle" />
                <span class="switch-track"></span>
              </span>
            </label>
            <div class="setting-hint" id="wakeHint">正在检测浏览器常亮能力…</div>
          </div>
        </div>

        <div class="settings-group">
          <div class="group-title">扩展与连接状态（与插件同步）</div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-key">实时连接</span>
              <span class="kv-val" id="statTransport">初始化中</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">插件自动识别</span>
              <span class="kv-val muted" id="statExtAuto">等待扩展同步</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">插件显示通道</span>
              <span class="kv-val muted" id="statExtChannels">等待扩展同步</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">小米系统通知</span>
              <span class="kv-val muted" id="statMiPush">未检测</span>
            </div>
            <div class="kv-row">
              <span class="kv-key">当前服务地址</span>
              <span class="kv-val muted" id="statEndpoint">--</span>
            </div>
          </div>
          <div class="setting-hint">「自动识别」与推送通道在浏览器扩展弹窗中统一管理，此处为只读状态同步。</div>
          <div class="toolbar-actions" style="margin-top:12px;">
            <button type="button" class="btn btn-primary" id="reconnectBtn" style="flex:1;">立即重连</button>
            <button type="button" class="btn" id="copyLinkBtn" style="flex:1;">复制配对链接</button>
          </div>
        </div>
      </section>
    </div>
  </main>

  <nav class="bottom-nav" aria-label="底部导航">
    <button type="button" class="nav-btn active" data-mobile-view="live">
      <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
      <span>实时接收</span>
    </button>
    <button type="button" class="nav-btn" data-mobile-view="history">
      <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      <span id="navHistLabel">识题历史</span>
    </button>
    <button type="button" class="nav-btn" data-mobile-view="settings">
      <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      <span>设置</span>
    </button>
  </nav>

  <script>
    const PREFS_KEY = 'exam_receiver_prefs_v1';
    const CHANNEL_NAMES = { badge: '图标角标', page: '页内浮窗', bookmark: '书签栏' };

    function readToken() {
      const q = new URLSearchParams(location.search).get('token');
      if (q) return q;
      const hash = location.hash || '';
      const idx = hash.indexOf('pair=');
      if (idx >= 0) {
        try {
          const b64 = hash.slice(idx + 5).replace(/-/g, '+').replace(/_/g, '/');
          const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
          const parsed = JSON.parse(atob(padded));
          if (parsed && typeof parsed.token === 'string') return parsed.token;
        } catch (_) {}
      }
      return '';
    }

    function loadPrefs() {
      try {
        const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
        return {
          mode: raw.mode === 'answer_only' ? 'answer_only' : 'qa',
          scale: ['standard', 'large', 'xlarge'].includes(raw.scale) ? raw.scale : 'standard',
          theme: ['dark', 'light', 'auto'].includes(raw.theme) ? raw.theme : 'dark',
          wakeDesired: raw.wakeDesired === true
        };
      } catch (_) {
        return { mode: 'qa', scale: 'standard', theme: 'dark', wakeDesired: false };
      }
    }

    const token = readToken();
    const prefs = loadPrefs();
    let lastSeq = -1;
    let receiverId = '';
    let latestEntry = null;
    let historyList = [];
    let peekExpanded = false;
    let stream = null;
    let pollTimer = null;
    let pollAbort = null;
    let connGen = 0;
    let wakeLock = null;
    let authInvalid = false;

    const liveDot = document.getElementById('liveDot');
    const connTxt = document.getElementById('connTxt');
    const connPill = document.getElementById('connPill');
    const extAutoPill = document.getElementById('extAutoPill');
    const extAutoDot = document.getElementById('extAutoDot');
    const extAutoTxt = document.getElementById('extAutoTxt');
    const statusAlert = document.getElementById('statusAlert');
    const statusAlertText = document.getElementById('statusAlertText');
    const alertReconnectBtn = document.getElementById('alertReconnectBtn');
    const ansTxt = document.getElementById('ansTxt');
    const answerStageLabel = document.getElementById('answerStageLabel');
    const typeTxt = document.getElementById('typeTxt');
    const modelTxt = document.getElementById('modelTxt');
    const clockTxt = document.getElementById('clockTxt');
    const copyAnswerBtn = document.getElementById('copyAnswerBtn');
    const peekRow = document.getElementById('peekRow');
    const peekToggleBtn = document.getElementById('peekToggleBtn');
    const reasonWrap = document.getElementById('reasonWrap');
    const reasonTxt = document.getElementById('reasonTxt');
    const questionWrap = document.getElementById('questionWrap');
    const qTxt = document.getElementById('qTxt');
    const histCount = document.getElementById('histCount');
    const navHistLabel = document.getElementById('navHistLabel');
    const histSearch = document.getElementById('histSearch');
    const histBox = document.getElementById('histBox');
    const exportMdBtn = document.getElementById('exportMdBtn');
    const exportJsonBtn = document.getElementById('exportJsonBtn');
    const clearHistBtn = document.getElementById('clearHistBtn');
    const wakeToggle = document.getElementById('wakeToggle');
    const wakeHint = document.getElementById('wakeHint');
    const statTransport = document.getElementById('statTransport');
    const statExtAuto = document.getElementById('statExtAuto');
    const statExtChannels = document.getElementById('statExtChannels');
    const statMiPush = document.getElementById('statMiPush');
    const statEndpoint = document.getElementById('statEndpoint');
    const sideColumn = document.getElementById('sideColumn');

    statEndpoint.textContent = location.origin;

    function savePrefs() {
      try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (_) {}
    }

    function applyPrefs() {
      document.documentElement.dataset.theme = prefs.theme;
      document.documentElement.dataset.scale = prefs.scale;
      document.querySelectorAll('[data-pref-mode]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.prefMode === prefs.mode);
      });
      document.querySelectorAll('[data-pref-scale]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.prefScale === prefs.scale);
      });
      document.querySelectorAll('[data-pref-theme]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.prefTheme === prefs.theme);
      });
      if (latestEntry) renderLatest(latestEntry);
    }

    function setConn(state, text, transportDesc) {
      liveDot.className = 'dot' + (state === 'ok' || state === 'err' ? ' ' + state : '');
      connTxt.textContent = text;
      connPill.classList.toggle('is-err', state === 'err');
      if (transportDesc) statTransport.textContent = transportDesc;
      if (state === 'ok' || state === 'connecting') {
        statusAlert.hidden = true;
      } else if (state === 'err') {
        statusAlert.hidden = false;
        statusAlert.className = 'alert-bar err';
        statusAlertText.textContent = '访问口令已失效，请重新扫码或打开电脑终端中的最新配对链接。';
        alertReconnectBtn.hidden = true;
      } else {
        statusAlert.hidden = false;
        statusAlert.className = 'alert-bar';
        statusAlertText.textContent = '连接暂时中断，正在自动重连…';
        alertReconnectBtn.hidden = false;
      }
    }

    function applyMeta(meta) {
      if (!meta || typeof meta !== 'object') return;
      if (meta.version) document.getElementById('appVersionTag').textContent = 'v' + meta.version;
      statMiPush.textContent = meta.notificationsConfigured ? '已配置' : '未配置';
      statMiPush.className = 'kv-val ' + (meta.notificationsConfigured ? 'ok' : 'muted');

      const ext = meta.extension || {};
      if (ext.autoRecognizeEnabled === true) {
        extAutoPill.className = 'status-pill is-on';
        extAutoDot.className = 'dot ok';
        extAutoTxt.textContent = '自动识别：已开启';
        statExtAuto.textContent = '已开启';
        statExtAuto.className = 'kv-val ok';
      } else if (ext.autoRecognizeEnabled === false) {
        extAutoPill.className = 'status-pill';
        extAutoDot.className = 'dot muted';
        extAutoTxt.textContent = '自动识别：已关闭';
        statExtAuto.textContent = '已关闭（仅手动触发）';
        statExtAuto.className = 'kv-val muted';
      } else {
        extAutoPill.className = 'status-pill';
        extAutoDot.className = 'dot muted';
        extAutoTxt.textContent = '自动识别：待同步';
        statExtAuto.textContent = '等待扩展同步';
        statExtAuto.className = 'kv-val muted';
      }

      if (Array.isArray(ext.displayChannels) && ext.updatedAt > 0) {
        const names = ext.displayChannels.map(ch => CHANNEL_NAMES[ch]).filter(Boolean);
        const browserSuffix = ext.browser ? '（' + ext.browser + '）' : '';
        statExtChannels.textContent = (names.length ? names.join(' + ') : '仅外部推送') + browserSuffix;
        statExtChannels.className = 'kv-val';
      }
    }

    function renderLatest(s) {
      if (!s) return;
      latestEntry = s;
      const answerText = s.answer || '等待识题';
      const isIdle = s.status === 'idle' || (!s.seq && answerText === '等待识题');
      ansTxt.textContent = answerText;
      const cls = ['answer-value'];
      if (isIdle) cls.push('idle');
      else if (s.status === 'loading') cls.push('loading');
      else if (s.status === 'error') cls.push('error');
      else if (answerText.length > 10) cls.push('compact');
      ansTxt.className = cls.join(' ');

      const stageMap = { idle: '待机状态', loading: '识题中', done: '最新答案', error: '识题异常', ping: '连通测试' };
      answerStageLabel.textContent = stageMap[s.status] || '最新结果';
      typeTxt.textContent = [s.label, s.qtype].filter(Boolean).join(' · ') || '已就绪';
      if (s.model) {
        modelTxt.hidden = false;
        modelTxt.textContent = s.model;
      } else {
        modelTxt.hidden = true;
      }
      clockTxt.textContent = s.time || '--:--:--';
      copyAnswerBtn.disabled = isIdle || s.status === 'loading' || !s.answer;

      const hasExtra = Boolean(s.reason || s.question);
      const showDetails = hasExtra && (prefs.mode === 'qa' || peekExpanded);
      peekRow.hidden = !(hasExtra && prefs.mode === 'answer_only');
      peekToggleBtn.textContent = peekExpanded ? '收起解析' : '展开解析';

      if (showDetails && s.reason) {
        reasonWrap.hidden = false;
        reasonTxt.textContent = s.reason;
      } else {
        reasonWrap.hidden = true;
      }
      if (showDetails && s.question) {
        questionWrap.hidden = false;
        qTxt.textContent = s.question;
      } else {
        questionWrap.hidden = true;
      }
    }

    async function copyText(text, btn, doneLabel) {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
      } catch (_) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      if (btn) {
        if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
        if (btn._copyTimer) clearTimeout(btn._copyTimer);
        btn.textContent = doneLabel || '已复制';
        btn._copyTimer = setTimeout(() => {
          btn.textContent = btn.dataset.origLabel || '复制';
          btn._copyTimer = null;
        }, 1200);
      }
    }

    function renderHistory() {
      const kw = histSearch.value.trim().toLowerCase();
      const filtered = kw
        ? historyList.filter(item => [item.answer, item.label, item.qtype, item.reason, item.question].some(v => String(v || '').toLowerCase().includes(kw)))
        : historyList;

      histCount.textContent = kw ? (filtered.length + '/' + historyList.length + ' 条') : (historyList.length + ' 条');
      navHistLabel.textContent = historyList.length ? ('历史 (' + historyList.length + ')') : '识题历史';
      exportMdBtn.disabled = exportJsonBtn.disabled = clearHistBtn.disabled = historyList.length === 0;

      const opened = new Set([...histBox.querySelectorAll('details.hist-item[open]')].map(el => el.dataset.seq));
      const frag = document.createDocumentFragment();
      if (!filtered.length) {
        const empty = document.createElement('div');
        empty.className = 'hist-empty';
        empty.textContent = historyList.length ? '未找到匹配的记录' : '暂无识题记录';
        frag.appendChild(empty);
        histBox.replaceChildren(frag);
        return;
      }

      for (const item of filtered) {
        const details = document.createElement('details');
        details.className = 'hist-item';
        const seqKey = String(item.seq ?? '');
        details.dataset.seq = seqKey;
        if (seqKey && opened.has(seqKey)) details.open = true;
        const summary = document.createElement('summary');
        const main = document.createElement('div');
        main.className = 'hist-main';

        const title = document.createElement('span');
        title.className = 'hist-label';
        title.textContent = item.label || item.qtype || '题目';

        const answer = document.createElement('span');
        answer.className = 'hist-ans';
        answer.textContent = item.answer || '';

        main.append(title, answer);

        const right = document.createElement('div');
        right.className = 'hist-right';
        const time = document.createElement('span');
        time.className = 'hist-time';
        time.textContent = item.time || '';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-sm';
        copyBtn.textContent = '复制';
        copyBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          void copyText(item.answer, copyBtn, '已复制');
        });

        right.append(time, copyBtn);
        summary.append(main, right);
        details.appendChild(summary);

        const detailParts = [
          item.model && ('模型：' + item.model),
          item.reason && ('解析：' + item.reason),
          item.question && ('题目：' + item.question)
        ].filter(Boolean);
        if (detailParts.length) {
          const detail = document.createElement('div');
          detail.className = 'hist-detail';
          detail.textContent = detailParts.join('\n\n');
          details.appendChild(detail);
        }
        frag.appendChild(details);
      }
      histBox.replaceChildren(frag);
    }

    function applySnapshot(data) {
      if (!data || !data.latest) return;
      if (data.receiverId !== receiverId || data.latest.seq !== lastSeq) {
        receiverId = data.receiverId || '';
        lastSeq = data.latest.seq;
        peekExpanded = false;
        renderLatest(data.latest);
        historyList = Array.isArray(data.history) ? data.history : [];
        renderHistory();
      }
    }

    function applyUpdate(entry) {
      if (!entry || typeof entry.seq !== 'number') return;
      if (entry.seq <= lastSeq) return;
      lastSeq = entry.seq;
      peekExpanded = false;
      renderLatest(entry);
      if (entry.clearHistory) {
        historyList = [];
        renderHistory();
      } else if (entry.status === 'done' && entry.answer && entry.answer !== 'OK' && entry.answer !== '···') {
        historyList = [entry, ...historyList].slice(0, 200);
        renderHistory();
      }
    }

    async function fetchMeta() {
      try {
        const res = await fetch('/api/meta', { cache: 'no-store', headers: { 'X-Token': token } });
        if (res.status === 403) {
          markAuthInvalid();
          return;
        }
        if (res.ok) applyMeta(await res.json());
      } catch (_) {}
    }

    function stopActiveTransports() {
      ++connGen;
      if (stream) { stream.close(); stream = null; }
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
      if (pollAbort) { pollAbort.abort(); pollAbort = null; }
    }

    function markAuthInvalid() {
      authInvalid = true;
      lastSeq = -1;
      stopActiveTransports();
      setConn('err', '口令已失效', '认证失败');
      ansTxt.textContent = '口令已失效，请重新配对';
      ansTxt.className = 'answer-value error';
    }

    async function pollOnce(gen) {
      if (authInvalid || gen !== connGen) return;
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
      if (pollAbort) { pollAbort.abort(); pollAbort = null; }
      const controller = new AbortController();
      pollAbort = controller;
      try {
        const qs = receiverId && lastSeq >= 0
          ? '?receiverId=' + encodeURIComponent(receiverId) + '&since=' + lastSeq + '&wait=10'
          : '';
        const res = await fetch('/api/state' + qs, {
          cache: 'no-store',
          headers: { 'X-Token': token },
          signal: controller.signal
        });
        if (gen !== connGen || authInvalid) return;
        if (res.status === 403) { markAuthInvalid(); return; }
        if (res.status !== 200 && res.status !== 204) throw new Error('HTTP ' + res.status);
        setConn('ok', '轮询已连接', '长轮询回退');
        if (res.status === 200) applySnapshot(await res.json());
        if (gen !== connGen || authInvalid) return;
        void fetchMeta();
      } catch (err) {
        if (gen !== connGen || authInvalid || err?.name === 'AbortError') return;
        setConn('', '重连中', '等待网络恢复');
      } finally {
        if (pollAbort === controller) pollAbort = null;
      }
      if (gen === connGen && !authInvalid) {
        pollTimer = setTimeout(() => { void pollOnce(gen); }, 1200);
      }
    }

    function connectRealtime() {
      if (authInvalid) return;
      stopActiveTransports();
      const gen = connGen;
      setConn('connecting', '连接中', '建立实时流…');
      void fetchMeta();
      if (typeof EventSource !== 'function') { void pollOnce(gen); return; }
      try {
        let opened = false;
        const currentStream = new EventSource('/api/stream?token=' + encodeURIComponent(token));
        stream = currentStream;
        currentStream.addEventListener('state', (e) => {
          if (gen !== connGen || stream !== currentStream) return;
          opened = true;
          setConn('ok', '实时已连接', 'SSE 实时流');
          try { applySnapshot(JSON.parse(e.data)); } catch (_) {}
        });
        currentStream.addEventListener('update', (e) => {
          if (gen !== connGen || stream !== currentStream) return;
          opened = true;
          setConn('ok', '实时已连接', 'SSE 实时流');
          try { applyUpdate(JSON.parse(e.data)); } catch (_) {}
        });
        currentStream.addEventListener('meta', (e) => {
          if (gen !== connGen || stream !== currentStream) return;
          try { applyMeta(JSON.parse(e.data)); } catch (_) {}
        });
        currentStream.addEventListener('heartbeat', () => {
          if (gen !== connGen || stream !== currentStream) return;
          opened = true;
          setConn('ok', '实时已连接', 'SSE 实时流');
        });
        currentStream.onerror = () => {
          if (gen !== connGen || stream !== currentStream) return;
          setConn('', '重连中', 'SSE 重连中');
          fetch('/api/meta', { cache: 'no-store', headers: { 'X-Token': token } }).then(r => {
            if (gen !== connGen || stream !== currentStream) return;
            if (r.status === 403) {
              markAuthInvalid();
            } else if (!opened && r.ok) {
              currentStream.close();
              stream = null;
              void pollOnce(gen);
            }
          }).catch(() => {});
        };
      } catch (_) {
        void pollOnce(gen);
      }
    }

    // 导航切换（移动端三页签 + 桌面端右栏双页签）
    const workspaceRoot = document.getElementById('workspaceRoot');
    document.querySelectorAll('[data-mobile-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.mobileView;
        workspaceRoot.dataset.mobile = view;
        document.querySelectorAll('[data-mobile-view]').forEach(b => b.classList.toggle('active', b === btn));
        document.getElementById('viewLive').classList.toggle('mobile-active', view === 'live');
        document.getElementById('viewHistory').classList.toggle('mobile-active', view === 'history');
        document.getElementById('viewSettings').classList.toggle('mobile-active', view === 'settings');
      });
    });

    document.querySelectorAll('[data-side-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.sideTab;
        sideColumn.dataset.side = target;
        document.querySelectorAll('[data-side-tab]').forEach(b => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
      });
    });

    // 显示偏好设置
    document.querySelectorAll('[data-pref-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        prefs.mode = btn.dataset.prefMode;
        peekExpanded = false;
        savePrefs();
        applyPrefs();
      });
    });
    document.querySelectorAll('[data-pref-scale]').forEach(btn => {
      btn.addEventListener('click', () => {
        prefs.scale = btn.dataset.prefScale;
        savePrefs();
        applyPrefs();
      });
    });
    document.querySelectorAll('[data-pref-theme]').forEach(btn => {
      btn.addEventListener('click', () => {
        prefs.theme = btn.dataset.prefTheme;
        savePrefs();
        applyPrefs();
      });
    });

    peekToggleBtn.addEventListener('click', () => {
      peekExpanded = !peekExpanded;
      if (latestEntry) renderLatest(latestEntry);
    });

    copyAnswerBtn.addEventListener('click', () => {
      if (latestEntry?.answer) void copyText(latestEntry.answer, copyAnswerBtn, '已复制');
    });

    histSearch.addEventListener('input', renderHistory);

    function downloadText(content, type, filename) {
      const blob = new Blob([content], { type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    exportJsonBtn.addEventListener('click', () => {
      downloadText(JSON.stringify(historyList, null, 2), 'application/json;charset=utf-8', '接收端识题历史.json');
    });
    exportMdBtn.addEventListener('click', () => {
      const sections = historyList.map(item => [
        '## ' + (item.label || item.qtype || '识题结果'),
        [item.time, item.model].filter(Boolean).join(' · '),
        item.answer && ('**答案**\n\n' + item.answer),
        item.reason && ('**解析**\n\n' + item.reason),
        item.question && ('**题目**\n\n' + item.question)
      ].filter(Boolean).join('\n\n'));
      downloadText(['# 识题历史', ...sections].join('\n\n') + '\n', 'text/markdown;charset=utf-8', '接收端识题历史.md');
    });
    clearHistBtn.addEventListener('click', async () => {
      if (clearHistBtn.disabled || !historyList.length) return;
      clearHistBtn.disabled = true;
      try {
        const res = await fetch('/api/history/clear', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'X-Token': token }
        });
        if (res.status === 403) {
          markAuthInvalid();
          return;
        }
      } catch (_) {}
      historyList = [];
      histSearch.value = '';
      renderHistory();
    });

    document.getElementById('reconnectBtn').addEventListener('click', () => {
      authInvalid = false;
      connectRealtime();
    });
    alertReconnectBtn.addEventListener('click', () => {
      authInvalid = false;
      connectRealtime();
    });
    document.getElementById('copyLinkBtn').addEventListener('click', (e) => {
      void copyText(location.href, e.currentTarget, '已复制');
    });

    // 屏幕常亮（清晰展示可用性状态）
    const wakeSupported = 'wakeLock' in navigator && window.isSecureContext;
    async function syncWakeLock(enable) {
      if (!wakeSupported) {
        wakeToggle.checked = false;
        wakeToggle.disabled = true;
        wakeHint.textContent = '当前浏览环境未提供安全上下文（HTTPS 或本机），浏览器暂不支持屏幕常亮。';
        return;
      }
      if (!enable) {
        if (wakeLock) { await wakeLock.release().catch(() => {}); wakeLock = null; }
        wakeToggle.checked = false;
        wakeHint.textContent = '已关闭。开启后在当前页面停留期间阻止屏幕自动息屏。';
        return;
      }
      if (wakeLock) {
        wakeToggle.checked = true;
        return;
      }
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (!prefs.wakeDesired) {
          await sentinel.release().catch(() => {});
          wakeToggle.checked = false;
          wakeHint.textContent = '已关闭。开启后在当前页面停留期间阻止屏幕自动息屏。';
          return;
        }
        wakeLock = sentinel;
        wakeToggle.checked = true;
        wakeHint.textContent = '已开启屏幕常亮。切后台后会按浏览器策略暂停，返回页面自动恢复。';
        sentinel.addEventListener('release', () => {
          if (wakeLock === sentinel) wakeLock = null;
          if (!prefs.wakeDesired) {
            wakeToggle.checked = false;
            wakeHint.textContent = '已关闭。开启后在当前页面停留期间阻止屏幕自动息屏。';
          }
        });
      } catch (_) {
        wakeToggle.checked = false;
        wakeHint.textContent = '未能申请屏幕常亮（可能受省电模式或页面权限限制）。';
      }
    }

    wakeToggle.addEventListener('change', () => {
      prefs.wakeDesired = wakeToggle.checked;
      savePrefs();
      void syncWakeLock(prefs.wakeDesired);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void fetchMeta();
        if (prefs.wakeDesired && wakeSupported && !wakeLock) void syncWakeLock(true);
      }
    });

    applyPrefs();
    void syncWakeLock(prefs.wakeDesired);
    connectRealtime();
  </script>
</body>
</html>
"""


def is_client_disconnect(error):
    """判断是否为客户端断开连接导致的底层套接字异常，避免误吞其他服务端故障。"""
    return isinstance(error, CLIENT_DISCONNECT_ERRORS) or (
        isinstance(error, OSError) and getattr(error, "errno", None) in CLIENT_DISCONNECT_ERRNOS
    )


class ReceiverHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # 不把含口令的 URL 写进访问日志。
        return

    def setup(self):
        self._client_disconnected = False
        try:
            self.request.settimeout(10)
        except OSError as error:
            if is_client_disconnect(error):
                self._client_disconnected = True
                self.close_connection = True
            else:
                raise
        super().setup()

    def _mark_disconnected(self):
        self._client_disconnected = True
        self.close_connection = True

    def _end_headers_safe(self):
        try:
            self.end_headers()
            return True
        except OSError as error:
            if is_client_disconnect(error):
                self._mark_disconnected()
                return False
            raise

    def _write_safe(self, data, flush=False):
        try:
            if data:
                self.wfile.write(data)
            if flush:
                self.wfile.flush()
            return True
        except OSError as error:
            if is_client_disconnect(error):
                self._mark_disconnected()
                return False
            raise

    def handle_one_request(self):
        """在请求读取、响应发送与最终刷新边界处理客户端断连，保留其他异常堆栈。"""
        if self._client_disconnected:
            self.close_connection = True
            return
        try:
            self.raw_requestline = self.rfile.readline(65537)
            if len(self.raw_requestline) > 65536:
                self.requestline = ""
                self.request_version = ""
                self.command = ""
                self.send_error(HTTPStatus.REQUEST_URI_TOO_LONG)
                return
            if not self.raw_requestline:
                self.close_connection = True
                return
            if not self.parse_request():
                return
            mname = "do_" + self.command
            if not hasattr(self, mname):
                self.send_error(HTTPStatus.NOT_IMPLEMENTED, f"Unsupported method ({self.command!r})")
                return
        except (TimeoutError, socket.timeout) as error:
            self.log_error("Request timed out: %r", error)
            self.close_connection = True
            return
        except OSError as error:
            if is_client_disconnect(error):
                self._mark_disconnected()
                return
            raise

        method = getattr(self, mname)
        try:
            method()
        except (TimeoutError, socket.timeout) as error:
            self.log_error("Request timed out: %r", error)
            self.close_connection = True
            return

        if self._client_disconnected:
            return
        try:
            self.wfile.flush()
        except (TimeoutError, socket.timeout) as error:
            self.log_error("Request timed out: %r", error)
            self.close_connection = True
            return
        except OSError as error:
            if is_client_disconnect(error):
                self._mark_disconnected()
                return
            raise

    def _headers(self, status, content_type, length=None):
        self.send_response(status)
        if content_type:
            self.send_header("Content-Type", content_type)
        if length is not None and status != HTTPStatus.NO_CONTENT:
            self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store, no-transform")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "X-Token, Content-Type")

    def _reply(self, status, body=b"", content_type=None):
        self._headers(status, content_type, len(body))
        if self.close_connection:
            self.send_header("Connection", "close")
        if not self._end_headers_safe():
            return False
        if body:
            return self._write_safe(body)
        return True

    def _json(self, status, obj):
        self._reply(status, self._encode_json(obj), "application/json; charset=utf-8")

    @staticmethod
    def _encode_json(obj):
        return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8", errors="replace")

    def _reader_id(self):
        peer = self.client_address[0]
        if peer == "127.0.0.1" and self.headers.get("CF-Ray"):
            # Cloudflare 提供真实访客地址，普通 LAN 请求使用 TCP 对端地址。
            try:
                return str(ip_address(self.headers.get("CF-Connecting-IP", "")))
            except ValueError:
                pass
        return peer

    def _is_local_writer(self):
        """只接收本机浏览器扩展（Chrome/Edge/Firefox/Safari 等）或本机工具的写入，隧道分支始终只读。"""
        if self.client_address[0] not in ("127.0.0.1", "::1") or any(header in self.headers for header in PROXY_HEADERS):
            return False
        port = self.server.server_port
        host = self.headers.get("Host", "").lower()
        if host not in (f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}"):
            return False
        origin = self.headers.get("Origin")
        return origin is None or ALLOWED_EXTENSION_ORIGIN.fullmatch(origin) is not None

    def _meta_payload(self):
        return self.server.state.meta_snapshot(
            notifications_configured=bool(self.server.notifications),
            lan_url=self.server.lan_url,
            public_url=self.server.public_url,
        )

    def do_OPTIONS(self):
        try:
            path = urlsplit(self.path).path
        except ValueError:
            self._reply(HTTPStatus.BAD_REQUEST)
            return
        if path not in ("/api/state", "/api/meta", "/api/stream", "/api/history/clear", "/latest"):
            self._reply(HTTPStatus.FORBIDDEN)
            return
        self._headers(HTTPStatus.NO_CONTENT, None, 0)
        if self.headers.get("Access-Control-Request-Private-Network") == "true":
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self._end_headers_safe()

    def do_GET(self):
        """为所有读取（含应用资源）验证查询口令或 X-Token。"""
        try:
            url = urlsplit(self.path)
            params = parse_qs(url.query, max_num_fields=16)
        except ValueError:
            self._json(HTTPStatus.BAD_REQUEST, {"error": "请求地址无效"})
            return
        if url.path == "/favicon.ico":
            self._reply(HTTPStatus.NO_CONTENT)
            return
        token = self.headers.get("X-Token") or params.get("token", [""])[0]
        if not self.server.accepts_token(self._reader_id(), token):
            self._json(HTTPStatus.FORBIDDEN, {"error": "口令无效或尝试次数过多"})
            return

        if url.path in ("/api/state", "/latest"):
            self._send_state(params)
        elif url.path == "/api/meta":
            self._json(HTTPStatus.OK, self._meta_payload())
        elif url.path == "/api/stream":
            self._send_stream()
        elif url.path in ("/", "/index.html") or url.path in APP_ASSETS:
            self._send_app(url.path)
        else:
            self._json(HTTPStatus.NOT_FOUND, {"error": "未找到此地址"})

    def _send_state(self, params):
        state = self.server.state
        since, wait = None, 0
        if params.get("receiverId", [""])[0] == state.instance_id:
            try:
                since = max(0, int(params.get("since", [""])[0]))
                wait = min(15, max(0, int(params.get("wait", ["0"])[0])))
            except ValueError:
                self._json(HTTPStatus.BAD_REQUEST, {"error": "轮询参数无效"})
                return
        snapshot = state.snapshot(since, wait)
        if snapshot is None:
            self._reply(HTTPStatus.NO_CONTENT)
        else:
            self._json(HTTPStatus.OK, snapshot)

    def _send_stream(self):
        state = self.server.state
        self.close_connection = True
        self._headers(HTTPStatus.OK, "text/event-stream; charset=utf-8")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")

        def event(name, seq, obj):
            payload = f"id: {seq}\nevent: {name}\ndata: ".encode("ascii") + self._encode_json(obj) + b"\n\n"
            return self._write_safe(payload, flush=True)

        try:
            if not self._end_headers_safe():
                return
            snapshot = state.snapshot()
            seq = snapshot["latest"]["seq"]
            meta = self._meta_payload()
            meta_seq = meta["metaSeq"]
            if not event("state", seq, snapshot) or not event("meta", seq, meta):
                return
            while True:
                updates, meta_changed, next_meta_seq = state.wait_for_stream_events(seq, meta_seq)
                if not updates and not meta_changed:
                    if not event("heartbeat", seq, {}):
                        return
                for entry in updates:
                    seq = entry["seq"]
                    if not event("update", seq, entry):
                        return
                if meta_changed:
                    meta_seq = next_meta_seq
                    if not event("meta", seq, self._meta_payload()):
                        return
        except (TimeoutError, socket.timeout):
            self.close_connection = True
            return

    def _send_app(self, path):
        """只提供构建产物白名单，给浏览器自己发起的静态资源请求补上口令。"""
        auth_query = "?" + urlencode({"token": self.server.token.decode("utf-8")})
        if path in ("/", "/index.html"):
            try:
                html = (APP_DIR / "index.html").read_text(encoding="utf-8")
            except FileNotFoundError:
                html = MOBILE_HTML
            for asset in APP_ASSETS:
                html = html.replace(f'".{asset}"', f'".{asset}{auth_query}"')
            self._reply(HTTPStatus.OK, html.encode("utf-8"), "text/html; charset=utf-8")
            return

        try:
            body = (APP_DIR / path[1:]).read_bytes()
        except FileNotFoundError:
            self._json(HTTPStatus.NOT_FOUND, {"error": "手机 App 尚未构建"})
            return
        if path == "/app.webmanifest":
            manifest = json.loads(body)
            pair, fragment = encode_pairing(self.server.lan_url, self.server.public_url, self.server.token.decode("utf-8"))
            # iOS 主屏幕应用可能使用独立的存储，启动链接需带齐两条链路。
            manifest["start_url"] = "/" + auth_query
            if pair["lanUrl"] or pair["publicUrl"]:
                manifest["start_url"] += "#pair=" + fragment
            for icon in manifest.get("icons", []):
                icon["src"] += auth_query
            body = self._encode_json(manifest)
        self._reply(HTTPStatus.OK, body, APP_ASSETS[path])

    def _read_json(self, limit):
        if self.headers.get_content_type() != "application/json":
            self._json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "请求格式必须是 JSON"})
            return None
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= limit or self.headers.get("Transfer-Encoding"):
                raise ValueError("请求大小无效")
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("请求必须是 JSON 对象")
            return payload
        except (ValueError, UnicodeError, TimeoutError, socket.timeout):
            self._json(HTTPStatus.BAD_REQUEST, {"error": "请求数据无效"})
            return None
        except OSError as error:
            if is_client_disconnect(error):
                self._mark_disconnected()
                return None
            raise

    def do_POST(self):
        self.close_connection = True
        try:
            url = urlsplit(self.path)
            params = parse_qs(url.query, max_num_fields=16)
        except ValueError:
            self._json(HTTPStatus.BAD_REQUEST, {"error": "请求地址无效"})
            return
        if url.path == "/api/history/clear":
            token = self.headers.get("X-Token") or params.get("token", [""])[0]
            if not self.server.accepts_token(self._reader_id(), token):
                self._json(HTTPStatus.FORBIDDEN, {"error": "口令无效或尝试次数过多"})
                return
            seq, cleared = self.server.state.clear_history()
            self._json(HTTPStatus.OK, {"ok": True, "seq": seq, "cleared": cleared})
            return
        if url.path not in ("/answer", "/status", "/clear-history") or not self._is_local_writer():
            self._json(HTTPStatus.FORBIDDEN, {"error": "只接受本机扩展推送"})
            return
        if url.path == "/clear-history":
            seq, cleared = self.server.state.clear_history()
            self._json(HTTPStatus.OK, {"ok": True, "seq": seq, "cleared": cleared})
            return
        payload = self._read_json(MAX_BODY_BYTES)
        if payload is None:
            return
        if url.path == "/status":
            meta_seq, _ = self.server.state.update_extension_status(payload)
            self._json(HTTPStatus.OK, {"ok": True, "metaSeq": meta_seq})
            return
        if payload.get("status", "done") not in ("idle", "loading", "done", "error", "ping"):
            self._json(HTTPStatus.BAD_REQUEST, {"error": "推送状态无效"})
            return
        is_test = payload.get("status") == "ping" and payload.get("testNotification") is True
        seq, accepted_answer = self.server.state.publish(payload)
        result = {"ok": True, "seq": seq}
        if accepted_answer or is_test:
            if self.server.notifications:
                result["notification"], result["traceId"] = self.server.notifications.enqueue(payload)
            else:
                result["notification"] = "not_configured"
        self._json(HTTPStatus.OK, result)


def usable_lan_ip(value):
    try:
        ip = IPv4Address(value)
    except ValueError:
        return False
    return ip.is_private and not ip.is_loopback and not ip.is_link_local and not any(ip in net for net in VIRTUAL_NETWORKS)


def _parse_windows_ipconfig(output):
    """从 Windows ipconfig 输出提取真实物理/无线网卡的私有 IPv4，跳过虚拟网卡与代理网卡。"""
    current_adapter = ""
    for raw_line in output.splitlines():
        line = raw_line.rstrip()
        if not line:
            continue
        if not line[0].isspace() and line.endswith(":"):
            current_adapter = line[:-1].strip()
            continue
        if current_adapter and WIN_VIRTUAL_ADAPTER.search(current_adapter):
            continue
        match = re.search(r"(?:IPv4[^:：]*|IP Address[^:：]*)[:：]\s*(\d+\.\d+\.\d+\.\d+)", line, re.I)
        if match and usable_lan_ip(match.group(1)):
            return match.group(1)
    return ""


def get_lan_ip():
    """找本机可用的局域网 IPv4，跳过代理虚拟网卡。"""
    if sys.platform == "darwin":
        for iface in ("en0", "en1"):
            try:
                ip = subprocess.check_output(["ipconfig", "getifaddr", iface], stderr=subprocess.DEVNULL, text=True).strip()
                if usable_lan_ip(ip):
                    return ip
            except Exception:
                pass
        try:
            iface = ""
            for line in subprocess.check_output(["ifconfig"], stderr=subprocess.DEVNULL, text=True).splitlines():
                if line and not line[0].isspace():
                    iface = line.split(":", 1)[0]
                elif not VIRTUAL_NIC.match(iface):
                    match = re.search(r"\binet (\d+\.\d+\.\d+\.\d+)\b", line)
                    if match and usable_lan_ip(match.group(1)):
                        return match.group(1)
        except Exception:
            pass
    elif os.name == "nt":
        try:
            out = subprocess.check_output(["ipconfig"], stderr=subprocess.DEVNULL, text=True, errors="replace")
            win_ip = _parse_windows_ipconfig(out)
            if win_ip:
                return win_ip
        except Exception:
            pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            ip = sock.getsockname()[0]
            if usable_lan_ip(ip):
                return ip
    except Exception:
        pass
    return ""


def encode_pairing(lan_url, public_url, token):
    """将配对 JSON 写入 URL 片段，浏览器打开时无需发送给 HTTP 服务。"""
    pair = {"lanUrl": lan_url, "publicUrl": public_url, "token": token}
    raw = json.dumps(pair, ensure_ascii=False, separators=(",", ":"))
    fragment = base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii").rstrip("=")
    return pair, fragment


def print_pairing(lan_url, public_url, token):
    """二维码是一条可打开 App 的链接，片段内带完整配对 JSON。"""
    pair, fragment = encode_pairing(lan_url, public_url, token)
    query = "?" + urlencode({"token": token})
    target = public_url or lan_url

    print("\n手机配对信息", flush=True)
    if lan_url:
        print(f"局域网链接 {lan_url}/{query}")
    if public_url:
        print(f"公网链接 {public_url}/{query}")
    print(f"配对 JSON {json.dumps(pair, ensure_ascii=False, separators=(',', ':'))}")
    if not target:
        print("当前没有可用的手机访问地址。", flush=True)
        return

    link = f"{target}/{query}#pair={fragment}"
    print(f"扫码链接 {link}")
    try:
        import qrcode
        qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M)
        qr.add_data(link)
        if os.name == "nt":
            qr.print_ascii(invert=True)
        else:
            qr.print_ascii(tty=sys.stdout.isatty())
    except (ImportError, OSError, UnicodeError):
        print("二维码不可用，请复制配对 JSON。")
    sys.stdout.flush()


def resolve_tunnel_protocol(environ=None):
    """解析公网隧道协议配置，优先 RECEIVER_TUNNEL_PROTOCOL，兼容 TUNNEL_TRANSPORT_PROTOCOL。"""
    env = os.environ if environ is None else environ
    raw = (env.get("RECEIVER_TUNNEL_PROTOCOL") or "").strip().lower()
    if raw:
        if raw in VALID_TUNNEL_PROTOCOLS:
            return raw, True, ""
        return (
            "auto",
            False,
            f"[公网隧道][提示] RECEIVER_TUNNEL_PROTOCOL={raw!r} 无效，仅支持 auto/http2/quic，已回退为 auto。",
        )
    cf_raw = (env.get("TUNNEL_TRANSPORT_PROTOCOL") or "").strip().lower()
    if cf_raw in VALID_TUNNEL_PROTOCOLS:
        return cf_raw, False, ""
    return "auto", False, ""


def build_tunnel_command(cloudflared, origin, protocol="auto", explicit_protocol=False):
    """构造 cloudflared Quick Tunnel 启动命令；仅在显式配置或非默认协议时传入 --protocol。"""
    cmd = [cloudflared, "tunnel"]
    if explicit_protocol or protocol != "auto":
        cmd.extend(["--protocol", protocol])
    cmd.extend(["--url", origin])
    return cmd


def describe_tunnel_protocol(protocol):
    if protocol == "http2":
        return "http2（TCP 7844）"
    if protocol == "quic":
        return "quic（UDP 7844）"
    return "auto（优先 QUIC/UDP 7844，失败时自动回退 HTTP/2/TCP 7844）"


def sanitize_tunnel_line(line, secrets_to_mask=()):
    """对 cloudflared 日志做最小脱敏，保留排障所需的协议、端口和错误原因。"""
    text = ANSI_ESCAPE.sub("", line or "")
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", text)
    text = " ".join(text.split())
    text = TUNNEL_TIMESTAMP_PREFIX.sub("", text, count=1)
    if not text:
        return ""
    for secret in secrets_to_mask:
        if secret and len(secret) >= 4:
            text = re.sub(rf"(?<![A-Za-z0-9]){re.escape(secret)}(?![A-Za-z0-9])", "***", text)
    text = re.sub(r"(https?|socks5h?|socks4a?)://[^/\s@\"'<>]+@", r"\1://***@", text, flags=re.I)
    text = re.sub(r"(https?://[^\s\"'<>?]+)\?[^\s\"'<>]+", r"\1?***", text, flags=re.I)
    text = TUNNEL_URL.sub("https://<tunnel>.trycloudflare.com", text)
    text = re.sub(
        r"(?i)\bAuthorization\s*([=:])\s*(?:(?:Bearer|Basic)\s+)?(\"[^\"]*\"|'[^']*'|[^\s,;]+)",
        r"Authorization\1 ***",
        text,
    )
    text = re.sub(r"(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+", r"\1 ***", text)
    text = re.sub(
        r"(?i)\b(token|secret|password|passwd|api[_-]?key|access[_-]?key|cookie|tunnel[_-]?secret|account[_-]?tag|credentials?)\s*([=:])\s*(\"[^\"]*\"|'[^']*'|[^\s,;]+)",
        r"\1\2***",
        text,
    )
    text = re.sub(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", "<id>", text, flags=re.I)
    text = re.sub(r"/(?:Users|home)/[^/\s\"']+", "<home>", text)
    text = re.sub(r"[A-Za-z]:\\Users\\[^\\\s\"']+", "<home>", text)
    text = re.sub(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", "<email>", text)
    if len(text) > 220:
        text = text[:217] + "..."
    return text


def _tunnel_error_dedup_key(sanitized_line, active_protocol):
    """忽略不同连接槽位和边缘 IP 变化，避免相同根因的重试错误刷屏。"""
    normalized = re.sub(r"\b(?:connIndex|event)=\d+\b", "", sanitized_line)
    normalized = re.sub(r"\bip=[0-9a-fA-F.:]+\b", "ip=<edge>", normalized)
    normalized = re.sub(r"\blocation=\S+\b", "location=<loc>", normalized)
    normalized = re.sub(r"\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b", "<edge>", normalized)
    return active_protocol, " ".join(normalized.split())


def classify_tunnel_error(raw_line, active_protocol="auto", configured_protocol="auto", fallback_switched=False):
    """按日志特征归类故障层，区分 443 申请、DNS、代理、UDP 7844 与 TCP 7844。"""
    lower = (raw_line or "").lower()
    if "status 429" in lower or "too many requests" in lower:
        return "rate_limit"
    if "quick tunnel provisioning failed" in lower or "failed to request quick tunnel" in lower or "api.trycloudflare.com" in lower:
        return "provisioning"
    if "no such host" in lower or "lookup " in lower or "name resolution" in lower or "server misbehaving" in lower:
        return "dns"
    if "proxyconnect" in lower or "proxy" in lower:
        return "proxy"
    if "h2mux" in lower or "http2" in lower or "dial tcp" in lower:
        return "http2_tcp_7844"
    if "quic" in lower or "dial udp" in lower or "handshake did not complete in time" in lower or "no recent network activity" in lower:
        return "quic_udp_7844"
    if any(key in lower for key in ("7844", "edge", "failed to dial", "tls handshake", "x509:", "unable to establish", "argotunnel.com", "cftunnel.com", "timeout", "connection refused", "connection reset")):
        if active_protocol == "http2" or fallback_switched or configured_protocol == "http2":
            return "http2_tcp_7844"
        if active_protocol == "quic" or configured_protocol == "quic":
            return "quic_udp_7844"
        return "edge_connect"
    return "generic"


def diagnose_tunnel_issue(kind, configured_protocol="auto", active_protocol="auto", fallback_switched=False, exited=False):
    """输出与故障层匹配的准确诊断，区分 UDP 7844、TCP 7844 及非 7844 网络原因。"""
    if kind == "rate_limit":
        return "原因指向 TryCloudflare 临时域名申请触发频率限制（HTTPS/TCP 443，非 7844 端口问题），请稍后重试或更换出口网络/代理节点。"
    if kind == "provisioning":
        return "原因指向申请 TryCloudflare 临时域名失败（走 HTTPS/TCP 443，非 7844 回源端口），请检查网络、DNS 或代理能否访问 api.trycloudflare.com。"
    if kind == "dns":
        return "原因指向 DNS 解析失败，请检查本机 DNS 或代理 DNS 配置，并非直接确认 7844 端口被封锁。"
    if kind == "proxy":
        return "原因指向本机或环境变量代理连接异常，请检查 HTTP_PROXY/HTTPS_PROXY 或系统代理配置。"
    if kind == "quic_udp_7844":
        if configured_protocol == "auto" and not fallback_switched and not exited:
            return "QUIC 使用 UDP 7844 出站；cloudflared 将继续自动重试并尝试回退至 HTTP/2（TCP 7844）。若需跳过 QUIC 等待（或旧版 cloudflared 未自动回退），可设置 RECEIVER_TUNNEL_PROTOCOL=http2 后重启。"
        return "QUIC 使用 UDP 7844 出站；若当前网络/代理仅限制 UDP 7844，可设置 RECEIVER_TUNNEL_PROTOCOL=http2 改用 HTTP/2（TCP 7844）。"
    if kind == "http2_tcp_7844":
        return "HTTP/2 使用 TCP 7844 出站。若网络、防火墙或代理同时限制 Cloudflare 的 UDP 7844 与 TCP 7844（或干扰边缘 TLS 握手），代码无法绕过，需放行 7844 出站、调整代理/网络环境或改用局域网。"
    if kind == "edge_connect":
        if configured_protocol == "auto" and not fallback_switched:
            return "Cloudflare 回源连接默认先试 QUIC（UDP 7844），失败后回退 HTTP/2（TCP 7844）；可设置 RECEIVER_TUNNEL_PROTOCOL=http2 直连 TCP 7844 排查，若两者均受限则需检查防火墙/代理或改用局域网。"
        return "请检查到 Cloudflare 边缘节点的 7844 出站（QUIC 用 UDP 7844，HTTP/2 用 TCP 7844）及 TLS 连通性；如网络层受限，代码无法绕过。"
    return "请结合上述 cloudflared 原始错误排查网络、代理或本机环境。"


def watch_tunnel(process, server, token, stopping, configured_protocol="auto", ready_timeout=TUNNEL_READY_NOTICE_SECONDS):
    """监控 cloudflared 输出：区分等待、重试/回退、连接成功与退出，公网地址与连接均就绪后再刷新配对二维码。"""
    state_lock = threading.Lock()
    public_url = ""
    registered = False
    connected_protocol = ""
    active_protocol = "quic" if configured_protocol == "auto" else configured_protocol
    fallback_switched = False
    saw_retry = False
    retry_announced_for_phase = False
    last_error = ""
    last_error_kind = ""
    last_printed_error_key = None
    last_unstructured = ""

    def report_delay():
        with state_lock:
            if server.public_url or stopping.is_set() or process.poll() is not None:
                return
            err = last_error
            err_kind = last_error_kind
            cur_proto = active_protocol
            cur_fallback = fallback_switched
            retrying = saw_retry or bool(err)
        seconds = int(ready_timeout) if ready_timeout >= 1 else ready_timeout
        if retrying:
            hint = diagnose_tunnel_issue(err_kind, configured_protocol, cur_proto, cur_fallback, exited=False)
            detail = f"最近错误：{err.rstrip('。.')}。" if err else "尚未收到回源注册确认。"
            print(
                f"[公网隧道][重试] 启动已超过 {seconds} 秒仍未就绪，cloudflared 仍在继续重试（当前协议：{cur_proto}，暂不认定端口完全封锁）。"
                f"{detail}{hint}局域网仍可使用。",
                flush=True,
            )
        else:
            print(
                f"[公网隧道][等待] 启动已超过 {seconds} 秒，仍在等待公网地址或回源连接注册（当前协议：{describe_tunnel_protocol(configured_protocol)}），"
                "暂不认定端口被封锁；局域网仍可使用。",
                flush=True,
            )

    readiness = threading.Timer(ready_timeout, report_delay)
    readiness.daemon = True
    readiness.start()
    try:
        with process.stdout as output:
            for line in output:
                if stopping.is_set():
                    break
                match = TUNNEL_URL.search(line)
                if match:
                    with state_lock:
                        public_url = match.group()

                init_proto = TUNNEL_INITIAL_PROTOCOL.search(line)
                if init_proto:
                    with state_lock:
                        active_protocol = init_proto.group(1).lower()

                fallback_match = TUNNEL_FALLBACK.search(line)
                if fallback_match:
                    next_proto = fallback_match.group(1).lower()
                    with state_lock:
                        active_protocol = next_proto
                        fallback_switched = True
                        retry_announced_for_phase = False
                        already_ready = bool(server.public_url)
                    if not already_ready and not stopping.is_set():
                        print(
                            f"[公网隧道][重试] 检测到自动协议回退，cloudflared 已切换至 {describe_tunnel_protocol(next_proto)}，继续尝试。",
                            flush=True,
                        )
                    continue

                if TUNNEL_CONNECTED.search(line):
                    proto_match = TUNNEL_REGISTERED_PROTOCOL.search(line)
                    should_publish = ""
                    publish_proto = ""
                    with state_lock:
                        registered = True
                        if proto_match:
                            connected_protocol = proto_match.group(1).lower()
                            active_protocol = connected_protocol
                        if public_url and not server.public_url and not stopping.is_set():
                            server.public_url = public_url
                            should_publish = public_url
                            publish_proto = connected_protocol or active_protocol
                    if should_publish:
                        readiness.cancel()
                        print(
                            f"\n[公网隧道][连接成功] 回源连接已注册（协议：{describe_tunnel_protocol(publish_proto)}），正在刷新配对二维码。",
                            flush=True,
                        )
                        print_pairing(server.lan_url, should_publish, token)
                    continue

                if match:
                    should_publish = ""
                    publish_proto = ""
                    with state_lock:
                        if public_url and registered and not server.public_url and not stopping.is_set():
                            server.public_url = public_url
                            should_publish = public_url
                            publish_proto = connected_protocol or active_protocol
                    if should_publish:
                        readiness.cancel()
                        print(
                            f"\n[公网隧道][连接成功] 回源连接已注册（协议：{describe_tunnel_protocol(publish_proto)}），正在刷新配对二维码。",
                            flush=True,
                        )
                        print_pairing(server.lan_url, should_publish, token)
                    continue

                if TUNNEL_RETRYING.search(line):
                    announce = False
                    cur_proto = ""
                    with state_lock:
                        saw_retry = True
                        if not server.public_url and not retry_announced_for_phase and not stopping.is_set():
                            retry_announced_for_phase = True
                            announce = True
                            cur_proto = active_protocol
                    if announce:
                        print(
                            f"[公网隧道][重试] 正在自动重试回源连接（当前协议：{cur_proto}），局域网接收不受影响。",
                            flush=True,
                        )
                    continue

                prefix_match = TUNNEL_LOG_PREFIX.match(line)
                level = prefix_match.group(1) if prefix_match else None
                stripped = line.strip()
                is_key_error = (
                    level in ("ERR", "FTL")
                    or (level == "WRN" and TUNNEL_FAILED.search(line) is not None)
                    or (level is None and bool(stripped) and not TUNNEL_BANNER_LINE.match(stripped) and TUNNEL_FAILED.search(line) is not None)
                )
                if is_key_error:
                    sanitized = sanitize_tunnel_line(line, secrets_to_mask=(token,))
                    if sanitized:
                        print_msg = ""
                        with state_lock:
                            kind = classify_tunnel_error(line, active_protocol, configured_protocol, fallback_switched)
                            if not (fallback_switched and kind == "quic_udp_7844" and last_error_kind == "http2_tcp_7844"):
                                last_error = sanitized
                                last_error_kind = kind
                            dedup_key = _tunnel_error_dedup_key(sanitized, active_protocol)
                            if dedup_key != last_printed_error_key and not stopping.is_set():
                                last_printed_error_key = dedup_key
                                if server.public_url:
                                    print_msg = f"[公网隧道][重试] 隧道连接异常，cloudflared 正在尝试恢复：{sanitized}"
                                else:
                                    print_msg = f"[公网隧道][错误] cloudflared 关键错误（当前协议：{active_protocol}）：{sanitized}"
                        if print_msg:
                            print(print_msg, flush=True)
                elif level is None and stripped and not TUNNEL_BANNER_LINE.match(stripped):
                    sanitized = sanitize_tunnel_line(line, secrets_to_mask=(token,))
                    if sanitized:
                        with state_lock:
                            last_unstructured = sanitized
    finally:
        readiness.cancel()

    if not stopping.is_set():
        try:
            returncode = process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            returncode = process.poll()
        with state_lock:
            server.public_url = ""
            err_text = last_error or last_unstructured
            err_kind = last_error_kind or classify_tunnel_error(err_text, active_protocol, configured_protocol, fallback_switched)
            cur_proto = active_protocol
            cur_fallback = fallback_switched
        code_text = f"（退出码：{returncode}）" if returncode is not None else ""
        if err_text:
            hint = diagnose_tunnel_issue(err_kind, configured_protocol, cur_proto, cur_fallback, exited=True)
            print(
                f"\n[公网隧道][退出] 公网隧道已退出{code_text}。最后错误：{err_text.rstrip('。.')}。{hint}局域网接收端继续运行。",
                flush=True,
            )
        else:
            print(f"\n[公网隧道][退出] 公网隧道已退出{code_text}，局域网接收端继续运行。", flush=True)


def stop_tunnel(process):
    """优先正常终止隧道，超时后回收进程。"""
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except OSError:
                pass
    token = os.environ.get("RECEIVER_TOKEN") or f"{secrets.randbelow(1_000_000):06d}"
    if not re.fullmatch(r"[A-Za-z0-9._~-]{6,128}", token):
        print("RECEIVER_TOKEN 需使用 6 至 128 位字母、数字或 . _ ~ -。", file=sys.stderr)
        return 1

    def stop_on_signal(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop_on_signal)
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, stop_on_signal)
    try:
        notifications = MiPush.from_environment()
    except ValueError as error:
        print(error, file=sys.stderr)
        notifications = None
    try:
        server = ReceiverServer(("0.0.0.0", PORT), token, notifications)
    except OSError as error:
        print(f"接收端无法监听 {PORT} 端口：{error}", file=sys.stderr)
        return 1

    tunnel = None
    stopping = threading.Event()
    try:
        origin = f"http://127.0.0.1:{PORT}"
        lan_ip = get_lan_ip()
        server.lan_url = f"http://{lan_ip}:{PORT}" if lan_ip else ""
        print(f"考题实时接收端 v{RECEIVER_VERSION}", flush=True)
        print(f"本机扩展推送地址 {origin}/answer\n本机浏览器访问 {origin}/?token={token}\n按 Ctrl+C 停止接收端。", flush=True)
        print("已配置小米系统通知，点击扩展的「测试推送」验证送达。" if notifications else
              "小米系统通知未配置，手机 App 与网页版前台仍可接收结果。", flush=True)
        print_pairing(server.lan_url, "", token)
        cloudflared = shutil.which("cloudflared")
        if os.environ.get("RECEIVER_NO_TUNNEL") == "1":
            print("本次只启动局域网接收。", flush=True)
        elif cloudflared:
            tunnel_protocol, explicit_protocol, proto_warning = resolve_tunnel_protocol()
            if proto_warning:
                print(proto_warning, flush=True)
            try:
                tunnel = subprocess.Popen(
                    build_tunnel_command(cloudflared, origin, tunnel_protocol, explicit_protocol),
                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    text=True, encoding="utf-8", errors="replace",
                )
                print(
                    f"[公网隧道][等待] 正在启动公网隧道（协议：{describe_tunnel_protocol(tunnel_protocol)}），"
                    "公网地址获取且连接注册成功后会刷新配对二维码。",
                    flush=True,
                )
                threading.Thread(
                    target=watch_tunnel,
                    args=(tunnel, server, token, stopping, tunnel_protocol),
                    daemon=True,
                ).start()
            except OSError as error:
                print(f"[公网隧道][退出] 公网隧道启动失败：{error}。局域网接收端继续运行。", flush=True)
        else:
            print("未找到 cloudflared，目前可使用局域网连接。", flush=True)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stopping.set()
        server.server_close()
        stop_tunnel(tunnel)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
