// 纯 Node.js POSIX ZIP 打包/解析 + Chromium CRX3 (`.crx`) 编码与反向验签工具（零第三方依赖、零私钥入库）
// 严格遵循 PKZIP 2.0 (UTF-8 + POSIX `/`) 与 Chromium components/crx_file/crx3.proto 规范
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const CRX3_MAGIC = Buffer.from("Cr24", "ascii");
const CRX3_VERSION = 3;
const CRX3_SIGNED_DATA_PREFIX = Buffer.from("CRX3 SignedData\x00", "ascii");

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const SKIP_ZIP_NAMES = new Set([".DS_Store", "Thumbs.db", "__MACOSX", ".lucid-pair.json"]);

function collectDirFiles(rootDir, curDir, out) {
  const entries = fs.readdirSync(curDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (SKIP_ZIP_NAMES.has(entry.name) || entry.name.startsWith("._")) continue;
    const full = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      collectDirFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      const relPosix = path.relative(rootDir, full).split(path.sep).join("/");
      out.push({ relPosix, full });
    }
  }
}

/**
 * 纯 Node.js 跨平台生成标准 POSIX `/` 路径 ZIP（彻底杜绝 Windows PowerShell 反斜杠与命令注入隐患）。
 */
export function createPosixZipBuffer(sourceDir) {
  const files = [];
  collectDirFiles(sourceDir, sourceDir, files);
  if (files.length === 0) {
    throw new Error(`源目录为空，无法打包 ZIP: ${sourceDir}`);
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // 固定 DOS 时间戳（2026-01-01 00:00:00）确保产物可复现
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const { relPosix, full } of files) {
    const raw = fs.readFileSync(full);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw);
    const nameBuf = Buffer.from(relPosix, "utf8");

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // Unix + PKZIP 2.0
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * 纯 Node.js 解析 ZIP 中央目录条目列表（macOS / Windows / Linux 全平台无需外部 unzip 命令）。
 */
export function listZipEntries(zipBuffer) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error("无效的 ZIP 字节流");
  }
  let eocdPos = -1;
  const minPos = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minPos; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error("未找到 ZIP EOCD 尾部记录");
  const totalEntries = zipBuffer.readUInt16LE(eocdPos + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdPos + 16);

  const names = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > zipBuffer.length || zipBuffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("ZIP 中央目录记录损坏");
    }
    const nameLen = zipBuffer.readUInt16LE(pos + 28);
    const extraLen = zipBuffer.readUInt16LE(pos + 30);
    const commentLen = zipBuffer.readUInt16LE(pos + 32);
    const name = zipBuffer.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    names.push(name);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function decodeVarint(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value: result >>> 0, nextOffset: pos };
    }
    shift += 7;
    if (shift > 35) throw new Error("CRX3 protobuf varint 溢出");
  }
  throw new Error("CRX3 protobuf varint 意外截断");
}

function encodeLenDelimited(fieldNumber, payload) {
  const tag = (fieldNumber << 3) | 2;
  return Buffer.concat([encodeVarint(tag), encodeVarint(payload.length), payload]);
}

function u32le(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

/**
 * 将扩展 ZIP 字节流打包为标准 CRX3 字节流。
 * 若传入 keyPath（例如环境变量 LUCID_CRX_KEY_PATH），则使用该 RSA PEM 私钥签名以固定扩展 ID；
 * 否则在内存中临时生成一次性 RSA-2048 密钥对（绝不落盘、绝不入库）。
 */
export function buildCrx3Buffer(zipBuffer, options = {}) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error("无效的扩展 ZIP 字节流，无法封装 CRX3");
  }

  let privateKey;
  let publicKey;
  if (options.keyPath && fs.existsSync(options.keyPath)) {
    const pem = fs.readFileSync(options.keyPath, "utf8");
    privateKey = crypto.createPrivateKey(pem);
    publicKey = crypto.createPublicKey(privateKey);
  } else {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
  }

  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const crxId = crypto.createHash("sha256").update(spkiDer).digest().subarray(0, 16);

  // SignedData { bytes crx_id = 1; }
  const signedHeaderData = encodeLenDelimited(1, crxId);

  // 签名输入："CRX3 SignedData\0" || uint32_le(signedHeaderData.length) || signedHeaderData || zipBuffer
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(CRX3_SIGNED_DATA_PREFIX);
  signer.update(u32le(signedHeaderData.length));
  signer.update(signedHeaderData);
  signer.update(zipBuffer);
  const signature = signer.sign(privateKey);

  // AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
  const proof = Buffer.concat([
    encodeLenDelimited(1, spkiDer),
    encodeLenDelimited(2, signature)
  ]);

  // CrxFileHeader { repeated AsymmetricKeyProof sha256_with_rsa = 2; bytes signed_header_data = 10000; }
  const crxHeader = Buffer.concat([
    encodeLenDelimited(2, proof),
    encodeLenDelimited(10000, signedHeaderData)
  ]);

  const crxBuffer = Buffer.concat([
    CRX3_MAGIC,
    u32le(CRX3_VERSION),
    u32le(crxHeader.length),
    crxHeader,
    zipBuffer
  ]);

  // Chromium 扩展 ID 编码：crxId 16 字节的每个半字节映射为 'a'..'p'
  const extensionId = Array.from(crxId)
    .map((byte) => String.fromCharCode(97 + ((byte >> 4) & 0x0f)) + String.fromCharCode(97 + (byte & 0x0f)))
    .join("");

  return { crxBuffer, extensionId };
}

/**
 * 解析并反向验证 CRX3 文件头、crx_id、RSA-SHA256 签名与内嵌 ZIP 魔数。
 */
export function verifyCrx3Buffer(crxBuffer) {
  if (!Buffer.isBuffer(crxBuffer) || crxBuffer.length < 16) {
    throw new Error("CRX3 文件过短");
  }
  if (!crxBuffer.subarray(0, 4).equals(CRX3_MAGIC)) {
    throw new Error("CRX3 魔数不匹配（应为 Cr24）");
  }
  const version = crxBuffer.readUInt32LE(4);
  if (version !== CRX3_VERSION) {
    throw new Error(`不支持的 CRX 版本: ${version}`);
  }
  const headerLen = crxBuffer.readUInt32LE(8);
  const headerStart = 12;
  const headerEnd = headerStart + headerLen;
  if (headerEnd >= crxBuffer.length) {
    throw new Error("CRX3 头部长度越界");
  }

  const headerBuf = crxBuffer.subarray(headerStart, headerEnd);
  const zipBuffer = crxBuffer.subarray(headerEnd);
  if (zipBuffer.length < 4 || zipBuffer[0] !== 0x50 || zipBuffer[1] !== 0x4b) {
    throw new Error("CRX3 内嵌 ZIP 载荷魔数无效");
  }

  let proofBuf = null;
  let signedHeaderData = null;
  let pos = 0;
  while (pos < headerBuf.length) {
    const tagDec = decodeVarint(headerBuf, pos);
    pos = tagDec.nextOffset;
    const fieldNum = tagDec.value >>> 3;
    const wireType = tagDec.value & 0x07;
    if (wireType !== 2) throw new Error(`意外的 protobuf wireType=${wireType}`);
    const lenDec = decodeVarint(headerBuf, pos);
    pos = lenDec.nextOffset;
    const slice = headerBuf.subarray(pos, pos + lenDec.value);
    pos += lenDec.value;
    if (fieldNum === 2 && !proofBuf) proofBuf = slice;
    if (fieldNum === 10000) signedHeaderData = slice;
  }

  if (!proofBuf || !signedHeaderData) {
    throw new Error("CRX3 头部缺少 sha256_with_rsa 或 signed_header_data");
  }

  let publicKeyDer = null;
  let signature = null;
  pos = 0;
  while (pos < proofBuf.length) {
    const tagDec = decodeVarint(proofBuf, pos);
    pos = tagDec.nextOffset;
    const fieldNum = tagDec.value >>> 3;
    const lenDec = decodeVarint(proofBuf, pos);
    pos = lenDec.nextOffset;
    const slice = proofBuf.subarray(pos, pos + lenDec.value);
    pos += lenDec.value;
    if (fieldNum === 1) publicKeyDer = slice;
    if (fieldNum === 2) signature = slice;
  }
  if (!publicKeyDer || !signature) {
    throw new Error("CRX3 AsymmetricKeyProof 缺少公钥或签名");
  }

  // 解析 SignedData.crx_id
  let crxId = null;
  pos = 0;
  while (pos < signedHeaderData.length) {
    const tagDec = decodeVarint(signedHeaderData, pos);
    pos = tagDec.nextOffset;
    const fieldNum = tagDec.value >>> 3;
    const lenDec = decodeVarint(signedHeaderData, pos);
    pos = lenDec.nextOffset;
    const slice = signedHeaderData.subarray(pos, pos + lenDec.value);
    pos += lenDec.value;
    if (fieldNum === 1) crxId = slice;
  }
  const expectedCrxId = crypto.createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
  if (!crxId || !crxId.equals(expectedCrxId)) {
    throw new Error("CRX3 crx_id 与公钥 SHA-256 前 16 字节不一致");
  }

  const pubKeyObj = crypto.createPublicKey({ key: publicKeyDer, format: "der", type: "spki" });
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(CRX3_SIGNED_DATA_PREFIX);
  verifier.update(u32le(signedHeaderData.length));
  verifier.update(signedHeaderData);
  verifier.update(zipBuffer);
  if (!verifier.verify(pubKeyObj, signature)) {
    throw new Error("CRX3 RSA-SHA256 签名验证失败");
  }

  return {
    ok: true,
    version,
    headerLen,
    zipBytes: zipBuffer.length
  };
}
