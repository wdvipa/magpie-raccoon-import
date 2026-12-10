// 通过 magpie 的 CLI 真正把账号交给 magpie。
//
// 为什么必须走 CLI —— 读 magpie 源码确认的：
//
//   internal/plugin/providers.go:1836  func Import(ctx, provider, auth)
//     └─ Call(ctx, "import", ...)      → 插件的 host 进程
//          └─ internal/plugin/host.js:4463  async import(p)
//               ├─ setAuth(key, auth)   写 plugin-auth.json
//               └─ settle(provider, key) 登记到 logins.json（账号列表在这里）
//
// 也就是说「账号出现在列表里」这件事只有 magpie 的 host 能做。
// 页面服务是独立进程，没有和 magpie 的 RPC 通道，自己往 plugin-auth.json
// 写文件是错的：settle 没跑，logins.json 不会多一条，页面就看不到账号，
// 而本地去重记录已经写进去了，于是再导入就报「账号已存在」。
//
// 唯一可用的正门就是 `magpie plugin login raccoon`（GUI 里点登录也是它），
// 所以这里 fork 那个 CLI，和 scripts/import.mjs 同一套做法。

import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** magpie 的可执行文件：环境变量 > 常见安装位置 > PATH。 */
export function magpieBin() {
  const set = process.env.MAGPIE_CLI
  if (set) return set
  const cands = [
    process.env.MAGPIE_EXE,
    "D:\\magpie\\magpie.exe",
    join(process.env.LOCALAPPDATA || "", "Programs", "magpie", "magpie.exe"),
    join(homedir(), "Downloads", "magpie.exe"),
    join(homedir(), "Downloads", "magpie.cmd"),
    "/Applications/magpie.app/Contents/MacOS/magpie",
    "/usr/local/bin/magpie",
    "/opt/homebrew/bin/magpie",
  ].filter(Boolean)
  for (const p of cands) {
    try {
      if (p && existsSync(p)) return p
    } catch {}
  }
  return "magpie"
}

export function runMagpie(args, input, timeoutMs = 60000) {
  const bin = magpieBin()
  const win = process.platform === "win32"
  const isCmd = /\.(cmd|bat)$/i.test(bin)
  const isJs = /\.(mjs|cjs|js)$/i.test(bin)

  const opts = {
    input,
    encoding: "utf8",
    timeout: timeoutMs,
    env: {
      ...process.env,
      // 中文菜单要以 UTF-8 读，否则方法名匹配不到
      LANG: process.env.LANG || "en_US.UTF-8",
      LC_ALL: process.env.LC_ALL || "en_US.UTF-8",
    },
  }

  // .mjs/.js：直接用当前 node 跑（测试替身、以及使用者自己写的包装脚本）。
  // 不要走 cmd /c：路径含中文时 cmd 会解析失败。
  if (isJs) {
    const r = spawnSync(process.execPath, [bin, ...args], opts)
    return { code: r.status ?? -1, out: (r.stdout || "") + (r.stderr || ""), err: r.error }
  }

  const r = win && isCmd
    ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", bin, ...args], opts)
    : spawnSync(bin, args, opts)
  return {
    code: r.status ?? -1,
    out: (r.stdout || "") + (r.stderr || ""),
    err: r.error,
  }
}

// 菜单是中文，也可能被本地化成英文，两种都认
const METHOD_HINT = /批量导入|Batch\s*import|import\s*accounts?\s*JSON/i

/**
 * 问一次菜单，拿到「批量导入」那一项的方法编号。
 *
 * 给个不可能的输入（999）让它把菜单打出来就退出，不会真的登录。
 */
export function methodIndex(provider) {
  const { out, err } = runMagpie(["plugin", "login", provider], "999\n", 30000)
  if (err) return -1
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\.\s*(.+)$/)
    if (m && METHOD_HINT.test(m[2])) return Number(m[1])
  }
  // 输出被截断/乱码时退一步：导入方法总排在最后
  const nums = [...out.matchAll(/^\s*(\d+)\.\s/gm)].map((m) => Number(m[1]))
  if (nums.length) return Math.max(...nums)
  return -1
}

/**
 * 把一条账号交给 magpie。
 *
 * magpie 一次登录只收一个账号，所以逐个喂。
 * 成功返回 { ok: true }，失败返回 { ok: false, note }。
 */
export function loginOne(provider, index, account) {
  // 只交凭据，别把本地的 _meta 之类塞进去
  const one = JSON.stringify(account.raw ?? account)
  const { code, out, err } = runMagpie(
    ["plugin", "login", provider],
    `${index}\n${one}\n`,
  )
  if (err) return { ok: false, note: err.message || String(err) }
  if (code === 0) return { ok: true, out }
  const why = (out.split(/\r?\n/).filter(Boolean).pop() || "没有输出")
    .replace(/^magpie:\s*/, "")
    .trim()
  return { ok: false, note: why || `退出码 ${code}` }
}

export const _internal = { METHOD_HINT }
