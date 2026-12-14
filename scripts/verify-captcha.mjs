// 验证 captcha_param 的结构是否与真实样本一致。
//
// 这个脚本不联网、不需要 access token —— 它只检查「我们理解的格式」
// 能不能复现历史成功样本里的 deviceToken。
//
// 样本文件不进仓库（含真实会话数据），所以脚本在没有样本时跳过那部分，
// 只跑纯结构自检。
//
//   node scripts/verify-captcha.mjs
//   node scripts/verify-captcha.mjs --sample <path/to/_claim_token.json>
import { readFileSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")

const { parseDeviceToken, buildDeviceTokenFull, computeDeviceHex, buildDeviceToken } = await import(
  pathToFileURL(path.join(ROOT, "lib/captcha.mjs")).href
)

let failed = 0
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed += 1
}

// ---------------------------------------------------------------------------
// 1. 短格式自检（不需要任何外部输入）
// ---------------------------------------------------------------------------
{
  const hex = computeDeviceHex()
  check("deviceTokenHex 是 32 位 hex", /^[0-9a-f]{32}$/.test(hex), hex.slice(0, 12) + "…")

  const short = buildDeviceToken(hex)
  const p = parseDeviceToken(short)
  check("短格式能被 parseDeviceToken 解析", Boolean(p))
  check("短格式段[4] 是前四段的 MD5", Boolean(p?.md5Ok))
}

// ---------------------------------------------------------------------------
// 2. 五段结构往返
// ---------------------------------------------------------------------------
{
  // 用假 sessionId / 假 blob —— 这里只验结构，不碰真实会话数据
  const sid = "test-appkey-h-1700000000000-" + "0".repeat(32)
  const blob = Buffer.from("x".repeat(120), "utf8").toString("base64")
  const tok = buildDeviceTokenFull({ sessionId: sid, blob, tk: "0" })
  const p = parseDeviceToken(tok)

  check("五段结构能被 parseDeviceToken 解析", Boolean(p))
  check("段[0] 是 WEB", p?.ta === "WEB")
  check("段[1] 与传入的 sessionId 一致", p?.sessionId === sid)
  check("段[2] 与传入的 blob 一致", p?.blob === blob)
  check("段[4] = MD5(前四段 + SALT)", Boolean(p?.md5Ok))
}

// ---------------------------------------------------------------------------
// 2.5 data 的规范值（与真实抓包逐字节一致）
//
// 这几个断言用的是「真实抓包里那一串」的指纹：内层明文固定、
// 外层结构固定、两层 key 不同。任何一项改动都会让真实服务端拒绝。
// ---------------------------------------------------------------------------
{
  const { buildData, FLAG_KEY, REQ_KEY, aesDecryptHexKey } = await import(
    pathToFileURL(path.join(ROOT, "scripts/build-data.mjs")).href
  )
  const r = buildData({ sceneId: "1pkmy0x3" })

  check(
    "data 内层明文 = W.10001.c#saf-captcha#<scene>#captcha-normal#hk1r5l#cn",
    r.innerPlain === "W.10001.c#saf-captcha#1pkmy0x3#captcha-normal#hk1r5l#cn",
    r.innerPlain,
  )
  check("data 内层密文 88 字符", r.innerCipher.length === 88, String(r.innerCipher.length))
  check("data 外层明文 6 段", r.outerPlain.split("#").length === 6)
  check("data 共 192 字符", r.data.length === 192, String(r.data.length))

  let inner = ""
  try { inner = aesDecryptHexKey(FLAG_KEY, r.innerCipher) } catch {}
  check("内层可被 FLAG_KEY 解回", inner === r.innerPlain)

  let outer = ""
  try { outer = aesDecryptHexKey(REQ_KEY, r.data) } catch {}
  check("外层可被 REQ_KEY 解回", outer === r.outerPlain)
}

// ---------------------------------------------------------------------------
// 3. 拿真实样本对拍（有样本才跑）
// ---------------------------------------------------------------------------
const si = process.argv.indexOf("--sample")
const samplePath = si >= 0 && process.argv[si + 1] ? process.argv[si + 1] : null

if (samplePath && existsSync(samplePath)) {
  console.log(`\n--- 对拍 ${path.basename(samplePath)} ---`)
  let j = {}
  try {
    j = JSON.parse(readFileSync(samplePath, "utf8"))
  } catch {
    console.log("  样本读不了，跳过")
  }
  const tok = j.deviceToken
  if (typeof tok === "string" && tok.length > 50) {
    const p = parseDeviceToken(tok)
    check("样本 deviceToken 是五段结构", Boolean(p), `长度 ${tok.length}`)
    check("样本段[4] 校验通过", Boolean(p?.md5Ok))
    if (p) {
      const rebuilt = buildDeviceTokenFull({ sessionId: p.sessionId, blob: p.blob, tk: p.tk })
      check("反向构造逐字节一致", rebuilt === tok)
      console.log(`  段长: [${[p.ta, p.sessionId, p.blob, p.tk, p.md5].map((s) => s.length).join(",")}]`)
    }
  } else {
    console.log("  样本里没有 deviceToken，跳过")
  }
} else {
  console.log("\n（没给 --sample，跳过真实样本对拍）")
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
