// 阿里云验证码（TRACELESS）—— 拿到可提交的 captcha_param。
//
// 每日积分领取、发短信验证码都会用到。
//
// === 唯一来源：HTTP 解码器 ===
//
//   POST {api}/solve  {"scene":"1pkmy0x3","proxy":"..."}   （proxy 可选）
//     -> {"ok":true,"token":{sceneId,certifyId,deviceToken,data},...}
//
// 解码器是「阿里无感」Node 服务（默认 http://127.0.0.1:8787）：
// 它自己做 Log1 → InitCaptcha → 求解（纯协议 → vm_feilin → vm_full）→ Log2/Log3。
// 插件只负责转发与提交，不在本机生成验证码。
//
// 地址与 token 来自设置（小浣熊设置页）或环境变量 RACCOON_CAPTCHA_API /
// RACCOON_CAPTCHA_API_TOKEN（环境变量优先）。地址设为 off/none/空 表示没有可用解码器。
//
// 本文件保留的工具：InitCaptcha 签名（fetchCertifyId，给脚本用）与
// deviceToken 结构工具（computeDeviceHex / buildDeviceToken* / parseDeviceToken，自检用）。
// 原来的 pure / feilin / browser 本地求解路径已移除。

import crypto from "node:crypto"
import { captchaApiConfig } from "./settings.mjs"

// ---- 阿里云验证码的固定参数（公开在前端 js 里，不是密钥）
const KEY_ID = "111jdk439dJJIjd023823201"
const KEY_SECRET = process.env.RACCOON_CAPTCHA_SECRET || "222aiJodos2938JDdosko2djd82sf0"
const CAPTCHA_HOST = "https://hk1r5l.captcha-open.aliyuncs.com/"
const CAPTCHA_VERSION = "2023-03-05"
export const DEFAULT_SCENE = "1pkmy0x3"

/**
 * 独立 HTTP 解码器的地址（默认 http://127.0.0.1:8787，对应「阿里无感」服务）。
 * 地址与 token 存在设置文件里（小浣熊设置页可改），环境变量优先。
 * 设为 off/none/空 表示没有解码器。
 */
export function captchaApiBase() {
  return captchaApiConfig().api
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0"

/**
 * DeviceData：144 字节的固定值。
 *
 * 它的作用不是「指纹」，而是**让服务端下发 DeviceConfig**——只有带了
 * DeviceData，InitCaptcha 的响应里才有 DeviceConfig，而后续 SDK 少了
 * 它就跑不起来。这是逆向时通过 7 组对照实验确认的因果链。
 *
 * 允许用环境变量覆盖，方便以后值变了不用改代码。
 */
const DEVICE_DATA_B64 =
  process.env.RACCOON_DEVICE_DATA ||
  "byAgDBTTWK6iQ63aLnMRvywYbJ50c453wUz9CdNf4pWB+H4EOu7koqzwbASi1Zy3wuokcsGRRoRhq1dLJfMgV9l5vQDmkxDTtg743NE1+n/xQzPx+krwg2BKl7izorDg5bQyuyo86M5/fe61s5K4Cp4LnrudnR3GwM41jBdIUR7t0HYAcNrTh7TCQ/aOWpbV"

// ---------------------------------------------------------------------------
// InitCaptcha 签名工具（纯协议拿 certifyId；脚本 decrypt-device-config / sync-profile 会用）
// ---------------------------------------------------------------------------

/** 阿里云网关的 percentEncode（RFC3986，比 encodeURIComponent 多处理几个字符）。 */
function percentEncode(s) {
  return encodeURIComponent(String(s))
    .replace(/\+/g, "%20")
    .replace(/\*/g, "%2A")
    .replace(/%7E/g, "~")
}

/** HMAC-SHA1 签名，阿里云网关的标准做法。 */
function signParams(params) {
  const canonical = Object.keys(params)
    .filter((k) => k !== "Signature")
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`)
    .join("&")
  const stringToSign = `POST&${percentEncode("/")}&${percentEncode(canonical)}`
  return crypto.createHmac("sha1", KEY_SECRET + "&").update(stringToSign).digest("base64")
}

/**
 * POST InitCaptcha，拿 certifyId（以及 DeviceConfig / StaticPath）。
 *
 * 这一步纯协议，不需要 JS 环境。实测可用。
 */
export async function fetchCertifyId({ scene = DEFAULT_SCENE, proxy, timeoutMs = 25000 } = {}) {
  const params = {
    AaduaneId: KEY_ID,
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    Format: "JSON",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Version: CAPTCHA_VERSION,
    Action: "InitCaptcha",
    SceneId: scene,
    Language: "cn",
    Mode: "popup",
    SignatureNonce: crypto.randomUUID(),
    DeviceData: DEVICE_DATA_B64,
  }
  params.Signature = signParams(params)

  const body = new URLSearchParams(params).toString()
  const res = await fetch(CAPTCHA_HOST, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Origin: "https://xiaohuanxiong.com",
      "User-Agent": UA,
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
  let j = {}
  try {
    j = JSON.parse(text)
  } catch {}
  if (j.Code !== "Success" || !j.CertifyId) {
    throw new Error(`InitCaptcha 失败：${j.Code || res.status} ${j.Message || text.slice(0, 120)}`)
  }
  return {
    certifyId: j.CertifyId,
    deviceConfig: j.DeviceConfig || "",
    staticPath: j.StaticPath || "",
    captchaType: j.CaptchaType || "",
    scene,
  }
}

// ---------------------------------------------------------------------------
// HTTP 解码器（唯一求解路径）
// ---------------------------------------------------------------------------

/**
 * 用独立的 HTTP 解码器生成四元组。
 *
 * 接口契约（阿里无感/server.mjs）：
 *   POST {base}/solve  {"scene": "...", "proxy": "..."}   proxy 可选
 *     -> {"ok":true,"token":{sceneId,certifyId,deviceToken,data},...}
 */
async function solveViaHttp(api, scene, timeoutMs = 180000, proxy = "") {
  const headers = { "content-type": "application/json" }
  const token = captchaApiConfig().token
  if (token) headers.authorization = `Bearer ${token}`

  let res
  try {
    res = await fetch(`${api}/solve`, {
      method: "POST",
      headers,
      // proxy 可选：转发给解码器接口（http:// / socks5:// 完整地址）
      body: JSON.stringify(proxy ? { scene, sceneId: scene, proxy } : { scene, sceneId: scene }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    throw new Error(`连不上解码器接口 ${api}：${e?.message || e}`)
  }

  const text = await res.text()
  let j
  try {
    j = JSON.parse(text)
  } catch {
    throw new Error(`接口返回非 JSON（HTTP ${res.status}）：${text.slice(0, 160)}`)
  }
  if (!res.ok || j.ok === false) {
    throw new Error(j.error || `HTTP ${res.status}`)
  }
  const t = typeof j.token === "string" ? JSON.parse(j.token) : j.token
  if (!t || !t.certifyId || !t.deviceToken || !t.data) {
    throw new Error("接口返回字段不全")
  }
  return t
}

/** 只保留服务端认的四个字段（多一个字段都算非法参数）。 */
function toParam(t) {
  return { sceneId: t.sceneId, certifyId: t.certifyId, deviceToken: t.deviceToken, data: t.data }
}

// ---------------------------------------------------------------------------
// deviceToken 结构工具（自检 / 历史样本对照用；插件求解不依赖它们）
// ---------------------------------------------------------------------------

/**
 * deviceToken = base64( [ta, H, T, tk, Y].join("#") )
 *
 *   [0] ta = "WEB"
 *   [1] H  = APP_KEY + "-h-" + 毫秒时间戳 + "-" + 32hex   会话 id（81 字符）
 *   [2] T  = AES(会话密钥, 设备指纹)                       base64
 *   [3] tk = "0"
 *   [4] Y  = MD5( [ta, H, T, tk, "daye,raolewoba!"].join("#") )
 */
const DEVICE_SALT = "daye,raolewoba!"

/** 段[0..3] 全空时的前缀，仅用于短格式自检 */
const DEVICE_TOKEN_PREFIX = "WEB###0#"

/** 纯计算 deviceTokenHex（退化形态：段[1]/[2] 为空）。 */
export function computeDeviceHex(salt = DEVICE_SALT) {
  return crypto.createHash("md5").update(DEVICE_TOKEN_PREFIX + salt, "utf8").digest("hex")
}

/** 兜底：环境变量可覆盖（万一 SALT 变了） */
const DEVICE_HEX = process.env.RACCOON_DEVICE_HEX || computeDeviceHex()

/** 短格式 deviceToken（base64）—— 仅调试/自检用 */
export function buildDeviceToken(hex = DEVICE_HEX) {
  return Buffer.from(DEVICE_TOKEN_PREFIX + hex, "utf8").toString("base64")
}

/** 按真实五段结构拼 deviceToken。段[4] = MD5(前四段 + SALT)。 */
export function buildDeviceTokenFull({ sessionId = "", blob = "", tk = "0" } = {}) {
  const ta = "WEB"
  const head = [ta, sessionId, blob, tk].join("#")
  const y = crypto.createHash("md5").update(head + "#" + DEVICE_SALT, "utf8").digest("hex")
  return Buffer.from([ta, sessionId, blob, tk, y].join("#"), "utf8").toString("base64")
}

/** 解析一个 deviceToken（base64 → 五段 → 校验 MD5），返回各段。 */
export function parseDeviceToken(token) {
  let plain = ""
  try {
    plain = Buffer.from(token, "base64").toString("utf8")
  } catch {
    return null
  }
  const seg = plain.split("#")
  if (seg.length !== 5) return null
  const [ta, sessionId, blob, tk, y] = seg
  const want = crypto.createHash("md5").update([ta, sessionId, blob, tk, DEVICE_SALT].join("#"), "utf8").digest("hex")
  return { ta, sessionId, blob, tk, md5: y, md5Ok: y === want, plainLen: plain.length }
}

// ---------------------------------------------------------------------------
// 对外
// ---------------------------------------------------------------------------

/**
 * 生成可提交的 captcha_param（唯一路径：HTTP 解码器）。
 *
 * 返回 { token: <JSON 字符串>, via: "http", result }。
 * token 是**字符串** —— 服务端要的就是字符串，传对象会被 400。
 * result 是 verify 回调的返回值（只在给了 verify 时才有）。
 *
 * @param {object} [o]
 * @param {string} [o.scene]
 * @param {string} [o.proxy]          转发给解码器的 proxy（http:// / socks5://）
 * @param {(p:any)=>void} [o.onProgress]
 * @param {(token:string)=>Promise<object>} [o.verify]
 *        给了这个回调时，把生成的 token 立刻交给它做真实提交；
 *        抛出 captcha_invalid 说明这份 token 被服务端拒（已无其它来源，直接报错）。
 */
export async function solveCaptcha({ scene = DEFAULT_SCENE, proxy, onProgress = () => {}, verify = null } = {}) {
  const api = captchaApiBase()
  if (!api) {
    throw new Error(
      "没有配置 HTTP 解码器：请启动「阿里无感」服务（默认 http://127.0.0.1:8787），" +
        "或在小浣熊设置页 / RACCOON_CAPTCHA_API 里填地址",
    )
  }

  onProgress({ step: "captcha", trying: "http", url: api })
  const t = await solveViaHttp(api, scene, 180000, proxy || "")
  const token = JSON.stringify(toParam(t))

  if (!verify) return { token, via: "http", result: null }

  try {
    const result = await verify(token)
    return { token, via: "http", result }
  } catch (e) {
    const msg = String(e?.message || e)
    const biz = String(e?.body?.biz_code || "")
    // 已领取 / 其它业务错误：说明验证码这一关**过了**（并发提交 / 重复调用）
    if (/已领取|already|claimed/i.test(msg) || /ALREADY_CLAIMED/i.test(biz)) {
      const err = new Error(msg)
      err.body = e?.body
      err.status = e?.status
      err.captchaPassed = true
      throw err
    }
    const err = new Error(msg)
    err.body = e?.body
    err.status = e?.status
    throw err
  }
}

export const _internal = {
  percentEncode,
  signParams,
  DEVICE_DATA_B64,
  solveViaHttp,
}
