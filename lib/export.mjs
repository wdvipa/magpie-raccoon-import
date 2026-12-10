// 从 magpie 的账号存储导出两种格式，与导入互为逆运算。
//
// 格式 A（精简列表）：
// [{ "区号","账号","密码","积分","有效期","tk" }]
//
// 格式 B（完整账号包）：
// { phone, login_account, password, uid, nickname, at, rt, ck,
//   token, access_token, refresh_token, cookie, xhx_token,
//   session_id, device_id, expires_at, points, user_id, account:{...} }
//
// 数据来源：
//   plugin-auth.json     → 凭据（access / refresh / expires / accountId / phone / uid）
//   logins.json          → 卡片名、plan、on 状态
// 两者都只在本地读取，不做任何网络请求。

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { decodeJwtClaims, jwtExpiryMs, stripBearer } from "./accounts.mjs"
import { PROVIDER_ID, fromAuth, maskPhone } from "./auth.mjs"
import { importDetails, magpieHome } from "./state.mjs"

function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return fallback
  }
}

/**
 * 读出 magpie 里所有 raccoon 账号（含已被标记失效的）。
 *
 * magpie 的多账号存储形如：
 *   { "raccoon": {...}, "raccoon#bj468q": {...}, "raccoon#jkrre1": {...} }
 * 第一个账号用裸 id，其余带 `#` + 6 位随机后缀，所以必须按前缀遍历。
 */
export function readRaccoonAccounts(dir) {
  const home = dir || magpieHome()
  const authFile = readJson(join(home, "plugin-auth.json"), {})
  const logins = readJson(join(home, "logins.json"), [])

  // 收集所有以 raccoon 开头的键（raccoon / raccoon#xxxxxx）
  const details = importDetails(home)

  const keys = Object.keys(authFile || {}).filter(
    (k) => k === PROVIDER_ID || k.startsWith(`${PROVIDER_ID}#`),
  )

  // logins.json 里 raccoon 的条目，按 accountId 建索引
  const byAccount = new Map()
  const list = Array.isArray(logins) ? logins : []
  for (const item of list) {
    if (!item || typeof item !== "object") continue
    if (String(item.home ?? "") !== PROVIDER_ID && String(item.agent ?? "") !== `plugin:${PROVIDER_ID}`) continue
    const user = String(item.user ?? "")
    if (!user) continue
    byAccount.set(user, item)
  }

  const out = []
  for (const key of keys) {
    const auth = authFile[key]
    if (!auth || typeof auth !== "object") continue
    const accountId = String(auth?.accountId ?? "")
    const item = byAccount.get(accountId)
    const a = fromAuth(auth)
    if (!a) continue
    a._meta = {
      slot: key,
      accountId,
      on: item?.on !== false,
      plan: String(item?.plan ?? ""),
      lapsed: String(item?.lapsed ?? ""),
      name: String(item?.user ?? accountId),
    }
    // 卡片名里能还原出掩码手机号
    if (!a.phone && auth?.phone) a.phone = String(auth.phone)
    // 用导入时留下的明细补全真实号码/区号/密码
    const det = details.get(accountId ? "acc:" + accountId : "") || (a.uid ? details.get("uid:" + a.uid) : null)
    if (det) {
      if (det.phoneRaw) a.phoneRaw = String(det.phoneRaw)
      if (det.area) a.area = String(det.area)
      if (det.password) a.password = String(det.password)
      if (Number.isFinite(det.points)) a.points = det.points
    }
    if (!a.nickname && accountId && !/^Raccoon-/.test(accountId)) a.nickname = accountId
    out.push(a)
  }
  return out
}

// ---------------------------------------------------------------------------
// 两种导出格式
// ---------------------------------------------------------------------------

/** 格式 A：精简列表。 */
export function toFormatA(accounts) {
  return (accounts || []).map((a) => {
    const claims = decodeJwtClaims(a.access) || {}
    const exp = a.expiresMs || jwtExpiryMs(a.access)
    // magpie 只存掩码，真实号码尽力还原
    const phone = recoverPhone(a)
    const area = a.area || inferArea(phone, a._meta?.accountId)
    const item = {
      区号: area,
      账号: phone,
    }
    if (a.password) item.密码 = a.password
    if (Number.isFinite(a.points)) item.积分 = a.points
    if (exp) item.有效期 = new Date(exp).toISOString().replace(/\.\d{3}Z$/, "Z")
    item.tk = stripBearer(a.access)
    // 备注：方便人看
    if (a._meta?.plan) item._plan = a._meta.plan
    // 格式 A 没有 uid 字段，但导出时留一份便于核对（下划线字段导入时会被忽略）
    if (a.uid) item._uid = a.uid
    else if (claims.sub) item._uid = String(claims.sub)
    // 掩码另有留存，便于人工核对
    if (/[*]/.test(phone)) item._掩码 = phone
    return item
  })
}

/**
 * 尽可能还原完整手机号。
 *
 * magpie 只保存掩码（`9473****2915`），如果本地记录里带了 phoneRaw 就用它，
 * 否则只能给出掩码。导出会带上 `_掩码` 让人能核对。
 *
 * 掩码是 magpie 写进 plugin-auth.json 的，JWT 里只有 `sub`（pu-… 这种 id），
 * 不含手机号，所以本地确实无从还原 —— 不是解析的问题。
 * 想要真实号码，导入时给的 `账号` 会被记进 raccoon-import-state.json，
 * 导出时就能补回全号。
 */
function recoverPhone(a) {
  const raw = String(a?.phoneRaw ?? "").replace(/\s+/g, "")
  if (raw && /^\d{6,}$/.test(raw)) return raw
  const p = String(a?.phone ?? "").replace(/\s+/g, "")
  return p
}

/**
 * 按号码形态猜区号。
 *
 * 要同时处理真号和掩码：
 *   13800138001   → 11 位、1 开头        → +86
 *   172****9940   → 掩码，去掉 * 后 10 位 → +86（前 3 + 后 4，中间 4 位被藏）
 *   00000000      → 8 位、非 6 开头       → +852
 *   66123456      → 8 位、6 开头          → +853
 */
function inferArea(phone, accountId) {
  const s = String(phone ?? "")
  const digits = s.replace(/\D/g, "")
  // 大陆：真号 11 位；掩码 11 位（前 3 + 4 个 * + 后 4）
  if (digits.length === 11 && digits.startsWith("1")) return "+86"
  if (/^\d{3}\*+\d{4}$/.test(s)) return "+86"
  // 港澳：8 位
  if (digits.length === 8 && /^[2-9]/.test(digits)) return "+852"
  if (digits.length === 8 && /^6/.test(digits)) return "+853"
  if (accountId && /^\+/.test(String(accountId))) return String(accountId)
  return ""
}

/** 格式 B：完整账号包（单个对象）。 */
export function toFormatB(a) {
  if (!a) return null
  const access = stripBearer(a.access)
  const refresh = stripBearer(a.refresh)
  const claims = decodeJwtClaims(access) || {}
  const exp = a.expiresMs || jwtExpiryMs(access)
  const uid = a.uid || String(claims.sub ?? "")
  const masked = maskPhone(a.phone, a.area) || String(a.phone ?? "")
  const sid = a.sessionId || String(claims.sid ?? "")
  const points = Number.isFinite(a.points) ? a.points : undefined

  const ck = a.cookie || `xhx_token=${access}`

  const core = {
    phone: a.phone || "",
    login_account: a.phone || "",
    password: a.password || "",
    password_status: a.password ? "set" : "",
    uid,
    nickname: a.nickname || masked || "",
    at: access,
    rt: refresh,
    ck,
    token: access,
    access_token: access,
    refresh_token: refresh,
    cookie: ck,
    xhx_token: access,
    session_id: sid,
    device_id: a.deviceId || "",
    office_identity: "",
    office_org_name: "",
    office_org_role: "",
    register_time: "",
    login_at: new Date().toISOString().slice(0, 19),
    expires_at: exp ? Math.floor(exp / 1000) : 0,
    points: points === undefined ? {} : {
      available_points: points,
      daily_points: 0,
      monthly_points: 0,
      reward_points: 0,
      topup_points: 0,
      enterprise_topup_points: 0,
      total_chargeable_points: points,
      enterprise_reserved: false,
      topup_frozen: false,
      owner_type: "users",
      owner_id: 0,
    },
    user_info: {},
    login_response: {},
    source: "magpie-export",
    extra: {},
    user_id: uid,
    userId: uid,
  }
  // account 是同一份字段的子集（协议端导出就这么嵌的）
  core.account = {
    phone: core.phone,
    login_account: core.login_account,
    password: core.password,
    password_status: core.password_status,
    uid: core.uid,
    user_id: core.user_id,
    nickname: core.nickname,
    at: core.at,
    rt: core.rt,
    ck: core.ck,
    token: core.token,
  }
  return core
}

/** 批量导出格式 B（数组）。 */
export function toFormatBList(accounts) {
  return (accounts || []).map(toFormatB).filter(Boolean)
}

/** 导出为 JSON 文本。 */
export function serialize(value) {
  return JSON.stringify(value, null, 2)
}

/** 默认导出文件名。 */
export function defaultExportName(fmt) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
  return fmt === "b"
    ? `raccoon-accounts-full-${stamp}.json`
    : `raccoon-accounts-${stamp}.json`
}
