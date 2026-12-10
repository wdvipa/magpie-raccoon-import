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
  process.stdout.write(`✓ signed in to ${provider} as ${name}\n`)
  process.exit(0)
}

process.stdout.write(`fake magpie: unsupported ${argv.join(" ")}\n`)
process.exit(1)
