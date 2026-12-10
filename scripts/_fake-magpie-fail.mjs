#!/usr/bin/env node
// 假的「总是失败」magpie CLI，验证失败时不写去重记录。
//
// 两种情况都要能模拟：
//   1. 读菜单（输入 999）—— 照常返回菜单，让 methodIndex 拿到编号
//   2. 真登录（输入编号+账号）—— 失败
import { readFileSync } from "node:fs"

let input = ""
try {
  input = readFileSync(0, "utf8")
} catch {}

const first = input.split(/\r?\n/).find((x) => x.trim() !== "")

if (first !== "4") {
  // 菜单：让插件能找到「批量导入」这一项
  process.stdout.write(
    [
      "? Sign in to raccoon:",
      "  1. Browser (opens a page)",
      "  2. Paste a token",
      "  3. Device code",
      "  4. 批量导入：粘贴账号 JSON（区号/账号/tk 或完整账号包）",
      "",
    ].join("\n"),
  )
  process.exit(0)
}

process.stdout.write("magpie: the vendor refused the sign-in\n")
process.exit(1)
