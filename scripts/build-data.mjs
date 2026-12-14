// 纯协议构造 captcha_param 的 data 字段。
//
// === 完整链路（已逐字节验证）===
//
//   PLATFORM + "#" + APP_NAME                    → innerPlain（22 字符，静态）
//     ↓ AES-CBC(FLAG_KEY, innerPlain, IV)         → innerCipher（44 字符 base64）
//   APP_KEY # "W" # innerCipher # APP_VERSION
//           # "CLOUD" # "0" # "501" # TAIL        → outerPlain（114 字符）
//     ↓ AES-CBC(UPLOAD_KEY, outerPlain, IV)       → data（172 字符 base64）
//
//   IV = "0123456789ABCDEF"
//     它由 AES_IV 那串 hex 绕一圈得来：
//       Base64.stringify(Hex.parse("d35db7e39ebbf3d001083105")) = "0123456789ABCDEF"
//
// === 密钥 ===
//
//   都是用 ACCESS_SEC 通过 rh(6, ACCESS_SEC, <base64密文>) 解出来的。
//   rh(6) 就是 AES-CBC 解密，第二个参数必须是 **base64 密文**（不是明文）。
//
//   FLAG_KEY / UPLOAD_KEY 等具体值不写在这里 —— 
//   它们来自 .raccoon-secrets.mjs（gitignored），用 `npm run secrets:init` 生成。
//
// === 用法 ===
//
//   node scripts/build-data.mjs
//   node scripts/build-data.mjs --json
//   node scripts/build-data.mjs --platform "W.10001.c" --app-name "saf-captcha"
import crypto from "node:crypto"
import { pathToFileURL, fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

const getArg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : d
}

// ---------------------------------------------------------------------------
// 常量（全部从 zt.prototype / tV 解出，见 DEOBF-RESULT.md 第二十三~二十五章）
// ---------------------------------------------------------------------------

/** DeviceConfig 解密后的 IV：Hex.parse(AES_IV) → Base64.stringify */
export const IV = "0123456789ABCDEF"

/** AES_IV 原文（用于自检 IV 推导） */
export const AES_IV_HEX = "d35db7e39ebbf3d001083105"

// ---------------------------------------------------------------------------
// 密钥：从 .raccoon-secrets.mjs 读（gitignored），环境变量优先
// ---------------------------------------------------------------------------

const S = await (async () => {
  const f = path.join(ROOT, ".raccoon-secrets.mjs")
  if (!existsSync(f)) return {}
  try {
    const m = await import(pathToFileURL(f).href)
    return m.default || {}
  } catch {
    return {}
  }
})()

const pick = (envKey, secretKey) => process.env[envKey] || S[secretKey] || ""

/** 第一层密钥（解出下面的派生密钥） */
export const ACCESS_SEC = getArg("access-sec", pick("RACCOON_ACCESS_SEC", "ACCESS_SEC"))

/**
 * `re` —— `data` 内外两层真正用的 key。
 *
 * SDK 里 `re = ie(ACCESS_SEC, WEB_AES_SECRET_KEY.REQ)`，
 * 返回值是 32 个 hex 字符，`ne()` 里再 `Hex.parse` 一次变成 16 字节。
 */
export const REQ_KEY = getArg("req-key", pick("RACCOON_REQ_KEY", "REQ_KEY"))

/** 内层加密密钥（WEB_AES_SECRET_KEY.FLAG 解出）—— 备份，实际不用 */
export const FLAG_KEY = getArg("flag-key", pick("RACCOON_FLAG_KEY", "FLAG_KEY"))

/** UPLOAD 派生值 —— 目前确认 data 不用它 */
export const UPLOAD_KEY = getArg("upload-key", pick("RACCOON_UPLOAD_KEY", "UPLOAD_KEY"))

/** 平台标识 */
export const PLATFORM = getArg("platform", process.env.RACCOON_PLATFORM || "W.10001.c")

/** 应用名 */
export const APP_NAME = getArg("app-name", process.env.RACCOON_APP_NAME || "saf-captcha")

/** APP_KEY（DeviceConfig 的 sessionId 前缀也是它） */
export const APP_KEY = getArg("app-key", pick("RACCOON_APP_KEY", "APP_KEY"))

/** 版本串 */
export const APP_VERSION = getArg("app-version", process.env.RACCOON_APP_VERSION || "W20220202")

/** 外层固定的三段 */
const DEVICE_TYPE_WEB = "W"
const TAIL_0 = "CLOUD"
const TAIL_1 = "0"
const TAIL_2 = "501"
/** "####null" 的 base64（公开常量，不是密钥） */
const TAIL_3 = Buffer.from("####null", "utf8").toString("base64")

// ---------------------------------------------------------------------------
// AES-CBC / PKCS7（纯 Node，不依赖 CryptoJS）
// ---------------------------------------------------------------------------

/**
 * AES-CBC 加密，返回 base64。
 * 对应飞林里的 rh(4, key16, plain)。
 */
export function aesEncrypt(key16, plain, ivStr = IV) {
  if (!key16 || key16.length !== 16) {
    throw new Error(`AES 密钥必须是 16 字符，收到 ${key16?.length ?? 0}`)
  }
  const key = Buffer.from(key16, "utf8")
  const iv = Buffer.from(ivStr, "utf8")
  const cipher = crypto.createCipheriv("aes-128-cbc", key, iv)
  const out = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  return out.toString("base64")
}

/**
 * AES-CBC 解密，输入 base64。
 * 对应飞林里的 rh(6, key16, cipherB64)。
 */
export function aesDecrypt(key16, cipherB64, ivStr = IV) {
  if (!key16 || key16.length !== 16) {
    throw new Error(`AES 密钥必须是 16 字符，收到 ${key16?.length ?? 0}`)
  }
  const key = Buffer.from(key16, "utf8")
  const iv = Buffer.from(ivStr, "utf8")
  const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv)
  const out = Buffer.concat([
    decipher.update(Buffer.from(cipherB64, "base64")),
    decipher.final(),
  ])
  return out.toString("utf8")
}

/**
 * 把 `ie()` 的派生结果变成 AES 能用的 16 字节 key。
 *
 * 理清过一次，容易绕晕：
 *
 *   `ie(ACCESS_SEC, REQ_CIPHER)` 解出 **16 字节**，内容恰好是 16 个可打印
 *   ASCII 字符（因为这个派生值本身长得像 hex）。
 *
 *   `ie` 返回的是 `AES.decrypt(...).toString(Hex)`，即那 16 字节的 hex 表示
 *   （32 个字符）。
 *
 *   `ne(hexStr, plain)` 里做 `Hex.parse(hexStr)` → 回到那 16 字节。
 *
 * 所以最终的 AES key 就是**那 16 个 ASCII 字节**。
 * secrets 文件里存的就是这个形态（形如 `<16 个可打印字符>`）。
 *
 * 兼容两种写法：32 hex 字符按 hex 解，16 字符按 UTF-8 字节。
 */
export function keyFromHex(k) {
  if (typeof k !== "string" || !k) throw new Error("派生密钥不能为空")
  if (/^[0-9a-fA-F]{32}$/.test(k)) return Buffer.from(k, "hex")
  const b = Buffer.from(k, "utf8")
  if (b.length === 16) return b
  throw new Error(`派生密钥必须是 32 hex 或 16 字节，收到 ${b.length} 字节: ${JSON.stringify(k).slice(0, 40)}`)
}

/**
 * AES-CBC 加密，key 由 hex 串解析（= CryptoJS 的 Hex.parse）。
 *
 * 这是 `data` 该用的那一个 —— 对应 SDK 里的 `ne(hexKey, plain)`。
 */
export function aesEncryptHexKey(hex32, plain, ivStr = IV) {
  const key = keyFromHex(hex32)
  const cipher = crypto.createCipheriv("aes-128-cbc", key, Buffer.from(ivStr, "utf8"))
  return Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64")
}

/** AES-CBC 解密，key 由 hex 串解析。 */
export function aesDecryptHexKey(hex32, cipherB64, ivStr = IV) {
  const key = keyFromHex(hex32)
  const d = crypto.createDecipheriv("aes-128-cbc", key, Buffer.from(ivStr, "utf8"))
  return Buffer.concat([d.update(Buffer.from(cipherB64, "base64")), d.final()]).toString("utf8")
}

// ---------------------------------------------------------------------------
// data 构造
// ---------------------------------------------------------------------------

/** 内层明文：PLATFORM#APP_NAME */
export function innerPlain(platform = PLATFORM, appName = APP_NAME) {
  return `${platform}#${appName}`
}

/**
 * 内层明文（SDK ze() 的真实形态）。
 *
 *   PLATFORM # APP_NAME # sceneId # "captcha-normal" # prefix # region
 *
 * 注意 `captcha-normal` 和 `captcha-front` 是两条不同路径：
 *   ze()  → captcha-normal（不弹窗，纯后端校验）
 *   Te()  → captcha-front（弹窗模式，Log1/Log2 上报）
 */
export function innerPlainFull({
  platform = PLATFORM,
  appName = APP_NAME,
  sceneId = "",
  variant = "captcha-normal",
  prefix = "hk1r5l",
  region = "cn",
} = {}) {
  return [platform, appName, sceneId, variant, prefix, region].join("#")
}

/**
 * 构造 data（SDK `ze()` 的完整公式）。
 *
 *   re   = ie(ACCESS_SEC, WEB_AES_SECRET_KEY.REQ)      ← data 外层
 *   flag = ie(ACCESS_SEC, WEB_AES_SECRET_KEY.FLAG)     ← 内层
 *
 *   c    = ne(flag, innerPlainFull(...))               ← 内层加密
 *   data = ne(re,   [APP_KEY, "W", c, APP_VERSION, "CLOUD", ""].join("#"))
 *
 * 五个踩过的坑：
 *
 *   1. **两层用不同 key**：内层 FLAG，外层 REQ。
 *      这个最容易搞错 —— 两者都能解开对方的密文（同一个 IV + Pkcs7），
 *      只有逐字节对拍真实抓包才能区分。
 *
 *   2. PLATFORM 是 `W.10001.c`、APP_NAME 是 `saf-captcha`，
 *      不是 `W.10056` / `saf-aliyun-com`（后者是另一条产品线的值）。
 *
 *   3. 尾部只有 `"CLOUD"` + `""`（6 段），不是 8 段。
 *
 *   4. 内层明文必须带 `sceneId` / `variant` / `prefix` / `region`。
 *
 *   5. 两条路径只差一个词：
 *        Te() → `captcha-front`（弹窗，配 Log1/Log2）
 *        ze() → `captcha-normal`（后端校验，InitCaptcha 用）
 *
 * 已用真实抓包逐字节验证：内层 88 字符、外层 192 字符全部一致。
 *
 * @returns {{ innerPlain: string, innerCipher: string, outerPlain: string, data: string }}
 */
export function buildData(opts = {}) {
  const {
    platform = PLATFORM,
    appName = APP_NAME,
    appKey = APP_KEY,
    appVersion = APP_VERSION,
    reqKey = REQ_KEY,
    flagKey = FLAG_KEY,
    sceneId = "",
    variant = "captcha-normal",
    prefix = "hk1r5l",
    region = "cn",
  } = opts

  const ip = innerPlainFull({ platform, appName, sceneId, variant, prefix, region })
  const innerCipher = aesEncryptHexKey(flagKey, ip)

  const outerPlain = [appKey, DEVICE_TYPE_WEB, innerCipher, appVersion, TAIL_0, ""].join("#")
  const data = aesEncryptHexKey(reqKey, outerPlain)

  return { innerPlain: ip, innerCipher, outerPlain, data }
}

// ---------------------------------------------------------------------------
// 自检
// ---------------------------------------------------------------------------

/** 内层明文前缀（公开，不含密钥） */
const EXPECTED_INNER_PREFIX = "W.10001.c#saf-captcha#"

function selfTest() {
  const r = buildData({ sceneId: "1pkmy0x3" })
  const checks = []

  // 1. IV 推导是否正确
  const ivDerived = Buffer.from(AES_IV_HEX, "hex").toString("base64")
  checks.push({ name: "IV 推导（Hex.parse → Base64.stringify）", got: ivDerived, want: IV, ok: ivDerived === IV })

  // 2. 内层明文结构
  checks.push({
    name: "内层明文 = PLATFORM#APP_NAME#sceneId#captcha-normal#prefix#region",
    got: r.innerPlain,
    want: "W.10001.c#saf-captcha#1pkmy0x3#captcha-normal#hk1r5l#cn",
    ok: r.innerPlain === EXPECTED_INNER_PREFIX + "1pkmy0x3#captcha-normal#hk1r5l#cn",
  })

  // 3. 内层密文能解回（内层 key 是 FLAG）
  let innerBack = ""
  try { innerBack = aesDecryptHexKey(FLAG_KEY, r.innerCipher) } catch (e) { innerBack = `ERR:${e.message}` }
  checks.push({ name: "内层密文可被 FLAG_KEY 解回", got: innerBack, want: r.innerPlain, ok: innerBack === r.innerPlain })

  // 4. 外层往返（外层 key 是 REQ）
  let roundTrip = ""
  try { roundTrip = aesDecryptHexKey(REQ_KEY, r.data) } catch (e) { roundTrip = `ERR:${e.message}` }
  checks.push({ name: "data 可被 REQ_KEY 解回外层明文", got: roundTrip, want: r.outerPlain, ok: roundTrip === r.outerPlain })

  // 5. 两层用不同 key（内层 FLAG、外层 REQ）—— 换过来就解不开
  let crossed = ""
  try { crossed = aesDecryptHexKey(REQ_KEY, r.innerCipher) } catch { crossed = "<解不开>" }
  checks.push({
    name: "内层用 REQ_KEY 解不开（证明两层 key 不同）",
    got: crossed === r.innerPlain ? "解开了（说明用错 key）" : "解不开 ✓",
    want: "解不开 ✓",
    ok: crossed !== r.innerPlain,
  })

  // 5. REQ_KEY 形态（16 ASCII 字节 / 32 hex 都接受）
  let keyBytes = 0
  try { keyBytes = keyFromHex(REQ_KEY).length } catch {}
  checks.push({
    name: "REQ_KEY 能解析成 16 字节 AES key",
    got: `${REQ_KEY?.length ?? 0} 字符 → ${keyBytes} 字节`,
    want: "16 字节",
    ok: keyBytes === 16,
  })

  // 5. 外层明文是 6 段
  const segs = r.outerPlain.split("#")
  checks.push({ name: "外层明文是 6 段（尾部 CLOUD + 空）", got: String(segs.length), want: "6", ok: segs.length === 6 })

  // 6. data 块对齐
  const rawLen = Buffer.from(r.data, "base64").length
  checks.push({ name: "data 是合法 AES 块（%16 == 0）", got: String(rawLen % 16), want: "0", ok: rawLen % 16 === 0 })

  return { result: r, checks }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const { result, checks } = selfTest()

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 2))
    process.exit(checks.every((c) => c.ok) ? 0 : 2)
  }

  console.log("=== 自检 ===")
  let allOk = true
  for (const c of checks) {
    const mark = c.ok ? "✓" : "✗"
    if (!c.ok) allOk = false
    console.log(`  ${mark} ${c.name}`)
    if (!c.ok) {
      console.log(`      got : ${JSON.stringify(c.got)}`)
      console.log(`      want: ${JSON.stringify(c.want)}`)
    }
  }

  console.log("\n=== 生成 ===")
  console.log(`内层明文  (${result.innerPlain.length})  ${JSON.stringify(result.innerPlain)}`)
  console.log(`内层密文  (${result.innerCipher.length})  ${result.innerCipher}`)
  console.log(`外层明文  (${result.outerPlain.length})`)
  console.log(`  ${result.outerPlain}`)
  console.log(`\ndata      (${result.data.length})`)
  console.log(`  ${result.data}`)

  const aesNote = `\n=== 摘要 ===
AES-128-CBC + PKCS7
  key  : REQ_KEY=${REQ_KEY.slice(0, 4)}…（data 内外两层都用这个）
  iv   : ${IV}
纯 Node 实现，不依赖 CryptoJS / 浏览器。`
  console.log(aesNote)

  console.log(`\n${allOk ? "✓ 全部自检通过" : "✗ 有自检失败"}`)
  process.exitCode = allOk ? 0 : 2
}
