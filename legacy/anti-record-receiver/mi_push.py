"""通过小米系统通道异步提交通知。结果历史仍由本地接收端提供。"""
import hashlib
from http.client import HTTPException
import json
import os
from queue import Full, Queue
import re
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener
import uuid


PUSH_URL = "https://api.xmpush.xiaomi.com/v2/message/regid"
PACKAGE_NAME = "com.examassistant.receiver"
NOTIFICATION_TTL_MS = 60_000
MAX_ANSWER_LENGTH = 64


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class MiPush:
    def __init__(self, secret, reg_id, channel_id="", template_id=""):
        self.secret = secret
        self.reg_id = reg_id
        self.channel_id = channel_id
        self.template_id = template_id
        self.queue = Queue(maxsize=32)
        self.http = build_opener(NoRedirect())
        for _ in range(2):
            threading.Thread(target=self._run, name="mi-push", daemon=True).start()

    @classmethod
    def from_environment(cls):
        secret = os.environ.get("MIPUSH_APP_SECRET", "").strip()
        reg_id = os.environ.get("MIPUSH_REG_ID", "").strip()
        channel_id = os.environ.get("MIPUSH_CHANNEL_ID", "").strip()
        template_id = os.environ.get("MIPUSH_TEMPLATE_ID", "").strip()
        if not (secret and reg_id):
            return None
        if not (re.fullmatch(r"[!-~]{1,256}", secret) and
                re.fullmatch(r"[A-Za-z0-9+/_.=-]{8,512}", reg_id) and
                all(not value or re.fullmatch(r"[A-Za-z0-9_-]{1,120}", value) for value in (channel_id, template_id)) and
                (not template_id or channel_id)):
            raise ValueError("小米推送环境变量格式无效。模板需要同时配置通知类别。")
        return cls(secret, reg_id, channel_id, template_id)

    def enqueue(self, payload):
        answer = " ".join(str(payload.get("answer") or "").split())
        # 去掉方向控制字符，避免手环上的题号或答案显示错序。
        answer = "".join(c for c in answer if c.isprintable())
        if not answer or answer in ("···", "—"):
            return "skipped", ""
        if len(answer) > MAX_ANSWER_LENGTH:
            answer = answer[:MAX_ANSWER_LENGTH - 1] + "…"
        request_id = payload.get("requestId")
        if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", request_id):
            request_id = uuid.uuid4().hex
        trace_id = hashlib.sha256(request_id.encode()).hexdigest()[:20]
        is_test = payload.get("testNotification") is True
        body = f"{answer} · {trace_id[:6]}" if is_test else answer
        timestamp = payload.get("timestamp")
        now_ms = time.time_ns() // 1_000_000
        generated_ms = timestamp if type(timestamp) is int and 0 < timestamp <= now_ms + 1000 else now_ms
        try:
            self.queue.put_nowait((trace_id, body, is_test, generated_ms, now_ms, time.monotonic()))
        except Full:
            return "busy", trace_id[:6]
        return "queued", trace_id[:6]

    def _send(self, trace_id, body, is_test, ttl):
        fields = {
            "registration_id": self.reg_id,
            "restricted_package_name": PACKAGE_NAME,
            "payload": json.dumps({"resultId": trace_id}, separators=(",", ":")),
            "title": "接收端测试" if is_test else "识题结果",
            "description": body,
            "pass_through": "0",
            "time_to_live": str(ttl),
            "notify_id": str(int(trace_id[:8], 16) & 0x7fffffff),
            "extra.jobkey": trace_id,
            "extra.notify_foreground": "1",
            "extra.notify_effect": "1",
        }
        if self.channel_id:
            fields["extra.channel_id"] = self.channel_id
        if self.template_id:
            fields["extra.template_id"] = self.template_id
            fields["extra.template_param"] = json.dumps({"result": body}, ensure_ascii=False, separators=(",", ":"))
        req = Request(PUSH_URL, urlencode(fields).encode("ascii"), {
            "Authorization": f"key={self.secret}", "Content-Type": "application/x-www-form-urlencoded"
        })
        with self.http.open(req, timeout=4) as response:
            result = json.load(response)
        if not isinstance(result, dict) or type(result.get("code")) is not int:
            return "invalid_response", ""
        code = result["code"]
        data = result.get("data")
        receipt = data.get("id", "") if isinstance(data, dict) else ""
        if not isinstance(receipt, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", receipt):
            receipt = ""
        return ("accepted", receipt) if code == 0 and result.get("result") == "ok" else (f"provider_{code}", "")

    def _run(self):
        while True:
            trace_id, body, is_test, generated_ms, received_ms, queued_at = self.queue.get()
            started_at = time.monotonic()
            ttl = NOTIFICATION_TTL_MS - max(0, time.time_ns() // 1_000_000 - generated_ms)
            receipt = ""
            try:
                status = "transport_error"
                if ttl > 0:
                    status, receipt = self._send(trace_id, body, is_test, ttl)
                else:
                    status = "expired"
            except HTTPError as error:
                status = f"http_{error.code}"
                error.close()
            except (OSError, URLError, HTTPException, ValueError):
                status = "transport_error"
            finally:
                completed_ms = time.time_ns() // 1_000_000
                receipt_field = f" provider_id={receipt}" if receipt else ""
                print(f"[Mi Push] id={trace_id[:6]} result={status} generated_ms={generated_ms} "
                      f"receiver_ms={received_ms} provider_response_ms={completed_ms} "
                      f"queue_ms={(started_at - queued_at) * 1000:.0f}{receipt_field}", flush=True)
                self.queue.task_done()
