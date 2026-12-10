// 把归一化账号转成 magpie 的 auth 记录，以及从 auth 记录反推回账号。
//
// magpie 的 plugin-auth.json 里，一个 oauth 账号长这样：
// {
//   "type": "oauth",
//   "access": "<access_token>",
//   "refresh": "<refresh_token>",
//   "expires": 1800000000000,
//   "accountId": "Raccoon-pu-01a2bc34-...",   // 或 nickname
//   "phone": "171****5145",
//   "cardName": "171****5145",
//   "uid": "pu-01a2bc34-...",
//   "onboardingSettled": true
// }
//
// 而 logins.json 里的一条是：
// {
//   "id": "<16hex>",
//   "agent": "plugin:raccoon",
//   "user": "Raccoon-pu-...",      // 与 accountId 对应
//   "plan": "Free",
//   "on": true,
//   "auth": null,                   // oauth 账号这里是 null，凭据在 plugin-auth.json
//   "home": "raccoon",
//   "lapsed": "..."
// }
//
// 注意：magpie 没有写入账号的 HTTP API，唯一入口是 `magpie plugin login <provider>`。
// 所以本插件提供的「导入账号」是一个 OAuth method，由 magpie 自己在登录流程里
// 调 authorize()/callback()，再写入它自己的存储。下面的 toAuth() 就是 callback()
// 返回给 magpie 的对象。

import { decodeJwtClaims, jwtExpiryMs, nameOf, stripBearer } from "./accounts.mjs"

export const PROVIDER_ID = "raccoon"
export const PROVIDER_NAME = "商汤小浣熊"

const MAIN_ORIGIN = () => (process.env.RACCOON_MAIN_SITE_URL || "https://xiaohuanxiong.com").replace(/\/+$/, "")

/**
 * 用 token 读一次账号自己的手机号（GET /api/web/auth/v1/user_info）。
 *
 * 为什么需要：JWT 只给了 `pu-...` 这样的 id，卡片名默认就是它。
 * 社区插件在续期时会补这一步，但导入的账号在续期之前一直显示 id，很难认。
 * 这里导入时就读一次，读不到就退回掩码/uid，不阻塞导入。
 */
export async function readPhoneOf(access, timeoutMs = 12000) {
  const token = stripBearer(access)
  if (!token) return ""
  try {
    const res = await fetch(`${MAIN_ORIGIN()}/api/web/auth/v1/user_info`, {
      headers: {
        Accept: "application/json",
        "Accept-Language": "zh-Hans",
        Authorization: "Bearer " + token,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return ""
    const body = await res.json().catch(() => null)
    // 社区站的信封：{code:0, data:{phone}} 或直接 {phone}
    const data = body?.data ?? body
    const phone = String(data?.phone ?? "").trim()
    return phone
  } catch {
    return ""
  }
}

/** 掩码手机号，作为 magpie 卡片名。 */
export function maskPhone(phone, area) {
  const d = String(phone ?? "").replace(/\D/g, "")
  if (d.length >= 11) return `${d.slice(0, 3)}****${d.slice(-4)}`
  if (d.length >= 7) return `${d.slice(0, d.length - 4)}****${d.slice(-4)}`
  return d
}

/**
 * accountId：magpie 用它做主键（用户改名、代理、模型选择、网关 key 列表都挂在它上面）。
 * 与社区插件一致：昵称优先，否则 Raccoon-<uid>，否则固定名。
 */
export function accountIdOf(a) {
  if (!a) return PROVIDER_NAME
  const nick = String(a.nickname ?? "").trim()
  if (nick && !/^\+?\d+$/.test(nick)) return nick
  if (a.uid) return `Raccoon-${a.uid}`
  const masked = maskPhone(a.phone, a.area)
  if (masked) return masked
  return PROVIDER_NAME
}

/**
 * 归一化账号 → magpie 的 oauth auth 对象（callback 的返回值）。
 *
 * 只返回社区插件用到的字段：type / access / refresh / expires / accountId
 * / uid / phone / cardName / onboardingSettled。
 * 多出来的自定义字段（phoneRaw / area / password）会被 magpie 的
 * 严格校验当成脏数据，所以放在 extra 里由调用方决定是否保留在本地记录里。
 */
export function toAuth(a) {
  if (!a || !stripBearer(a.access)) {
    throw new Error("账号缺少 access token，无法导入")
  }
  const access = stripBearer(a.access)
  const expires = a.expiresMs || jwtExpiryMs(access)
  const cardName = maskPhone(a.phone, a.area)
  const accountId = accountIdOf(a)

  const auth = {
    // magpie 的登录回调约定：成功返回 type === "success"
    type: "success",
    access,
    refresh: stripBearer(a.refresh) || "",
    expires,
    accountId,
  }

  if (a.uid) auth.uid = a.uid
  if (cardName) {
    auth.phone = cardName
    auth.cardName = cardName
  } else if (a.phone) {
    auth.phone = a.phone
    auth.cardName = a.phone
  }
  // 桌面对接的首次奖励只领一次
  auth.onboardingSettled = true

  return auth
}

/**
 * 账号里那些不写进 magpie auth、但本地记录要保留的字段。
 * 导出时能借此还原完整手机号与区号。
 */
export function extraOf(a) {
  if (!a) return {}
  const out = {}
  if (a.phone) out.phoneRaw = a.phone
  if (a.area) out.area = a.area
  if (a.password) out.password = a.password
  return out
}

/**
 * 从 accountId 里抠出 uid。
 *
 * 老账号（走社区插件自己的登录流程建出来的）在 plugin-auth.json 里
 * 没有 uid 字段，只有 accountId: "Raccoon-pu-01a2bc35-4541-...".
 * 导出时 uid 空着会让人以为坏了，这里补回来。
 */
function uidFromAccountId(accountId) {
  const m = /(pu-[0-9a-f-]{16,})/i.exec(String(accountId || ""))
  return m ? m[1] : ""
}

/**
 * magpie auth 对象 → 归一化账号（导出用）。
 * magpie 只存了掩码手机号，所以完整号码取 phoneRaw，没有就退回掩码。
 */
export function fromAuth(auth, extra = {}) {
  if (!auth || typeof auth !== "object") return null
  const access = stripBearer(auth.access)
  if (!access) return null

  const phone = String(auth.phoneRaw ?? "").replace(/\s+/g, "")
    || String(extra.phoneRaw ?? "").replace(/\s+/g, "")
    || String(auth.phone ?? extra.phone ?? "")
  const area = String(auth.area ?? extra.area ?? "")
  // uid 优先取显式字段，其次从 accountId 还原，最后退到 JWT 的 sub
  const uid = String(auth.uid ?? extra.uid ?? "")
    || uidFromAccountId(auth.accountId ?? extra.accountId)
    || String(decodeJwtClaims(access)?.sub ?? "")

  return {
    phone,
    area,
    password: String(auth.password ?? extra.password ?? ""),
    access,
    refresh: stripBearer(auth.refresh),
    expiresMs: Number(auth.expires) || jwtExpiryMs(access),
    uid,
    nickname: "",
    points: undefined,
    sessionId: "",
    deviceId: "",
    cookie: "",
    raw: auth,
  }
}
