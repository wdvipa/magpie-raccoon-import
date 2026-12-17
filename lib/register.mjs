// 注册（手机号 + 短信验证码）—— 纯协议，验证码走 HTTP 解码器。
//
// 对接的接口（与小浣熊网页 / App 的 IAM 族一致）：
//   POST /api/iam/v1/sms/send            {nation_code, phone(enc), captcha_token, scene}
//                                        -> {verification_id, expires_in, retry_after}
//   POST /api/iam/v1/auth/login/sms      {nation_code, phone(enc), verification_id, verification_code}
//                                        -> {access_token, refresh_token?...}（新号自动建号）
//   POST /api/web/auth/v1/iam/confirm    {registration_entry, utm_source, invite_code?}（可选）
//   PUT  /api/web/auth/v1/set_password   {password(enc)}（可选，需要 Bearer）
//   POST /api/web/auth/v1/login_with_password {nation_code, phone(enc), password(enc)}（设密后反证）
//
// 字段加密与前端一致：Base64( IV(16B) ‖ AES-128-CFB(plain) )，key = "senseraccoon2023"。
// （等价于 web 端 encryptCredential：CryptoJS AES-CFB + segmentSize 128 + 随机 IV）

import crypto from "node:crypto"

import { DEFAULT_SCENE, solveCaptcha } from "./captcha.mjs"
import { _internal as claimInternal } from "./claim.mjs"

const MAIN_ORIGIN = process.env.RACCOON_MAIN_SITE_URL || "https://xiaohuanxiong.com"
const CRED_KEY = "senseraccoon2023"

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0"

/** 字段加密：Base64(IV ‖ AES-128-CFB(plain))，key 16 字符。 */
export function encryptCredential(plain) {
  const iv = crypto.randomBytes(16)
  const c = crypto.createCipheriv("aes-128-cfb", Buffer.from(CRED_KEY, "utf8"), iv)
  return Buffer.concat([iv, c.update(String(plain), "utf8"), c.final()]).toString("base64")
}

/** 区号统一成 "+86" 形态（服务端 sms/send 要带 +，login 时两种都收）。 */
export function normalizeNationCode(code) {
  const raw = String(code ?? "").trim() || "86"
  const digits = raw.replace(/[^\d]/g, "")
  return digits ? `+${digits}` : "+86"
}

/** login_with_password 只认纯数字区号（"86"），带 + 会 params_unsupport。 */
export function loginNationCode(code) {
  const digits = String(code ?? "").replace(/[^\d]/g, "")
  return digits || "86"
}

/** 手机号去掉空格 / 连字符。 */
export function cleanPhone(phone) {
  return String(phone ?? "").replace(/[\s-]/g, "")
}

function headers(extra = {}) {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    Origin: MAIN_ORIGIN,
    Referer: `${MAIN_ORIGIN}/login?lang=zh`,
    "User-Agent": UA,
    ...extra,
  }
}

/** 调一次接口，返回 data 段；业务失败抛错（带 status/body）。 */
async function call(path, { method = "POST", body, token, proxy, timeoutMs = 30000 } = {}) {
  const h = headers(token ? { Authorization: `Bearer ${String(token).replace(/^Bearer\s+/i, "")}` } : {})
  const payload = await claimInternal.fetchJson(`${MAIN_ORIGIN}${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    proxy,
    timeoutMs,
  })
  return payload?.data ?? payload
}

/** 解析 JWT 的 payload（不校验签名，只看 claims）。 */
export function decodeJwtClaims(token) {
  const parts = String(token || "").split(".")
  if (parts.length < 2) return {}
  try {
    return JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"))
  } catch {
    return {}
  }
}

/**
 * 发注册/登录短信验证码。
 *
 * 验证码（阿里云无感）由 HTTP 解码器生成，插件只转发。
 *
 * @param {{phone:string, nationCode?:string, scene?:string, proxy?:string}} o
 * @returns {Promise<{verificationId:string, expiresIn:number, retryAfter:number, nationCode:string, phone:string}>}
 */
export async function sendRegisterCode({ phone, nationCode = "86", scene = "login", captchaScene = DEFAULT_SCENE, proxy = "" } = {}) {
  const p = cleanPhone(phone)
  if (!p) throw new Error("手机号为空")
  const nation = normalizeNationCode(nationCode)

  // 1) 验证码：HTTP 解码器（失败会抛错，由调用方展示）
  //
  // 注意：请求验证码时有两个 "scene"：
  //   - 阿里云验证码的 SceneId（固定 1pkmy0x3）—— solveCaptcha 用这个
  //   - 业务场景（sms/send 的 scene，注册/登录都是 "login"）
  // 之前把业务 scene 传给了 solveCaptcha，服务端回 IllegalScene。
  const { token: captchaToken } = await solveCaptcha({ scene: captchaScene, proxy })

  // 2) 发短信
  const data = await call("/api/iam/v1/sms/send", {
    body: {
      nation_code: nation,
      phone: encryptCredential(p),
      captcha_token: captchaToken,
      scene,
    },
    proxy,
  })

  const verificationId = String(data?.verification_id ?? "")
  if (!verificationId) throw new Error("接口没有返回 verification_id：" + JSON.stringify(data).slice(0, 200))
  return {
    verificationId,
    expiresIn: Number(data?.expires_in) || 300,
    retryAfter: Number(data?.retry_after) || 60,
    nationCode: nation,
    phone: p,
  }
}

/** 密码规则（README §8）：8~32 位，且满足「大小写 / 大小写+数字 / ...」之一。 */
export function isValidPassword(pw) {
  const s = String(pw ?? "")
  if (s.length < 8 || s.length > 32) return false
  if (!/^[a-zA-Z0-9!-\/:-@\[-`{-~]+$/.test(s)) return false
  const lower = /[a-z]/.test(s)
  const upper = /[A-Z]/.test(s)
  const digit = /[0-9]/.test(s)
  const sym = /[!-\/:-@\[-`{-~]/.test(s)
  return (lower && upper) || (lower && upper && sym) || (lower && sym && digit) || (upper && sym && digit)
}

/**
 * 给已有账号设置密码，并用密码登录反证。
 *
 *   PUT  /api/web/auth/v1/set_password      {password(enc)}   （App 族）
 *   POST /api/web/auth/v1/login_with_password{nation_code, phone(enc), password(enc)}
 *
 * @param {object} o
 * @param {string} o.access          该账号的 access token（JWT）
 * @param {string} o.password        明文密码（可用 randomPassword() 生成）
 * @param {string} [o.phone]         给了就用密码登录反证
 * @param {string} [o.nationCode]
 * @param {string} [o.proxy]
 */
export async function setAccountPassword({ access, password, phone = "", nationCode = "86", proxy = "" } = {}) {
  let token = String(access || "").replace(/^Bearer\s+/i, "").trim()
  if (!token) throw new Error("缺少 access token")
  if (!isValidPassword(password)) throw new Error("密码不符合规则（8~32 位，需含大小写/数字/符号组合）")
  const nation = normalizeNationCode(nationCode)
  const cipher = encryptCredential(password)

  // set_password 会轮换会话：响应里带新的 access_token，旧 token 立刻失效
  const setRes = await call("/api/web/auth/v1/set_password", {
    method: "PUT",
    body: { password: cipher },
    token,
    proxy,
  })
  const rotated = String(setRes?.access_token ?? "")
  if (rotated) token = rotated

  let loginOk = false
  let loginError = ""
  let newAccess = ""
  if (phone) {
    // login_with_password 只认纯数字区号；带 + 会 params_unsupport_error
    for (const nc of [loginNationCode(nation), nation]) {
      try {
        const r = await call("/api/web/auth/v1/login_with_password", {
          body: { nation_code: nc, phone: encryptCredential(cleanPhone(phone)), password: cipher },
          proxy,
        })
        newAccess = String(r?.access_token ?? "")
        loginOk = Boolean(newAccess)
        if (loginOk) break
      } catch (e) {
        loginError = String(e?.message || e)
      }
    }
  }
  return { ok: true, loginOk, loginError, access: newAccess || token }
}

/** 生成一个满足规则的随机密码。 */
export function randomPassword() {
  const lower = "abcdefghijkmnopqrstuvwxyz"
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ"
  const digit = "23456789"
  const sym = "!@#$%^&*"
  const pick = (s) => s[crypto.randomInt(0, s.length)]
  const chars = [pick(lower), pick(upper), pick(digit), pick(sym)]
  for (let i = 0; i < 8; i++) chars.push(pick(lower + upper + digit))
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join("")
}

/**
 * 用短信验证码完成注册/登录，并（可选）设置密码。
 *
 * @param {object} o
 * @param {string} o.phone
 * @param {string} o.verificationId
 * @param {string} o.code                 6 位短信码
 * @param {string} [o.nationCode]
 * @param {string} [o.password]           给了就顺手设密并反证一次
 * @param {string} [o.inviteCode]         给了就调 iam/confirm 记录邀请
 * @param {string} [o.utmSource]
 * @param {string} [o.proxy]
 */
export async function completeRegistration({
  phone,
  verificationId,
  code,
  nationCode = "86",
  password = "",
  inviteCode = "",
  utmSource = "",
  proxy = "",
} = {}) {
  const p = cleanPhone(phone)
  const nation = normalizeNationCode(nationCode)
  if (!p) throw new Error("手机号为空")
  if (!verificationId) throw new Error("缺少 verification_id（先发验证码）")
  const smsCode = String(code ?? "").replace(/\D/g, "")
  if (smsCode.length !== 6) throw new Error("短信验证码必须是 6 位数字")

  // 1) 短信登录（新号自动建号）
  const data = await call("/api/iam/v1/auth/login/sms", {
    body: {
      nation_code: nation,
      phone: encryptCredential(p),
      verification_id: verificationId,
      verification_code: smsCode,
    },
    proxy,
  })
  const access = String(data?.access_token ?? "")
  const refresh = String(data?.refresh_token ?? "")
  if (!access) throw new Error("登录没有返回 access_token：" + JSON.stringify(data).slice(0, 200))

  const claims = decodeJwtClaims(access)
  const out = {
    access,
    refresh,
    claims,
    uid: String(claims?.sub ?? ""),
    accountId: String(claims?.accountId ?? claims?.sub ?? ""),
    confirmed: null,
    password: null,
  }

  // 2) 邀请 / 归因（可选，失败不影响注册结果）
  if (inviteCode || utmSource) {
    try {
      const body = { registration_entry: "sms" }
      if (utmSource) body.utm_source = utmSource
      if (inviteCode) body.invite_code = inviteCode
      out.confirmed = await call("/api/web/auth/v1/iam/confirm", { body, token: access, proxy })
    } catch (e) {
      out.confirmed = { error: String(e?.message || e) }
    }
  }

  // 3) 设密码（可选）+ 反证
  if (password) {
    const cipher = encryptCredential(password)
    const setRes = await call("/api/web/auth/v1/set_password", {
      method: "PUT",
      body: { password: cipher },
      token: access,
      proxy,
    })
    let loginOk = false
    let loginError = ""
    for (const nc of [loginNationCode(nation), nation]) {
      try {
        const r = await call("/api/web/auth/v1/login_with_password", {
          body: { nation_code: nc, phone: encryptCredential(p), password: cipher },
          proxy,
        })
        loginOk = Boolean(r?.access_token)
        if (loginOk) break
      } catch (e) {
        loginError = String(e?.message || e)
      }
    }
    out.password = { set: setRes ?? true, loginOk, loginError }
  }

  return out
}
