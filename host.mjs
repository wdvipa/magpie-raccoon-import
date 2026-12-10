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
import { readState, statePath, writeState } from "./lib/state.mjs"
import { serviceAddress, startService } from "./lib/server.mjs"

import { RaccoonAuthPlugin } from "./vendor/opencode-raccoon-auth.mjs"

const PROVIDER_ID = "raccoon"

export const IMPORT_LABEL = "批量导入：粘贴账号 JSON（区号/账号/tk 或完整账号包）"

const HINT_ZH = [
  "不用浏览器，也不用短信验证码。把账号 JSON 粘到下面的输入框，再点「登录」。",
  "（这个框在 magpie 里叫「验证码」，这里不是验证码。）",
  "",
  "支持两种格式：",
  '  A) 精简列表  [{"区号":"+852","账号":"00000000","密码":"...","积分":6000,"有效期":"2027-01-01T00:00:00Z","tk":"eyJ..."}]',
  '  B) 完整账号包 {"phone":"...","at":"...","rt":"...","ck":"...","points":{...}, ...}',
  "",
  "整份数组、单条对象、JSONL、以及 file:路径 都可以。",
  "magpie 一次登录只收一个账号，这里导入第一个新账号；",
  "批量与导出请用插件的「小浣熊导入/导出」页面，或 node scripts/import.mjs 账号.json",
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
                  `另有 ${rest} 个新账号未导入；用「小浣熊导入/导出」页面或 ` +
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

  return hooks
}

/** 具名导出，供 magpie 的 1.x 加载方式识别。 */
export const RaccoonImportPlugin = raccoonImportPlugin

export const _internal = { HINT_ZH, IMPORT_LABEL, pickFirstFresh }
