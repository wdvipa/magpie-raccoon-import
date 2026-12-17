// 每日积分领取（签到）。
//
// 背景 —— 小浣熊从 2026-12-09 起把每日积分改成了「手动领取 + 阿里云验证码」，
// 原社区插件因此只能提示「请在 App 里签到」。本模块把那条链路补上。
//
// 完整协议（逆向 + 实测确认）：
//
//   POST /api/web/points/v2/daily-claim/prepare
//        Authorization: Bearer <JWT>
//        → { claim_token, business_date, points }
//        注意：prepare **不需要**验证码，先拿 claim_token。
//
//   POST /api/web/points/v2/daily-claim
//        { claim_token, captcha_param }
//        → { status: "claimed", granted_points, available_points, ... }
//
//   captcha_param 的形态（踩过的坑）：
//     ✗ 对象          → 400 request_body_error
//     ✗ {certifyId}   → 400 request_body_error
//     ✗ {x:1}         → 400 request_body_error
//     ✓ JSON 字符串   "{\"sceneId\":…,\"certifyId\":…,\"deviceToken\":…,\"data\":…}"
//   服务端对这个字符串做严格 schema 校验（四个字段齐全），并对 certifyId
//   真验证（假的会被拒）。所以必须先真的跑一遍阿里云验证码。
//
// 验证码怎么来 —— 三级回退（见 captcha.mjs）：
//   1. 本机有求解器（iv8oss / Python）→ 纯协议生成
//   2. 有 Chrome/Edge → 用浏览器跑一遍页面，从网络层截 token
//   3. 都没有 → 明确告诉使用者去领，不假装成功
//
// 领取成功后积分立刻到账，且 status 变 claimed，重复调用会被服务端挡。

import { solveCaptcha } from "./captcha.mjs"

const MAIN_ORIGIN = process.env.RACCOON_MAIN_SITE_URL || "https://xiaohuanxiong.com"

/** 北京时间的日期键 YYYY-MM-DD（服务端按北京日切）。 */
export function beijingDateKey(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10)
}

/**
 * 读设置里的领取状态。
 *
 * setting_info 的 daily_point_claim 是客户端 1.3.0 打开领取弹窗的依据：
 *   enabled: true, status: "claimable" | "claimed", points
 */
export async function readClaimState(access, { timeoutMs = 20000, proxy } = {}) {
  const res = await fetchJson(`${MAIN_ORIGIN}/api/web/office/v3/setting_info`, {
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + stripBearer(access),
      "X-Raccoon-Language": "zh",
    },
    timeoutMs,
    proxy,
  })
  const c = res?.data?.daily_point_claim ?? res?.daily_point_claim
  if (!c || typeof c !== "object" || c.enabled !== true) {
    return { enabled: false, status: "", points: 0 }
  }
  return {
    enabled: true,
    status: c.status === "claimable" || c.status === "claimed" ? c.status : "",
    points: Math.floor(Number(c.points) || 0),
  }
}

/** POST prepare，拿 claim_token。不需要验证码。 */
export async function prepareClaim(access, { timeoutMs = 20000, proxy } = {}) {
  const res = await fetchJson(`${MAIN_ORIGIN}/api/web/points/v2/daily-claim/prepare`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + stripBearer(access),
      "Content-Type": "application/json",
      "X-Raccoon-Language": "zh",
    },
    body: "{}",
    timeoutMs,
    proxy,
  })
  const d = res?.data ?? res
  const token = String(d?.claim_token ?? "")
  if (!token) {
    throw new Error("prepare 没有返回 claim_token：" + JSON.stringify(res).slice(0, 200))
  }
  return {
    claimToken: token,
    businessDate: String(d?.business_date ?? ""),
    points: Math.floor(Number(d?.points) || 0),
  }
}

/**
 * 提交领取。
 *
 * captchaParam 必须是**字符串**（见文件头的说明），传对象会被 400。
 */
export async function submitClaim(access, claimToken, captchaParam, { timeoutMs = 30000, proxy } = {}) {
  const res = await fetchJson(`${MAIN_ORIGIN}/api/web/points/v2/daily-claim`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + stripBearer(access),
      "Content-Type": "application/json",
      "X-Raccoon-Language": "zh",
    },
    body: JSON.stringify({
      claim_token: claimToken,
      captcha_param: typeof captchaParam === "string" ? captchaParam : JSON.stringify(captchaParam),
    }),
    timeoutMs,
    proxy,
  })
  const d = res?.data ?? res
  return {
    status: String(d?.status ?? ""),
    granted: Math.floor(Number(d?.granted_points) || 0),
    available: Math.floor(Number(d?.available_points) || 0),
    businessDate: String(d?.business_date ?? ""),
    grantedAt: String(d?.granted_at ?? ""),
    expireAt: String(d?.expire_at ?? ""),
  }
}

/**
 * 完整的「签到」：读状态 → prepare → 解验证码 → 提交。
 *
 * 返回值用社区插件的 outcome 词汇，好让上层替换掉原来的 performCheckIn：
 *   claimed    领到了（credit = 本次到账积分）
 *   done       今天已经领过
 *   captcha    需要人工验证（本机没有可用的求解途径）
 *   failed     出错
 */
export async function dailyClaim(access, opts = {}) {
  const { proxy, onProgress = () => {} } = opts

  // 1. 先看今天是不是已经领过，省掉验证码
  let state
  try {
    state = await readClaimState(access, { proxy })
  } catch (e) {
    return { outcome: "failed", message: `读不到领取状态：${e?.message || e}` }
  }

  if (state.enabled && state.status === "claimed") {
    return { outcome: "done", message: "今日每日积分已领取" }
  }
  // 账号没有「手动领取」这一套（老账号 / 其它套餐），交给原来的账单逻辑
  if (!state.enabled) {
    return { outcome: "skip", message: "这个账号没有每日积分领取" }
  }

  // 2. prepare
  let prep
  try {
    prep = await prepareClaim(access, { proxy })
  } catch (e) {
    return { outcome: "failed", message: `领取准备失败：${e?.message || e}` }
  }
  onProgress({ step: "prepare", points: prep.points })

  // 3. 解验证码 + 提交
  //
  // ★ 必须「一次只试一个来源，失败了换下一个」。
  //
  //   原因：验证码 token 是**一次性的** —— 同一个 certifyId 提交过一次就被消费，
  //   再提交同一个只会拿到 captcha_invalid（实测，连原本能过的 iv8oss token
  //   重放也会被拒）。所以不能"先随便生成一个，失败了再重试同一个"。
  //
  //   solveCaptcha 内部会逐个来源调这里的 verify，只有拿到 captcha_invalid
  //   才换下一个；其它结果（比如服务端说"今天已领"）直接判定这一份可用。
  let captcha
  try {
    captcha = await solveCaptcha({ proxy, onProgress, verify: async (token) => {
      // 由 solveCaptcha 内部在"换下一个来源之前"回调我们做真实提交，
      // 这样第一个能过服务端校验的来源就会被采用。
      const r = await submitClaim(access, prep.claimToken, token, { proxy })
      return r
    } })
  } catch (e) {
    // ★ captchaPassed = 验证码这一关已经过了，只是服务端说今天已领过
    //   （并发提交 / 重复调用都会走到这里）
    if (e?.captchaPassed) {
      if (/已领取|already|claimed/i.test(String(e.message))) {
        return { outcome: "done", message: "今日每日积分已领取" }
      }
      return { outcome: "failed", message: `领取失败：${e.message}` }
    }
    return {
      outcome: "captcha",
      message:
        `今日 ${prep.points || state.points} 积分待领取，但本机没能自动完成验证码：${e?.message || e}。` +
        "可以在小浣熊网页版「资源用量 › 积分明细 › 每日积分领取」手动领。",
    }
  }
  onProgress({ step: "captcha", via: captcha.via })

  // 4. solveCaptcha 已经帮我们提交过了（见上面的 verify 回调）
  const r = captcha.result
  if (r && r.status === "claimed") {
    return {
      outcome: "claimed",
      credit: r.granted || prep.points,
      message:
        `每日积分 +${r.granted || prep.points}` +
        (r.available ? `（余额 ${r.available}）` : "") +
        `，验证码来源：${captcha.via}`,
    }
  }
  // 已经领过（并发/重复提交）
  if (/已领取|already|claimed/i.test(String(r?.status || ""))) {
    return { outcome: "done", message: "今日每日积分已领取" }
  }
  return { outcome: "failed", message: `领取返回了意外状态：${r?.status || "(空)"}` }
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

export function stripBearer(t) {
  return String(t ?? "").replace(/^Bearer\s+/i, "").trim()
}

/**
 * 带超时和代理的 fetch，返回解析后的 JSON。
 *
 * 代理：Node 18+ 的 fetch 不认 HTTP_PROXY 环境变量，也不支持给单次请求
 * 指定代理，所以带代理时走 undici 的 ProxyAgent（动态 import，没装就
 * 退回直连并提示）。
 */
async function fetchJson(url, { method = "GET", headers = {}, body, timeoutMs = 20000, proxy } = {}) {
  const opt = { method, headers, signal: AbortSignal.timeout(timeoutMs) }
  if (body !== undefined) opt.body = body

  let dispatcher = null
  if (proxy) {
    try {
      const { ProxyAgent } = await import("undici")
      dispatcher = new ProxyAgent(proxy)
      opt.dispatcher = dispatcher
    } catch {
      // 没装 undici 就直连；调用方能看到 UNAVAILABLE 之类的真实错误
    }
  }

  let res
  try {
    res = await fetch(url, opt)
  } finally {
    // ProxyAgent 用完要关，否则进程会挂着不退出
    if (dispatcher) setTimeout(() => dispatcher.close?.().catch?.(() => {}), 100).unref?.()
  }

  const text = await res.text()
  let payload = {}
  try {
    payload = JSON.parse(text) ?? {}
  } catch {}

  if (res.status === 401) {
    const err = new Error("登录态已过期")
    err.status = 401
    throw err
  }
  if (!res.ok) {
    const why = payload?.message || payload?.details || `HTTP ${res.status}`
    const err = new Error(why)
    err.status = res.status
    err.body = payload
    throw err
  }
  if (typeof payload?.code === "number" && payload.code !== 0) {
    const err = new Error(payload?.message || `code=${payload.code}`)
    err.code = payload.code
    err.body = payload
    throw err
  }
  return payload
}

export const _internal = { fetchJson }
