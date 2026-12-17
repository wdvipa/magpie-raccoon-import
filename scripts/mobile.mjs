#!/usr/bin/env node
// 移动端登录奖励（"手机奖励"）：POST /api/web/mobile/v1/login/points/grant
//
//   node scripts/mobile.mjs --token <access>                    领一次（默认 app-android v1.1.3）
//   node scripts/mobile.mjs --token <access> --platform app-ios --version v1.1.3
//   node scripts/mobile.mjs --file 账号.json                     从账号文件读 access
//
// 说明：同一账号在一个奖励周期内只有第一次会 granted=true，
// 之后再调返回 granted=false（不是错误，表示已经领过）。

import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { DEFAULT_PLATFORM, DEFAULT_VERSION, grantMobileLoginPoints } from "../lib/mobile.mjs"

const argv = process.argv.slice(2)
function arg(name, dflt = "") {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return dflt
  const v = argv[i + 1]
  return v && !v.startsWith("--") ? v : dflt
}

function tokenFromFile(path) {
  const p = resolve(path)
  const j = JSON.parse(readFileSync(p, "utf8"))
  const t = j.access || j.at || j.access_token || j.tk || j?.account?.at || ""
  const phone = j.phone || j?.account?.phone || ""
  return { token: String(t || ""), phone: String(phone || "") }
}

async function main() {
  let token = arg("token") || arg("access")
  let phone = arg("phone")
  const file = arg("file")
  if (!token && file) {
    const r = tokenFromFile(file)
    token = r.token
    phone = phone || r.phone
  }
  if (!token) {
    console.log("用法：node scripts/mobile.mjs --token <access> [--platform app-android] [--version v1.1.3]");
    console.log("      node scripts/mobile.mjs --file 账号.json");
    process.exit(1)
  }

  const r = await grantMobileLoginPoints(token, {
    platform: arg("platform", DEFAULT_PLATFORM),
    version: arg("version", DEFAULT_VERSION),
    proxy: arg("proxy", process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || ""),
  })

  console.log(`账号：${phone || "(未标)"}  平台：${arg("platform", DEFAULT_PLATFORM)} ${arg("version", DEFAULT_VERSION)}`)
  if (r.granted) {
    console.log(`领取成功：${r.displayName || "移动端登录奖励"} +${r.points}` + (r.expireAt ? `（${r.expireAt} 到期）` : ""))
  } else {
    console.log("没有可领的奖励（该账号已领过 / 本周期已发放）")
  }
}

main().catch((e) => {
  console.error("失败：" + String(e?.message || e))
  process.exit(1)
})
