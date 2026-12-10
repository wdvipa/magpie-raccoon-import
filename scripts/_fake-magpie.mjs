#!/usr/bin/env node
// 假的 magpie CLI，只用来验证 lib/server.mjs 的导入路径。
// 行为照着真 magpie 来：plugin login raccoon 打印菜单，读到方法号+JSON 就回报成功。
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"

const argv = process.argv.slice(2)
const LOG = process.env.FAKE_MAGPIE_LOG || join(process.cwd(), "fake-magpie.log")

function log(line) {
  const prev = existsSync(LOG) ? readFileSync(LOG, "utf8") : ""
  writeFileSync(LOG, prev + line + "\n", "utf8")
}

/** 从 JWT 的 payload 里取 sub，与真实账号身份一致。 */
function jwtSub(token) {
  const parts = String(token || "").split(".")
  if (parts.length < 2) return ""
  try {
    const p = parts[1].replace(/-/g, "+").replace(/_/g, "/")
    const pad = p + "=".repeat((4 - (p.length % 4)) % 4)
    const claims = JSON.parse(Buffer.from(pad, "base64").toString("utf8"))
    return typeof claims?.sub === "string" ? claims.sub : ""
  } catch {
    return ""
  }
}

if (argv[0] === "plugin" && argv[1] === "login") {
  const provider = argv[2]
  // 读 stdin：可能一次给全部
  let input = ""
  try {
    input = readFileSync(0, "utf8")
  } catch {}

  const lines = input.split(/\r?\n/).filter((x) => x.trim() !== "")

  if (!lines.length || lines[0].trim() !== "4") {
    // 没给方法号：打印菜单
    process.stdout.write(
      [
        `? Sign in to ${provider}:`,
        "  1. Browser (opens a page)",
        "  2. Paste a token",
        "  3. Device code",
        "  4. 批量导入：粘贴账号 JSON（区号/账号/tk 或完整账号包）",
        "",
      ].join("\n"),
    )
    process.exit(0)
  }

  // 拿到方法号：第二个参数就是账号 JSON
  const payload = lines.slice(1).join("\n")
  let obj
  try {
    obj = JSON.parse(payload)
  } catch {
    process.stdout.write("magpie: 这段内容里没有可用账号\n")
    process.exit(1)
  }
  const name = obj.account || obj.phone || obj["账号"] || "?"
  log(`imported ${name}`)

  // 像真 magpie 一样把账号落进 plugin-auth.json。
  // /api/import 的去重现在会核对 magpie 里到底有没有这个账号，
  // 只往日志里写不够 —— 那样第二次导入会被判成「记录里有、magpie 里没有」，
  // 结果重新导一遍，测试就测不出真实行为了。
  const dir = process.env.FAKE_MAGPIE_DIR
  if (dir) {
    const authPath = join(dir, "plugin-auth.json")
    let auth = {}
    try {
      auth = JSON.parse(readFileSync(authPath, "utf8"))
    } catch {}
    // uid 要与 /api/import 的 keyOf 对得上：优先取 JWT 的 sub，
    // 那也是真 magpie 认的账号身份。
    const tok = obj.tk || obj.at || obj.access_token || ""
    const uid = obj.uid || jwtSub(tok) || "pu-fake-" + name
    const keys = Object.keys(auth).filter((k) => k === provider || k.startsWith(provider + "#"))
    const slot = keys.length ? `${provider}#${name}` : provider
    auth[slot] = {
      type: "oauth",
      access: tok,
      refresh: obj.rt || "",
      accountId: obj.accountId || `Raccoon-${uid}`,
      uid,
      phone: name,
      onboardingSettled: true,
    }
    writeFileSync(authPath, JSON.stringify(auth, null, 2), "utf8")
  }

  process.stdout.write(`✓ signed in to ${provider} as ${name}\n`)
  process.exit(0)
}

process.stdout.write(`fake magpie: unsupported ${argv.join(" ")}\n`)
process.exit(1)
