// 插件的 host 部分。
//
// magpie 给每个插件传 input.directory（= settings.Dir()，放 logins.json /
// plugin-auth.json 的那个目录）。页面本身是沙箱 iframe，发不出网络请求，
// 所以真正的 UI 在回环地址上跑，声明为 magpie.page.service。
//
// 返回值里带上 auth 方法（让 raccoon 的登录菜单多一项「批量导入」），
// 这样界面里点登录也能粘贴 JSON。

import { accountsFrom, keyOf, nameOf } from "./lib/accounts.mjs"
import { accountIdOf, readPhoneOf, toAuth } from "./lib/auth.mjs"
import { dailyClaim } from "./lib/claim.mjs"
import { readState, statePath, writeState } from "./lib/state.mjs"
import { serviceAddress, startService } from "./lib/server.mjs"
import { setSettingsDir } from "./lib/settings.mjs"

import { RaccoonAuthPlugin } from "./vendor/opencode-raccoon-auth.mjs"

const PROVIDER_ID = "raccoon"

export const IMPORT_LABEL = "批量导入：粘贴账号 JSON（区号/账号/tk 或完整账号包）"

const HINT_ZH = [
  "不用浏览器，也不用短信验证码。把账号 JSON 粘到下面的输入框，再点「登录」。",
  "（这个框在 magpie 里叫「验证码」，这里不是验证码。）",
  "",
  "支持两种格式：",
  '  A) 精简列表  [{"区号":"+852","账号":"51234567","密码":"...","积分":6000,"有效期":"2027-01-01T00:00:00Z","tk":"eyJ..."}]',
  '  B) 完整账号包 {"phone":"...","at":"...","rt":"...","ck":"...","points":{...}, ...}',
  "",
  "整份数组、单条对象、JSONL、以及 file:路径 都可以。",
  "magpie 一次登录只收一个账号，这里导入第一个新账号；",
  "批量与导出请用插件的「小浣熊设置」页面，或 node scripts/import.mjs 账号.json",
].join("\n")

function pickFirstFresh(accounts, state) {
  for (const a of accounts) {
    const k = keyOf(a)
    if (k && !state[k]) return a
  }
  return null
}

function importMethod(directory) {
  return {
    type: "oauth",
    label: IMPORT_LABEL,
    authorize: async () => ({
      url: "",
      method: "code",
      instructions: HINT_ZH,
      async callback(code) {
        const text = String(code ?? "").trim()
        if (!text) throw new Error("没有收到账号 JSON")

        let payload = text
        if (/^file:/i.test(text)) {
          const { readFileSync } = await import("node:fs")
          payload = readFileSync(text.replace(/^file:\s*/i, "").trim(), "utf8")
        }

        const parsed = accountsFrom(payload)
        if (!parsed.length) {
          throw new Error("这段内容里没有可用账号：至少需要一条含 tk / at / access_token 的记录。")
        }

        const state = readState(directory)
        const chosen = pickFirstFresh(parsed, state)
        if (!chosen) {
          throw new Error(
            `这 ${parsed.length} 个账号都导入过了。要重新导入，删掉 ${statePath(directory)} 再试。`,
          )
        }

        if (!chosen.phone) {
          const real = await readPhoneOf(chosen.access)
          if (real) chosen.phone = real
        }

        const auth = toAuth(chosen)
        const key = keyOf(chosen)
        const name = nameOf(chosen)

        state[key] = {
          at: new Date().toISOString(),
          name,
          phone: name,
          phoneRaw: chosen.phone || "",
          area: chosen.area || "",
          password: chosen.password || "",
          points: Number.isFinite(chosen.points) ? chosen.points : undefined,
          uid: chosen.uid || "",
          accountId: auth.accountId || "",
        }

        let rest = 0
        for (const a of parsed) {
          const k = keyOf(a)
          if (!k || k === key || state[k]) continue
          rest += 1
        }
        writeState(state, directory)

        return {
          ...auth,
          accountId: auth.accountId || accountIdOf(chosen),
          name,
          ...(rest
            ? {
                note:
                  `另有 ${rest} 个新账号未导入；用「小浣熊设置」页面或 ` +
                  `node scripts/import.mjs 账号.json`,
              }
            : {}),
        }
      },
    }),
  }
}

/**
 * 插件入口：既启动本地页面服务，也包装社区插件、追加导入方法。
 */
export default async function raccoonImportPlugin(input = {}, options = {}) {
  const dir = typeof input?.directory === "string" && input.directory
    ? input.directory
    : process.cwd()

  // 先记住 settings 目录：页面服务可能因为端口被占而起不来（远程部署常见），
  // 但签到求解同样要读这份 raccoon-settings.json（解码器地址 / token）。
  // 不设的话 solveCaptcha() 会退回 magpieHome()，在远程部署上读到空配置 →
  // 解码器返回「鉴权失败：缺少或错误的 token」。
  setSettingsDir(dir)

  // 页面服务：失败不影响登录方法。
  // await 是有意的：magpie 探测 magpie.page.service 时服务要已经在监听，
  // 否则它看到的就是 "the plugin's service isn't answering"。
  // 注意：端口被占时 startService 返回 null，但在后台守候接管，
  // 这时不能报「已就绪」—— 那会让日志骗人。
  try {
    const srv = await startService({ dir, options: options || {} })
    if (srv) {
      const { port } = serviceAddress()
      console.log(`[raccoon-import] 服务已就绪 127.0.0.1:${port}`)
    }
  } catch (e) {
    console.error(`[raccoon-import] 页面服务没起来: ${e?.message || e}`)
  }

  // 包装社区插件，拿到它的全部能力（转发 / 模型 / 积分 / 签到 / 续期）
  const hooks = await RaccoonAuthPlugin(input)

  hooks.auth ??= { provider: PROVIDER_ID }
  if (!Array.isArray(hooks.auth.methods)) hooks.auth.methods = []
  hooks.auth.methods.push(importMethod(dir))

  // 用本插件的签到替换社区插件的。
  //
  // 社区版只能提示「今日每日积分待领取，请到客户端手动领」，因为小浣熊
  // 从 2026-12-09 起把每日积分改成了「手动领取 + 阿里云验证码」，
  // 而它不跑验证码。这里补上完整链路（protocol 见 lib/claim.mjs）。
  hooks.auth.checkin = makeCheckin(hooks.auth.checkin, dir)

  return hooks
}

/**
 * 包一层签到：先走新的领取链路，接管不了时退回原实现。
 *
 * 什么时候退回：
 *   - 账号没有「每日领取」这一套（老账号 / 其它套餐）→ dailyClaim 给 skip
 *   - 领取过程中出现意料之外的错误
 *
 * 这样既补上了社区版缺的能力，又不会因为新链路出问题就把原本能用的
 * 账单式签到搞坏。
 */
function makeCheckin(original, dir) {
  return async function checkin(getAuth) {
    let auth
    try {
      auth = await getAuth()
    } catch (e) {
      return { outcome: "failed", message: e?.message || String(e) }
    }
    const access = String(auth?.access || "")
    if (!access) {
      return typeof original === "function"
        ? original(getAuth)
        : { outcome: "failed", message: "not signed in" }
    }

    try {
      const r = await dailyClaim(access, {
        proxy: process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || "",
      })
      if (r.outcome && r.outcome !== "skip") {
        // done / claimed / captcha / failed 都由新链路给结论
        return r
      }
      // skip：这个账号不走手动领取，交给原来的账单式判断
    } catch (e) {
      // 新链路自己出错，别把原功能拖下水
      console.error(`[raccoon-import] 新签到链路出错，退回社区实现: ${e?.message || e}`)
    }

    return typeof original === "function"
      ? original(getAuth)
      : { outcome: "failed", message: "没有可用的签到实现" }
  }
}

/** 具名导出，供 magpie 的 1.x 加载方式识别。 */
export const RaccoonImportPlugin = raccoonImportPlugin

export const _internal = { HINT_ZH, IMPORT_LABEL, pickFirstFresh }
