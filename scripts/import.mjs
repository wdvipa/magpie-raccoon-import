#!/usr/bin/env node
// 批量把账号导入 magpie。
//
//   node scripts/import.mjs 账号.json
//   node scripts/import.mjs 账号.json --dry-run     只看不导
//   node scripts/import.mjs --reset                 清空「已导入」记录
//   echo '<json>' | node scripts/import.mjs -         从 stdin 读
//
// 走的是 magpie 自己的 `plugin login raccoon` 菜单（和界面里点登录同一个入口），
// 所以账号落在 magpie 该在的地方，本脚本不碰任何状态文件。

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import { accountsFrom, keyOf, nameOf } from "../lib/accounts.mjs"
import { PROVIDER_ID } from "../lib/auth.mjs"
import { loginOne, magpieBin, methodIndex, runMagpie } from "../lib/cli.mjs"
import { markImported, readState, resetState, statePath, writeState } from "../lib/state.mjs"

function readInput(arg) {
  if (arg === "-" || (!arg && !process.stdin.isTTY)) {
    try {
      return readFileSync(0, "utf8")
    } catch {
      return ""
    }
  }
  if (!arg) return ""
  const p = resolve(arg)
  if (existsSync(p)) return readFileSync(p, "utf8")
  // 不是文件，当成内联 JSON
  return arg
}

function main() {
  const argv = process.argv.slice(2)

  if (argv.includes("--reset") || argv.includes("-r")) {
    const ok = resetState()
    console.log(ok ? `已清空导入记录：${statePath()}` : "清空失败")
    return ok ? 0 : 1
  }

  const dry = argv.includes("--dry-run") || argv.includes("-n")
  const file = argv.find((a) => !a.startsWith("-"))

  const text = readInput(file)
  if (!text.trim()) {
    console.error("用法: node scripts/import.mjs <账号.json | -> [--dry-run] [--reset]")
    console.error("  账号.json 可以是格式 A（区号/账号/tk）或格式 B（完整账号包）")
    process.exit(2)
  }

  const accounts = accountsFrom(text)
  if (!accounts.length) {
    console.error("没有解析出任何账号：需要至少一个含 tk / at / access_token 的记录")
    process.exit(2)
  }

  const state = readState()
  const fresh = accounts.filter((a) => {
    const k = keyOf(a)
    return k && !state[k]
  })

  console.log(`解析出 ${accounts.length} 个账号，其中 ${fresh.length} 个是新的`)

  if (dry) {
    for (const a of accounts) {
      const k = keyOf(a)
      const mark = state[k] ? "已导入" : "待导入"
      console.log(`  [${mark}] ${nameOf(a)}  ${a.uid || ""}`)
    }
    console.log("--dry-run：没有写入任何东西")
    return 0
  }

  if (!fresh.length) {
    console.log("全部已导入过。要重新导，先运行 node scripts/import.mjs --reset")
    return 0
  }

  const index = methodIndex(PROVIDER_ID)
  if (index < 0) {
    console.error("找不到「批量导入」这个登录方式，插件装了吗？")
    console.error("  magpie plugin add ./magpie   （或 npm 包名）")
    process.exit(3)
  }

  let ok = 0
  let skipped = 0
  const done = []

  for (const a of fresh) {
    const name = nameOf(a)
    const key = keyOf(a)
    // 一次只交给 magpie 一个账号
    const r = loginOne(PROVIDER_ID, index, a)
    if (r.ok) {
      ok += 1
      done.push({
        key, name, phone: name, phoneRaw: a.phone, area: a.area,
        password: a.password, points: a.points, uid: a.uid,
      })
      console.log(`  ✓ ${name}  ${a.phone ? a.phone : ""}`)
    } else {
      skipped += 1
      console.log(`  - ${name}  ${r.note}`)
    }
  }

  if (done.length) {
    markImported(state, accounts, done)
    writeState(state)
  }

  console.log(`完成：导入 ${ok} 个，跳过 ${skipped} 个`)
  if (ok) console.log("magpie 正在运行的话，重启一下才能在界面上看到新账号。")
  return ok ? 0 : 1
}

process.exit(main())
