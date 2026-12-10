#!/usr/bin/env node
// 从 magpie 导出小浣熊账号。
//
//   node scripts/export.mjs                 → 格式 A（精简列表）到标准输出
//   node scripts/export.mjs -o a.json       → 写到文件
//   node scripts/export.mjs --format b      → 格式 B（完整账号包）
//   node scripts/export.mjs --format b -o b.json
//   node scripts/export.mjs --all           → 含已失效账号（默认只导有效的）
//   node scripts/export.mjs --offline       → 不查询积分（默认也不查，纯本地）

import { existsSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import {
  defaultExportName,
  readRaccoonAccounts,
  serialize,
  toFormatA,
  toFormatBList,
} from "../lib/export.mjs"

function usage() {
  console.error("用法: node scripts/export.mjs [--format a|b] [-o 文件] [--all]")
  process.exit(2)
}

function main() {
  const argv = process.argv.slice(2)
  let fmt = "a"
  let out = ""
  let all = false

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--format" || a === "-f") fmt = String(argv[++i] || "a").toLowerCase()
    else if (a === "-o" || a === "--out") out = argv[++i] || ""
    else if (a === "--all") all = true
    else if (a === "-h" || a === "--help") usage()
  }
  if (!["a", "b"].includes(fmt)) usage()

  let accounts = readRaccoonAccounts()
  if (!accounts.length) {
    console.error("magpie 里没有小浣熊账号（plugin-auth.json 里没有 raccoon 记录）")
    process.exit(1)
  }

  const total = accounts.length
  if (!all) {
    accounts = accounts.filter((a) => !a._meta?.lapsed)
  }

  if (!accounts.length) {
    console.error(`共 ${total} 个账号，但全部处于失效状态（加 --all 可以一起导出）`)
    process.exit(1)
  }

  const value = fmt === "b" ? toFormatBList(accounts) : toFormatA(accounts)
  const text = serialize(value)

  if (!out) {
    process.stdout.write(text + "\n")
    console.error(`# 导出 ${accounts.length}/${total} 个账号（格式 ${fmt.toUpperCase()}）`)
    return
  }

  const path = resolve(out === "-" ? defaultExportName(fmt) : out)
  try {
    writeFileSync(path, text, "utf8")
  } catch (e) {
    console.error("写入失败: " + (e?.message || e))
    process.exit(1)
  }
  console.log(`已导出 ${accounts.length}/${total} 个账号（格式 ${fmt.toUpperCase()}）`)
  console.log("  " + path)
}

main()
