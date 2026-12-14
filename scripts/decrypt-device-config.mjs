// 解密 InitCaptcha 返回的 DeviceConfig。
//
// 背景（见 .deobf/fl/DEOBF-RESULT.md 第十九、二十一章）：
//   DeviceConfig 是 AES-CBC/Pkcs7 加密的，密钥要两层解出来。
//
//   1. ACCESS_SEC（16 字符）→ AES 解 WEB_AES_SECRET_KEY.RES → 得到 ee
//   2. ee（16 字符）→ AES 解 DeviceConfig 密文 → 得到明文
//   3. 明文按 # 切分，得到 11 段
//
// IV 是 "0123456789ABCDEF"（由 AES_IV 那串 hex 绕一圈得来）。
//
//   node scripts/decrypt-device-config.mjs
//   node scripts/decrypt-device-config.mjs --scene 1pkmy0x3
//   node scripts/decrypt-device-config.mjs --raw <base64>     # 解自己给的串
//
// ACCESS_SEC 的来源：它是阿里云验证码 SDK 里的常量，通过在
// window.__ALIYUN_CRYPT 赋值瞬间 hook AES.decrypt 录得。
// 它会随 SDK 版本变化 —— 脚本里带了一份已知值，失效时用 --dump-key 重录。
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { existsSync } from "node:fs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CAPTCHA_SDK = path.join(ROOT, ".deobf/source/original/target.js")

const getArg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : d
}

// AES_IV 是 "d35db7e39ebbf3d001083105"，但真正的 IV 是
// Base64.stringify(Hex.parse(AES_IV)) = "0123456789ABCDEF"
const IV = "0123456789ABCDEF"

// 密钥从 .raccoon-secrets.mjs 读（gitignored），环境变量优先
const S = await (async () => {
  const f = path.join(ROOT, ".raccoon-secrets.mjs")
  if (!existsSync(f)) return {}
  try {
    const m = await import(pathToFileURL(f).href)
    return m.default || {}
  } catch {
    return {}
  }
})()

/** WEB_AES_SECRET_KEY.RES（解密后得到第二层密钥 ee） */
const SECRET_RES_B64 = process.env.RACCOON_SECRET_RES || S.SECRET_RES || ""

/** ACCESS_SEC —— 16 字符。可以用 --dump-key 重新录。 */
const DEFAULT_ACCESS_SEC = getArg(
  "access-sec",
  process.env.RACCOON_ACCESS_SEC || S.ACCESS_SEC || "",
)

let chromium
try {
  ;({ chromium } = await import("playwright"))
} catch {
  console.error("需要 playwright：npm i -D playwright && npx playwright install chromium")
  process.exit(1)
}

const browser = await chromium.launch({ headless: true })

try {
  const page = await browser.newPage()
  await page.goto("https://xiaohuanxiong.com/work", {
    waitUntil: "domcontentloaded",
    timeout: 45000,
  }).catch(() => {})

  // 在 window.__ALIYUN_CRYPT 赋值瞬间 patch AES.decrypt —— 用来录密钥
  await page.evaluate(() => {
    window.__KEYS = []
    let stored
    Object.defineProperty(window, "__ALIYUN_CRYPT", {
      configurable: true,
      get() { return stored },
      set(v) {
        stored = v
        try {
          const C = v
          if (C?.AES && !C.AES.__hooked) {
            C.AES.__hooked = true
            const orig = C.AES.decrypt
            C.AES.decrypt = function (cipher, key, cfg) {
              try {
                let kUtf = null
                let ivUtf = null
                try { kUtf = key?.toString(C.enc.Utf8) } catch {}
                try { ivUtf = cfg?.iv ? cfg.iv.toString(C.enc.Utf8) : null } catch {}
                window.__KEYS.push({ kUtf, ivUtf })
              } catch {}
              return orig.apply(this, arguments)
            }
          }
        } catch {}
      },
    })
  })

  await page.addScriptTag({ path: CAPTCHA_SDK }).catch((e) => {
    console.log(`验证码 SDK 注入：${String(e).slice(0, 80)}`)
  })
  await page.waitForTimeout(1800)

  // ---- --dump-key：只录密钥，不解密 ----
  if (process.argv.includes("--dump-key")) {
    const keys = await page.evaluate(() => window.__KEYS || [])
    const seen = new Set()
    console.log("录到的 AES 密钥：")
    for (const k of keys) {
      const id = `${k.kUtf}|${k.ivUtf}`
      if (seen.has(id)) continue
      seen.add(id)
      console.log(`  key=${JSON.stringify(k.kUtf)}  iv=${JSON.stringify(k.ivUtf)}`)
    }
    if (!keys.length) console.log("  （一个都没录到）")
    process.exit(0)
  }

  // ---- 拿 DeviceConfig 密文 ----
  let cipherB64 = getArg("raw", "")
  if (!cipherB64) {
    const { fetchCertifyId, DEFAULT_SCENE } = await import(
      pathToFileURL(path.join(ROOT, "lib/captcha.mjs")).href
    )
    const scene = getArg("scene", DEFAULT_SCENE)
    const init = await fetchCertifyId({ scene })
    cipherB64 = init.deviceConfig
    console.log(`场景        : ${scene}`)
    console.log(`certifyId   : ${init.certifyId}`)
  }
  console.log(`DeviceConfig: ${cipherB64.length} 字符（base64）`)

  // ---- 两层解密 ----
  const out = await page.evaluate(
    ({ cipherB64, accessSec, resB64, ivStr }) => {
      const C = window.__ALIYUN_CRYPT
      if (!C) return { err: "window.__ALIYUN_CRYPT 不存在" }
      const iv = C.enc.Utf8.parse(ivStr)
      const cfg = { iv, padding: C.pad.Pkcs7 }
      const o = {}

      try {
        // 第一层：ACCESS_SEC 解 RES → ee
        const k1 = C.enc.Utf8.parse(accessSec)
        const ee = C.AES.decrypt({ ciphertext: C.enc.Base64.parse(resB64) }, k1, cfg)
          .toString(C.enc.Utf8)
        o.ee = ee
        if (!ee || !ee.length) return { ...o, err: "第一层解出空（ACCESS_SEC 可能不对）" }

        // 第二层：ee 解 DeviceConfig
        const k2 = C.enc.Utf8.parse(ee)
        const plain = C.AES.decrypt({ ciphertext: C.enc.Base64.parse(cipherB64) }, k2, cfg)
          .toString(C.enc.Utf8)
        o.plain = plain
      } catch (e) {
        o.err = String(e).slice(0, 160)
      }
      return o
    },
    { cipherB64, accessSec: DEFAULT_ACCESS_SEC, resB64: SECRET_RES_B64, ivStr: IV },
  )

  console.log(`第一层 ee   : ${JSON.stringify(out.ee)}`)
  if (out.err) {
    console.error(`\n✗ ${out.err}`)
    console.error("  如果提示 ACCESS_SEC 不对，用 --dump-key 重新录一份。")
    process.exit(2)
  }

  console.log("\n=== 明文 ===")
  console.log(out.plain)

  const parts = out.plain.split("#")
  console.log("\n=== 按 # 切分 ===")
  const b64dec = (s) => {
    try {
      const t = Buffer.from(s, "base64").toString("utf8")
      return /^[\x20-\x7e]*$/.test(t) && t ? t : null
    } catch { return null }
  }
  const LABELS = [
    "设备标识（base64）", "类型/enable 标志（base64）", "appKey-h-时间戳-随机",
    "版本/JS 路径", "pluginElements", "pluginResource", "globalVariable",
    "时间戳(ms)", "出口 IP", "标志位", "保留",
  ]
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const dec = b64dec(p)
    const extra = dec ? `  → ${JSON.stringify(dec)}` : ""
    const label = LABELS[i] ? `  ${LABELS[i]}` : ""
    console.log(`  P[${i}] = ${JSON.stringify(p)}${extra}`)
    if (label) console.log(`        ${label.trim()}`)
  }

  const ts = Number(parts[7])
  if (Number.isFinite(ts) && ts > 1e12) {
    console.log(`\nP[7] 时间戳 → ${new Date(ts).toISOString()}`)
  }

  process.exitCode = 0
} finally {
  await browser.close()
}
