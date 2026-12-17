#!/usr/bin/env node
// 注册脚本（纯协议，不启浏览器）：手机号 + 短信验证码建号，可选设密码。
//
// 验证码（阿里云无感）由 HTTP 解码器生成 —— 与插件同一套配置
// （设置页底部 / RACCOON_CAPTCHA_API + RACCOON_CAPTCHA_API_TOKEN）。
//
// 用法：
//   # 1) 只发验证码（会自动跑一次验证码）
//   node scripts/register.mjs send --phone 13800138000 [--area +86] [--proxy socks5://...]
//
//   # 2) 用收到的 6 位码完成注册（可选 --password 设密并自动反证）
//   node scripts/register.mjs complete --phone 13800138000 --vid ver-xxx --code 123456 \
//        [--password 'Abc12345!'] [--invite 邀请码] [--out 账号.json]
//
//   # 3) 一步到位：发码 → 轮询验证码文件 → 完成注册
//   node scripts/register.mjs run --phone 13800138000 --code-file ./_sms_code.txt \
//        [--password auto] [--timeout 300]
//
// 说明：
//   - 验证码文件里出现 6 位数字即视为收到（写完会被清空），便于后台跑。
//   - --out 会把 {phone, area, access, refresh, claims, password} 落盘（0600）。
//   - 密码规则：8~32 位，且满足「大小写 / 大小写+数字 / ...」之一，见 README §8。

import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { completeRegistration, isValidPassword, randomPassword, sendRegisterCode, setAccountPassword } from "../lib/register.mjs"

const argv = process.argv.slice(2)
const cmd = argv[0] || "help"

function arg(name, dflt = "") {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return dflt
  const v = argv[i + 1]
  return v && !v.startsWith("--") ? v : dflt
}
const has = (name) => argv.includes(`--${name}`)

function saveOut(path, data) {
  if (!path) return ""
  const p = resolve(path)
  writeFileSync(p, JSON.stringify(data, null, 1), "utf8")
  try {
    chmodSync(p, 0o600)
  } catch {}
  return p
}

function waitCode(file, timeoutSec) {
  const p = resolve(file)
  const deadline = Date.now() + timeoutSec * 1000
  console.log(`等待短信码写入 ${p}（最多 ${timeoutSec}s）`)
  while (Date.now() < deadline) {
    let raw = ""
    try {
      raw = readFileSync(p, "utf8")
    } catch {}
    const digits = raw.replace(/\D/g, "")
    if (digits.length >= 6) {
      const code = digits.slice(0, 6)
      try {
        writeFileSync(p, "", "utf8")
      } catch {}
      console.log(`读到短信码 ${code}`)
      return code
    }
    // 同步小睡，保持脚本简单
    const until = Date.now() + 2000
    while (Date.now() < until) {}
  }
  throw new Error("未在超时前拿到短信码")
}

async function doSend() {
  const phone = arg("phone")
  if (!phone) throw new Error("缺少 --phone")
  const r = await sendRegisterCode({
    phone,
    nationCode: arg("area", "+86"),
    scene: arg("scene", "login"),
    proxy: arg("proxy", process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || ""),
  })
  console.log(
    `已发送：verification_id=${r.verificationId} 号码=${r.nationCode}${r.phone} ` +
      `有效期=${r.expiresIn}s 重发=${r.retryAfter}s`,
  )
  return r
}

async function doComplete(vid, phone) {
  const password = has("password") ? (arg("password") === "auto" ? randomPassword() : arg("password")) : ""
  const out = await completeRegistration({
    phone: phone || arg("phone"),
    nationCode: arg("area", "+86"),
    verificationId: vid || arg("vid"),
    code: arg("code"),
    password,
    inviteCode: arg("invite"),
    utmSource: arg("utm"),
    proxy: arg("proxy", process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || ""),
  })
  console.log(`注册成功：uid=${out.uid || "(空)"} access=${out.access.length} 字符`)
  if (out.password) {
    console.log(`设密：${out.password.loginOk ? "已生效（密码登录反证通过）" : "设密后登录失败：" + out.password.loginError}`)
  }
  if (out.confirmed) {
    console.log(`邀请/归因：${out.confirmed.error ? "失败 " + out.confirmed.error : "OK"}`)
  }
  const saved = saveOut(arg("out"), {
    phone: (phone || arg("phone")).replace(/[\s-]/g, ""),
    area: arg("area", "+86"),
    access: out.access,
    refresh: out.refresh,
    claims: out.claims,
    password: password || undefined,
    at: new Date().toISOString(),
  })
  if (saved) console.log(`已写入 ${saved}`)
  return out
}

async function main() {
  if (cmd === "send") {
    await doSend()
    return
  }
  if (cmd === "complete") {
    if (!arg("vid")) throw new Error("缺少 --vid（发送验证码时返回的 verification_id）")
    if (!arg("code")) throw new Error("缺少 --code（6 位短信码）")
    await doComplete()
    return
  }
  if (cmd === "setpass" || cmd === "password") {
    const access = arg("token") || arg("access")
    if (!access) throw new Error("缺少 --token（账号的 access token）")
    const password = arg("password") === "auto" || !has("password") ? randomPassword() : arg("password")
    if (!isValidPassword(password)) throw new Error("密码不符合规则（8~32 位，需含大小写/数字/符号组合）")
    const r = await setAccountPassword({
      access,
      password,
      phone: arg("phone"),
      nationCode: arg("area", "+86"),
      proxy: arg("proxy", process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || ""),
    })
    console.log(`设密完成：${password}`)
    if (arg("phone")) {
      console.log(`密码登录反证：${r.loginOk ? "通过" : "失败 " + r.loginError}`)
    }
    const saved = saveOut(arg("out"), {
      phone: arg("phone").replace(/[\s-]/g, ""),
      area: arg("area", "+86"),
      password,
      access: r.access,
      at: new Date().toISOString(),
    })
    if (saved) console.log(`已写入 ${saved}`)
    return
  }

  if (cmd === "run") {
    const sent = await doSend()
    const codeFile = arg("code-file", "_sms_code.txt")
    if (!has("code")) {
      const code = waitCode(codeFile, Number(arg("timeout", "300")) || 300)
      await doComplete(sent.verificationId, sent.phone)
      return
    }
    await doComplete(sent.verificationId, sent.phone)
    return
  }
  console.log(
    [
      "用法：",
      "  node scripts/register.mjs send --phone 13800138000 [--area +86] [--proxy ...]",
      "  node scripts/register.mjs complete --phone 13800138000 --vid ver-xxx --code 123456 [--password auto] [--invite 码] [--out 账号.json]",
      "  node scripts/register.mjs run --phone 13800138000 --code-file ./_sms_code.txt [--password auto] [--timeout 300]",
      "  node scripts/register.mjs setpass --token <access> [--password auto] [--phone 138...] [--out 账号.json]",
      "",
      "验证码由 HTTP 解码器生成（设置页底部配置，或 RACCOON_CAPTCHA_API / RACCOON_CAPTCHA_API_TOKEN）。",
    ].join("\n"),
  )
}

main().catch((e) => {
  console.error("失败：" + String(e?.message || e))
  process.exit(1)
})
