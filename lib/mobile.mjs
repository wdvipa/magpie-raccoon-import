// 移动端登录奖励（手机奖励）：POST /api/web/mobile/v1/login/points/grant
//
// 网页端 bundle 里的 grantLoginPoints()：
//   POST `${base}/api/web/mobile/v1/login/points/grant`
//   headers: X-Client-Platform: app-<android|ios>, X-Client-Version: v<版本>
// 返回 data: { granted, popup: { source:"mobile_login", display_name:"移动端登录奖励",
//                              points, expire_at } }
//
// 实测：同一账号只有第一次（或每个奖励周期第一次）能拿到，之后 granted=false。
// 平台/版本要与奖励匹配：app-android + v1.1.3 拿到 3000；换 app-ios 或 v1.3.0 都是 false。

import { _internal as claimInternal } from "./claim.mjs"

const MAIN_ORIGIN = process.env.RACCOON_MAIN_SITE_URL || "https://xiaohuanxiong.com"

/** 默认用 App（Android 1.1.3）的身份头，和 APK 里的写法一致。 */
export const DEFAULT_PLATFORM = "app-android"
export const DEFAULT_VERSION = "v1.1.3"

function stripBearer(t) {
  return String(t ?? "").replace(/^Bearer\s+/i, "").trim()
}

/**
 * 领取移动端登录奖励。
 *
 * @param {string} access 账号 access token（JWT）
 * @param {{platform?:string, version?:string, proxy?:string}} [o]
 * @returns {Promise<{granted:boolean, points:number, expireAt:string, displayName:string, source:string}>}
 */
export async function grantMobileLoginPoints(access, o = {}) {
  const token = stripBearer(access)
  if (!token) throw new Error("缺少 access token")
  const platform = String(o.platform || DEFAULT_PLATFORM)
  const version = String(o.version || DEFAULT_VERSION).replace(/^v?/i, "v")

  const payload = await claimInternal.fetchJson(`${MAIN_ORIGIN}/api/web/mobile/v1/login/points/grant`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "X-Client-Platform": platform,
      "X-Client-Version": version,
      Origin: MAIN_ORIGIN,
    },
    proxy: o.proxy,
    timeoutMs: 30000,
  })

  const d = payload?.data ?? payload ?? {}
  const popup = d?.popup || {}
  return {
    granted: Boolean(d?.granted),
    points: Math.floor(Number(popup?.points) || 0),
    expireAt: String(popup?.expire_at || ""),
    displayName: String(popup?.display_name || ""),
    source: String(popup?.source || ""),
  }
}
