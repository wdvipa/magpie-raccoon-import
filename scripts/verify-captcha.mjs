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

// ---------------------------------------------------------------------------
// 4. 指纹表（deviceToken 段[2] 的明文）
//
// 真实结构：155 段，用 # 连接，非空段位固定。
// 段[42] 是出口 IP，留空时服务端用真实来源兜底 —— 所以断言里排除它。
// ---------------------------------------------------------------------------
{
  const { buildFingerprint, parseFingerprint, FP_SEGMENTS } = await import(
    pathToFileURL(path.join(ROOT, "scripts/fingerprint.mjs")).href
  )
  const fp = buildFingerprint()
  const p = parseFingerprint(fp)

  check("指纹表共 155 段", p.total === FP_SEGMENTS, String(p.total))

  const REAL_IDX = [0, 5, 6, 7, 20, 21, 22, 32, 34, 36, 37, 43, 44, 47, 49, 67, 68, 71, 72, 73, 74, 75, 76, 77, 78, 87, 88, 89, 90, 91, 109]
  const mine = Object.keys(p.values).map(Number).filter((i) => i !== 42).sort((a, b) => a - b)
  check("非空段位与真实一致（IP 段除外）", JSON.stringify(mine) === JSON.stringify(REAL_IDX), mine.length + " 段")

  check("段[21] 是固定串", p.values[21] === "I|ywssty")
  check("段[32] 是固定设备 id", p.values[32] === "ca7994d66610e5f8a87929f9b8ee63fa")
  check("段[78] 是固定 id", p.values[78] === "d65366cb077ffb970fcb75a5ec92d2ef")
  check("段[88] 能力位图正确", typeof p.values[88] === "string" && p.values[88].startsWith("MCM1MTIj"))
  check("段[109] 是 -1", p.values[109] === "-1")

  const { createRequire } = await import("node:module")
  const CJS = createRequire(path.join(ROOT, "package.json"))("crypto-js")
  const $r = { iv: CJS.enc.Utf8.parse("0123456789ABCDEF"), padding: CJS.pad.Pkcs7 }
  const enc = CJS.AES.encrypt(fp, CJS.enc.Utf8.parse("0000000000000000"), $r).toString()
  check("段[2] 长度在真实量级（800~900）", enc.length >= 800 && enc.length <= 900, String(enc.length))
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
