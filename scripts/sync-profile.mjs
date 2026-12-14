// 从阿里云 SDK 静态解出飞林常量，生成 profile（全程纯 Node，零浏览器）。
//
// === 原理 ===
//
// target.js 用标准 base64 字母表的字符串表混淆，表有旋转。
// 自检校验和匹配时停止旋转（当前 144 次），之后所有 U(n) 都能静态算出。
// 详见 scripts/sdk-decode.mjs。
//
// === 版本探测 ===
//
// DeviceConfig 明文第 4 段就是线上版本，每次 InitCaptcha 都带最新的。
//
// === 用法 ===
//
//   node scripts/sync-profile.mjs          # 刷新
//   node scripts/sync-profile.mjs --show   # 看当前缓存
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")

const { BUILTIN_PROFILE, readProfile, writeProfile, PROFILE_FILE } = await import(
  pathToFileURL(path.join(ROOT, "lib/profile.mjs")).href
)

export { readProfile, writeProfile }

// ---------------------------------------------------------------------------
// 提取
// ---------------------------------------------------------------------------

/**
 * 纯 Node 提取 profile。
 *
 * 流程：
 *   1. 静态解 SDK → ACCESS_SEC、PLATFORM、APP_KEY、AES_IV、5 个密文密钥
 *   2. 用 ACCESS_SEC 把密文密钥解成明文
 *   3. InitCaptcha → DeviceConfig → 用明文密钥解出版本 + sessionId
 *
 * 不启浏览器。
 */
export async function extractProfile({ scene = "1pkmy0x3", proxy } = {}) {
  const { decodeSdk } = await import(pathToFileURL(path.join(HERE, "sdk-decode.mjs")).href)
  const sdk = decodeSdk()
  const c = sdk.consts
  const wa = sdk.webAes

  console.log(`  SDK 表旋转 ${sdk.rotation} 次，解出全部常量`)
  console.log(`    ACCESS_SEC = ${JSON.stringify(c.ACCESS_SEC)} (${c.ACCESS_SEC.length} 字符)`)
  console.log(`    PLATFORM   = ${JSON.stringify(c.PLATFORM)}`)
  console.log(`    APP_KEY    = ${JSON.stringify(c.APP_KEY)}`)
  console.log(`    AES_IV     = ${JSON.stringify(c.AES_IV)}`)

  // IV 推导：Base64.stringify(Hex.parse(AES_IV)) → 16 字节 ASCII
  let iv = "0123456789ABCDEF"
  try {
    const b64 = Buffer.from(c.AES_IV, "hex").toString("base64")
    if (Buffer.from(b64, "utf8").length === 16) iv = b64
  } catch {}

  const { aesDecrypt } = await import(pathToFileURL(path.join(ROOT, "scripts/build-data.mjs")).href)

  // 把 base64 密文密钥解成明文
  const derived = {}
  const ciphers = {}
  for (const [name, cipher] of Object.entries(wa)) {
    ciphers[name] = cipher
    try {
      derived[name] = aesDecrypt(c.ACCESS_SEC, cipher, iv)
    } catch {
      derived[name] = ""
    }
  }
  const okCount = Object.values(derived).filter((v) => v).length
  console.log(`    派生密钥 ${okCount} / ${Object.keys(derived).length} 个`)

  // InitCaptcha → DeviceConfig → 版本
  let version = ""
  let sessionId = ""
  let certifyId = ""
  try {
    const { fetchCertifyId, DEFAULT_SCENE } = await import(
      pathToFileURL(path.join(ROOT, "lib/captcha.mjs")).href
    )
    const init = await fetchCertifyId({ scene: scene || DEFAULT_SCENE, proxy })
    certifyId = init.certifyId
    console.log(`    certifyId  = ${certifyId}`)

    if (derived.RES) {
      // derived.RES 是 RES_CIPHER 解出来的 16 字符密钥，用它解 DeviceConfig
      const plain = aesDecrypt(derived.RES, init.deviceConfig, iv)
      const P = plain.split("#")
      version = P[3] || ""
      sessionId = P[2] || ""
      console.log(`    version    = ${version}`)
      console.log(`    sessionId  = ${String(sessionId).slice(0, 44)}`)
    }
  } catch (e) {
    console.log(`    ⚠ InitCaptcha 失败（常量照样能用）：${e.message}`)
  }

  return {
    ...BUILTIN_PROFILE,
    version,
    accessSec: c.ACCESS_SEC || BUILTIN_PROFILE.accessSec,
    secretReq: ciphers.REQ || BUILTIN_PROFILE.secretReq,
    secretRes: ciphers.RES || BUILTIN_PROFILE.secretRes,
    flagKey: derived.FLAG || BUILTIN_PROFILE.flagKey,
    uploadKey: derived.UPLOAD || BUILTIN_PROFILE.uploadKey,
    preidKey: derived.PREID || BUILTIN_PROFILE.preidKey,
    platform: c.PLATFORM || BUILTIN_PROFILE.platform,
    appName: c.APP_NAME || BUILTIN_PROFILE.appName,
    appKey: c.APP_KEY || BUILTIN_PROFILE.appKey,
    appVersion: c.APP_VERSION || BUILTIN_PROFILE.appVersion,
    deviceTokenHex: BUILTIN_PROFILE.deviceTokenHex,
    iv,
    apiVersion: c.API_VERSION || BUILTIN_PROFILE.apiVersion,
    source: "sdk-static",
    sdkRotation: sdk.rotation,
    certifyId,
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  if (process.argv.includes("--show")) {
    const p = readProfile()
    console.log("当前 profile：")
    for (const [k, v] of Object.entries(p)) {
      if (k.startsWith("_")) continue
      console.log(`  ${k.padEnd(15)} = ${JSON.stringify(v)}`)
    }
    process.exit(0)
  }

  const sceneIdx = process.argv.indexOf("--scene")
  const scene = sceneIdx >= 0 && process.argv[sceneIdx + 1] ? process.argv[sceneIdx + 1] : "1pkmy0x3"

  console.log("纯 Node 提取 profile（零浏览器）...\n")
  try {
    const p = await extractProfile({ scene })
    const saved = writeProfile(p)
    console.log(`\n✓ 已写入 ${PROFILE_FILE}`)
    console.log(`  version = ${saved.version || "(未取到)"}`)
    console.log(`  来源    = ${saved.source}`)
    process.exitCode = 0
  } catch (e) {
    console.error(`\n✗ ${e.message}`)
    process.exitCode = 1
  }
}
