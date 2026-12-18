// 小浣熊账号的两种输入格式，统一成一种内部结构。
//
// === 格式 A：精简列表（区号 / 账号 / 密码 / 积分 / 有效期 / tk）===
// [
//   {
//     "区号": "+852",
//     "账号": "51234567",
//     "密码": "your-password",
//     "积分": 6000,
//     "有效期": "2027-01-01T00:00:00Z",
//     "tk": "eyJhbGciOiJIUzI1NiIs......"
//   }
// ]
//
// === 格式 B：完整账号包（协议端导出的全字段）===
// {
//   "phone": "13800138000",
//   "login_account": "13800138000",
//   "password": "your-password",
//   "uid": "pu-01a2bc34-...",
//   "nickname": "13800138000",
//   "at": "<access_token>",
//   "rt": "<refresh_token>",
//   "ck": "INGRESSCOOKIE=...; xhx_token=...",
//   "token": "<access_token>",
//   "access_token": "<access_token>",
//   "refresh_token": "<refresh_token>",
//   "cookie": "INGRESSCOOKIE=...; xhx_token=...",
//   "xhx_token": "<access_token>",
//   "session_id": "ses-...",
//   "device_id": "dev...",
//   "expires_at": 1800000000,
//   "points": { "available_points": 9000, ... },
//   "account": { ...同一份字段... }
// }
//
// === 格式 C：无账号/密码的精简包（另一套导出工具）===
// {
//   "uid": "8720571",
//   "nickname": "8720571",
//   "access_token": "<at>",
//   "refresh_token": "<rt>",
//   "paid_until": "2025-05-06T08:00:00+08:00",
//   "expires_at": 1797613516000,       // 毫秒
//   "credit": 9000,                     // 积分（不是 points）
//   "checked_in": "2026-12-18"
// }
// 没有 phone / area：区号从 JWT 的 nation_code 推，号码缺失时用 nickname 兜底。
//
// 也支持外层包一层数组、或 {"accounts": [...]}、或 {"data": [...]}。

// ---------------------------------------------------------------------------
// 字段别名：两种格式 + 常见变体都收
// ---------------------------------------------------------------------------

const ACCESS_KEYS = [
  "tk", "at", "access_token", "accessToken", "token", "access",
  "xhx_token", "jwt",
]

const REFRESH_KEYS = [
  "rt", "refresh_token", "refreshToken", "refresh",
]

const PASSWORD_KEYS = ["密码", "password", "passwd", "pwd"]

const ACCOUNT_KEYS = [
  "账号", "account", "phone", "login_account", "username", "user",
  "mobile", "email",
  // 格式 C 没有号码字段：退到 nickname（它就是号码/账号名）
  "nickname", "nick",
]

const AREA_KEYS = [
  "区号", "area", "area_code", "nation_code", "nationCode", "country_code",
  "countryCode", "prefix", "cc",
]

const NICK_KEYS = ["nickname", "nick", "name", "display_name", "displayName"]

const UID_KEYS = ["uid", "user_id", "userId", "platform_user_id", "sub"]

const POINTS_KEYS = ["积分", "points", "credits", "credit", "balance", "available_points"]

const EXPIRE_KEYS = [
  "有效期", "expires_at", "expiresAt", "expires", "expire_at", "expired_at",
  "expiry",
]

const SESSION_KEYS = ["session_id", "sessionId", "sid"]

const DEVICE_KEYS = ["device_id", "deviceId", "device"]

const COOKIE_KEYS = ["ck", "cookie", "cookies"]

// ---------------------------------------------------------------------------
// 取值工具
// ---------------------------------------------------------------------------

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v)

const str = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim())

/** 按别名列表取第一个非空值（大小写不敏感）。 */
function pick(obj, keys) {
  if (!isObj(obj)) return undefined
  // 先精确匹配（保留原始大小写优先级）
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k]
  }
  // 再忽略大小写
  const lower = new Map()
  for (const [k, v] of Object.entries(obj)) lower.set(k.toLowerCase(), v)
  for (const k of keys) {
    const v = lower.get(k.toLowerCase())
    if (v !== undefined && v !== null && v !== "") return v
  }
  return undefined
}

/** 把各种时间表示统一成毫秒时间戳（0 表示未知）。 */
function toMs(v) {
  if (v === undefined || v === null || v === "") return 0
  if (typeof v === "number") {
    if (!Number.isFinite(v) || v <= 0) return 0
    // 秒级时间戳（10 位）→ 毫秒
    return v < 1e12 ? Math.round(v * 1000) : Math.round(v)
  }
  const s = String(v).trim()
  if (!s) return 0
  // 纯数字串
  if (/^\d+$/.test(s)) return toMs(Number(s))
  const at = Date.parse(s)
  return Number.isFinite(at) && at > 0 ? at : 0
}

/** 积分：可能是数字、数字串，或对象（取 available_points）。 */
function toPoints(v) {
  if (v === undefined || v === null || v === "") return undefined
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined
  if (isObj(v)) {
    const inner = pick(v, ["available_points", "availablePoints", "balance", "credits", "total"])
    return toPoints(inner)
  }
  const n = Number(String(v).replace(/[^\d.\-]/g, ""))
  return Number.isFinite(n) ? n : undefined
}

// ---------------------------------------------------------------------------
// JWT
// ---------------------------------------------------------------------------

export function stripBearer(value) {
  return str(value).replace(/^Bearer\s+/i, "").trim()
}

export function decodeJwtClaims(token) {
  const raw = stripBearer(token)
  const parts = raw.split(".")
  if (parts.length < 2 || !parts[1]) return null
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8")
    const obj = JSON.parse(json)
    return isObj(obj) ? obj : null
  } catch {
    return null
  }
}

export function jwtExpiryMs(token) {
  const claims = decodeJwtClaims(token)
  const exp = Number(claims?.exp)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
}

function isJwtLike(v) {
  const s = stripBearer(v)
  return s.split(".").length === 3 && s.length > 40
}

// ---------------------------------------------------------------------------
// 账号归一化
// ---------------------------------------------------------------------------

/**
 * 从任意一条输入记录里抽出统一结构：
 * {
 *   phone, area, password, access, refresh, expiresMs,
 *   uid, nickname, points, sessionId, deviceId, cookie, raw
 * }
 * 抽不出 access 的返回 null。
 */
export function normalizeOne(entry) {
  if (!isObj(entry)) return null

  // 有些导出把真正字段放在 account / data / user 下面
  let src = entry
  for (const k of ["account", "data", "user", "profile"]) {
    const inner = entry[k]
    if (isObj(inner)) {
      // 内层有 token 才覆盖，避免丢掉外层
      const hasToken = ACCESS_KEYS.some((kk) => isJwtLike(inner[kk]))
      if (hasToken) src = { ...entry, ...inner }
      break
    }
  }

  const access = stripBearer(pick(src, ACCESS_KEYS))
  if (!isJwtLike(access)) return null

  const refresh = stripBearer(pick(src, REFRESH_KEYS))
  const claims = decodeJwtClaims(access) || {}

  const areaRaw = str(pick(src, AREA_KEYS))
  const accountRaw = str(pick(src, ACCOUNT_KEYS))

  // 区号归一：+852 / 852 / 00852 → +852
  // 格式 C 没有区号字段：退到 JWT claims.nation_code（"60" / "86" / "852"）
  let area = ""
  const areaFallback = areaRaw || String(claims.nation_code ?? claims.nationCode ?? "")
  if (areaFallback) {
    const digits = areaFallback.replace(/[^\d]/g, "")
    if (digits) area = "+" + digits.replace(/^0+/, "")
  }

  // 账号：可能是「+852 51234567」或纯号码
  let phone = accountRaw.replace(/\s+/g, "")
  if (phone.startsWith("+")) {
    const digits = phone.replace(/[^\d]/g, "")
    if (!area) {
      // 尝试按已知区号切分（3 位优先）
      const m = digits.match(/^(852|853|886|81|82|65|66|60|86)(\d{6,})$/)
      if (m) {
        area = "+" + m[1]
        phone = m[2]
      } else {
        phone = digits
      }
    } else {
      const areaDigits = area.replace(/[^\d]/g, "")
      phone = digits.startsWith(areaDigits) ? digits.slice(areaDigits.length) : digits
    }
  }

  // 无区号时按号码形态推断：11 位 1 开头为大陆（+86）
  if (!area && /^1\d{10}$/.test(phone)) area = "+86"

  const uid = str(pick(src, UID_KEYS)) || str(claims.sub)
  const nickname = str(pick(src, NICK_KEYS)) || str(claims.name)

  // 有效期：显式字段优先，否则取 JWT exp
  let expiresMs = toMs(pick(src, EXPIRE_KEYS))
  if (!expiresMs) expiresMs = jwtExpiryMs(access)

  const cookieRaw = pick(src, COOKIE_KEYS)
  let cookie = ""
  if (typeof cookieRaw === "string") cookie = cookieRaw
  else if (isObj(cookieRaw)) {
    cookie = Object.entries(cookieRaw)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ")
  }

  return {
    phone,
    area,
    password: str(pick(src, PASSWORD_KEYS)),
    access,
    refresh: isJwtLike(refresh) ? refresh : "",
    expiresMs,
    uid,
    nickname,
    points: toPoints(pick(src, POINTS_KEYS)),
    sessionId: str(pick(src, SESSION_KEYS)) || str(claims.sid),
    deviceId: str(pick(src, DEVICE_KEYS)),
    cookie,
    raw: entry,
  }
}

// ---------------------------------------------------------------------------
// 整份输入解析
// ---------------------------------------------------------------------------

/** 把「一段文本」读成候选记录数组：支持 JSON、JSONL、单个对象、数组、包裹对象。 */
function recordsOf(text) {
  const s = String(text ?? "").trim()
  if (!s) return []

  // 1) 纯 JSON
  try {
    const v = JSON.parse(s)
    return flattenJson(v)
  } catch {}

  // 2) 包在代码块里 ```json ... ```
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) {
    try {
      return flattenJson(JSON.parse(fence[1]))
    } catch {}
  }

  // 3) JSONL：一行一条
  const out = []
  for (const line of s.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith("//") || t.startsWith("#")) continue
    try {
      const v = JSON.parse(t)
      out.push(...flattenJson(v))
    } catch {}
  }
  return out
}

function flattenJson(v) {
  if (Array.isArray(v)) return v.filter(isObj)
  if (!isObj(v)) return []
  // 包裹结构
  for (const k of ["accounts", "data", "list", "items", "result", "results"]) {
    const inner = v[k]
    if (Array.isArray(inner)) return inner.filter(isObj)
    if (isObj(inner)) {
      const nested = flattenJson(inner)
      if (nested.length) return nested
    }
  }
  return [v]
}

/**
 * 解析任意一段文本，返回归一化后的账号数组（已去重、已丢弃无法用的项）。
 */
export function accountsFrom(text) {
  const seen = new Set()
  const out = []
  for (const rec of recordsOf(text)) {
    const a = normalizeOne(rec)
    if (!a) continue
    const key = keyOf(a)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(a)
  }
  return out
}

/** 账号身份键：优先 uid，其次 access 指纹。 */
export function keyOf(a) {
  if (!a) return ""
  if (a.uid) return "uid:" + a.uid
  const tok = stripBearer(a.access)
  if (!tok) return ""
  return "tk:" + tok.slice(-48)
}

/** 手机号掩码（与 auth.mjs 的 maskPhone 同规则；本文件不 import 以免循环依赖）。 */
function maskDigits(phone) {
  const d = String(phone ?? "").replace(/\D/g, "")
  if (d.length >= 11) return `${d.slice(0, 3)}****${d.slice(-4)}`
  if (d.length >= 7) return `${d.slice(0, d.length - 4)}****${d.slice(-4)}`
  return d
}

/** 显示名：昵称 > 掩码手机号 > uid 尾段。 */
export function nameOf(a) {
  if (!a) return "raccoon"
  if (a.nickname && !/^\+?\d+$/.test(a.nickname)) return a.nickname
  if (a.phone) {
    const d = a.phone.replace(/\D/g, "")
    // 与 toAuth 的 cardName 用同一套掩码，避免列表里两种写法
    if (d.length >= 7) return maskDigits(d)
    return a.phone
  }
  if (a.uid) return a.uid.slice(-8)
  return "raccoon"
}

/** 完整手机号（带区号），导出用。 */
export function fullPhoneOf(a) {
  if (!a) return ""
  const area = a.area || ""
  if (!area) return a.phone || ""
  const d = area.replace(/\D/g, "")
  return a.phone ? `+${d} ${a.phone}` : `+${d}`
}

export { toMs, toPoints }
