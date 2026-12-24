import assert from "node:assert/strict";
import test from "node:test";
import {
  BRIDGE_DEFAULT_PORT,
  BRIDGE_TOKEN_HEADER,
  RECEIVER_DEFAULT_PORT,
  RECEIVER_TOKEN_HEADER,
  buildPairingQrLink,
  decodePairingFragment,
  encodePairingFragment
} from "../src/index.ts";

test("默认端口与鉴权请求头常量与既有三端协议一致", () => {
  assert.equal(RECEIVER_DEFAULT_PORT, 18765);
  assert.equal(BRIDGE_DEFAULT_PORT, 18766);
  assert.equal(RECEIVER_TOKEN_HEADER, "X-Token");
  assert.equal(BRIDGE_TOKEN_HEADER, "X-Lucid-Bridge-Token");
});

test("encodePairingFragment 与 decodePairingFragment 往返一致且无填充符", () => {
  const payload = {
    lanUrl: "http://192.168.1.20:18765",
    publicUrl: "https://demo-lucid.trycloudflare.com",
    token: "tok_测试+a/b=123"
  };
  const fragment = encodePairingFragment(payload);
  assert.equal(fragment.includes("="), false);
  assert.equal(fragment.includes("+"), false);
  assert.equal(fragment.includes("/"), false);

  const decoded = decodePairingFragment(`#pair=${fragment}`);
  assert.deepEqual(decoded, payload);
});

test("buildPairingQrLink 优先使用公网链接并回退局域网链接", () => {
  const withPublic = buildPairingQrLink({
    lanUrl: "http://192.168.1.20:18765/",
    publicUrl: "https://demo-lucid.trycloudflare.com/",
    token: "abc123"
  });
  assert.match(withPublic, /^https:\/\/demo-lucid\.trycloudflare\.com\/\?token=abc123#pair=/);

  const lanOnly = buildPairingQrLink({
    lanUrl: "http://192.168.1.20:18765",
    publicUrl: "",
    token: "abc123"
  });
  assert.match(lanOnly, /^http:\/\/192\.168\.1\.20:18765\/\?token=abc123#pair=/);

  const emptyTarget = buildPairingQrLink({ lanUrl: "", publicUrl: "", token: "abc123" });
  assert.equal(emptyTarget, "");
});
