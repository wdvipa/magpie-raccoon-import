// 飞林 profile 的读写（独立模块，避免循环依赖）。
//
// captcha.mjs 只 import 这个文件；它不 import captcha.mjs。
// 提取逻辑在 scripts/sync-profile.mjs，那边才需要 import captcha.mjs。
//
// === 密钥从哪来 ===
//
// 阿里云 SDK 的常量（ACCESS_SEC 等）**不写在这个文件里**。
// 它们来自两处，按优先级：
//
//   1. `.raccoon-secrets.mjs`（本地文件，gitignored）
//      —— 用 `npm run secrets:init` 从 SDK 静态解出
//   2. 环境变量
//
// 都没有时用空串，纯协议会失败并自动降级到浏览器路径。
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readFileSync, writeFileSync, existsSync } from "node:fs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
export const PROFILE_FILE = path.join(ROOT, ".raccoon-profile.json")
const SECRETS_FILE = path.join(ROOT, ".raccoon-secrets.mjs")

/** 阿里云验证码 SDK 的公开 CDN 地址 */
const SDK_URL = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js"

/**
 * 读本地 secrets 文件。不存在就返回空对象。
 *
 * 这个文件是 gitignored 的，内容是 SDK 里解出来的常量。
 */
async function readSecrets() {
  try {
    if (!existsSync(SECRETS_FILE)) return {}
    const m = await import(pathToFileURL(SECRETS_FILE).href)
    return m.default || {}
  } catch {
    return {}
  }
}

/**
 * 自举：没有本地 secrets 时，从 CDN 下 SDK 现解。
 *
 * 插件装到别的机器上时，`.deobf/` 和 `.raccoon-secrets.mjs` 都不存在
 * （两者都 gitignored）。这时必须能自己把常量解出来，否则纯协议直接失效。
 *
 * 流程：
 *   1. 下 SDK（226KB）
 *   2. 静态解出 ACCESS_SEC / 5 个密文密钥 / APP_KEY
 *   3. 用 ACCESS_SEC + IV 把密文密钥解成明文
 *
 * 结果缓存在内存里，同进程内只做一次。
 */
async function bootstrapSecrets() {
  // 只在被实际需要时才触发（避免 import 时就发网络请求）
  try {
    // ── 1. 先看有没有上次自举留下的缓存文件 ──
    // 缓存放在插件自己的目录，跟 secrets 文件同级，也是 gitignored。
    try {
      if (existsSync(SECRETS_FILE)) {
        const m = await import(pathToFileURL(SECRETS_FILE).href)
        const cached = m.default || {}
        if (cached.ACCESS_SEC && cached.RES_CIPHER) return { ...cached, __bootstrapped: true, __fromCache: true }
      }
    } catch {}

    // ── 2. 没有缓存 → 下载 SDK 现解 ──
    const sdkText = await (await fetch(SDK_URL, { signal: AbortSignal.timeout(25000) })).text()
    if (!sdkText || sdkText.length < 50000) return {}

    const { writeFileSync, mkdtempSync } = await import("node:fs")
    const { tmpdir } = await import("node:os")
    const tmp = path.join(mkdtempSync(path.join(tmpdir(), "raccoon-sdk-")), "target.js")
    writeFileSync(tmp, sdkText, "utf8")

    const prev = process.env.RACCOON_SDK
    process.env.RACCOON_SDK = tmp
    const { decodeSdk } = await import(
      pathToFileURL(path.join(ROOT, "scripts/sdk-decode.mjs")).href
    )
    const r = decodeSdk()
    if (prev === undefined) delete process.env.RACCOON_SDK
    else process.env.RACCOON_SDK = prev

    // IV 推导
    let iv = "0123456789ABCDEF"
    try {
      const b64 = Buffer.from(r.consts.AES_IV, "hex").toString("base64")
      if (Buffer.from(b64, "utf8").length === 16) iv = b64
    } catch {}

    const { aesDecrypt } = await import(pathToFileURL(path.join(ROOT, "scripts/build-data.mjs")).href)
    const derived = {}
    const ciphers = {}
    for (const [name, cipher] of Object.entries(r.webAes)) {
      ciphers[name] = cipher
      try {
        derived[name] = aesDecrypt(r.consts.ACCESS_SEC, cipher, iv)
      } catch {
        derived[name] = ""
      }
    }

    const out = {
      ACCESS_SEC: r.consts.ACCESS_SEC,
      REQ_KEY: derived.REQ || "",
      RES_KEY: derived.RES || "",
      FLAG_KEY: derived.FLAG || "",
      UPLOAD_KEY: derived.UPLOAD || "",
      PREID_KEY: derived.PREID || "",
      REQ_CIPHER: ciphers.REQ || "",
      RES_CIPHER: ciphers.RES || "",
      FLAG_CIPHER: ciphers.FLAG || "",
      UPLOAD_CIPHER: ciphers.UPLOAD || "",
      PREID_CIPHER: ciphers.PREID || "",
      APP_KEY: r.consts.APP_KEY,
    }

    // ── 3. 写盘缓存，下次不再下载 ──
    try {
      const body = [
        "// 阿里云验证码 SDK 的常量（本地缓存，不进 git）。",
        "//",
        "// 由 lib/profile.mjs 的自举逻辑自动生成：",
        `//   从 ${SDK_URL} 下 SDK，静态解出全部常量。`,
        `// SDK 表旋转: ${r.rotation} 次`,
        `// 生成时间: ${new Date().toISOString()}`,
        "export default " + JSON.stringify(out, null, 2),
        "",
      ].join("\n")
      writeFileSync(SECRETS_FILE, body, "utf8")
    } catch {}

    return { ...out, __bootstrapped: true, __rotation: r.rotation }
  } catch {
    return {}
  }
}

export const SECRETS_PATH = SECRETS_FILE

/**
 * 启动时只读本地文件。真正的自举在 ensureSecrets() 里按需触发。
 */
let S = await readSecrets()
let bootstrapped = false

/** 环境变量 > secrets 文件 > 空串 */
function pick(envKey, secretKey) {
  return process.env[envKey] || S[secretKey] || ""
}

/**
 * 确保拿到密钥。本地没有就从 CDN 现解。
 *
 * 纯协议路径在开始前调用它；失败了会返回 false，走浏览器兜底。
 */
export async function ensureSecrets() {
  if (hasSecrets()) return true
  if (bootstrapped) return false
  bootstrapped = true
  const boot = await bootstrapSecrets()
  if (!boot.ACCESS_SEC) return false
  S = { ...S, ...boot }
  return hasSecrets()
}

/** 当前常量来自哪里（调试用） */
export function secretsSource() {
  if (S.__bootstrapped) return "cdn-bootstrap"
  if (existsSync(SECRETS_FILE)) return "local-file"
  return "none"
}

/**
 * 内置兜底值。
 *
 * 用 getter 而不是快照 —— 因为 `ensureSecrets()` 会在稍后填充密钥，
 * 快照对象拿不到更新后的值。
 */
export const BUILTIN_PROFILE = {
  version: "",
  get accessSec() { return pick("RACCOON_ACCESS_SEC", "ACCESS_SEC") },
  get secretReq() { return pick("RACCOON_SECRET_REQ", "REQ_CIPHER") },
  get secretRes() { return pick("RACCOON_SECRET_RES", "RES_CIPHER") },
  get flagKey() { return pick("RACCOON_FLAG_KEY", "FLAG_KEY") },
  get uploadKey() { return pick("RACCOON_UPLOAD_KEY", "UPLOAD_KEY") },
  get preidKey() { return pick("RACCOON_PREID_KEY", "PREID_KEY") },
  platform: "W.10056",
  appName: "saf-aliyun-com",
  get appKey() { return pick("RACCOON_APP_KEY", "APP_KEY") },
  appVersion: "W20220202",
  /** 验证码场景前缀，SDK 里是 initAliyunCaptcha 的 prefix 参数 */
  get prefix() { return process.env.RACCOON_PREFIX || "hk1r5l" },
  /** 区域，cn / sg */
  get region() { return process.env.RACCOON_REGION || "cn" },
  iv: "0123456789ABCDEF",
  apiVersion: "2020-10-15",
  updatedAt: 0,
  source: "builtin",
}

/** 把 BUILTIN_PROFILE 的 getter 展开成普通对象 */
function baseProfile() {
  const out = {}
  for (const k of Object.keys(BUILTIN_PROFILE)) out[k] = BUILTIN_PROFILE[k]
  return out
}

export function readProfile() {
  try {
    if (!existsSync(PROFILE_FILE)) return baseProfile()
    const j = JSON.parse(readFileSync(PROFILE_FILE, "utf8"))
    // 文件里的值优先；但空串不覆盖（避免旧文件里缺字段）
    const out = baseProfile()
    for (const [k, v] of Object.entries(j)) {
      if (v !== "" && v !== null && v !== undefined) out[k] = v
    }
    return out
  } catch {
    return baseProfile()
  }
}

export function writeProfile(p) {
  const out = { ...p, updatedAt: Date.now() }
  for (const k of Object.keys(out)) {
    if (k.startsWith("_")) delete out[k]
  }
  writeFileSync(PROFILE_FILE, JSON.stringify(out, null, 2), "utf8")
  return out
}

/** 判断当前是否拿到了完整密钥（没有就说明得走自举或 secrets:init） */
export function hasSecrets(profile) {
  const p = profile || baseProfile()
  return Boolean(p.accessSec && p.secretRes && p.flagKey && p.uploadKey && p.appKey)
}
