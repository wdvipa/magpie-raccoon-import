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

export const SECRETS_PATH = SECRETS_FILE

const S = await readSecrets()

/** 环境变量 > secrets 文件 > 空串 */
function pick(envKey, secretKey) {
  return process.env[envKey] || S[secretKey] || ""
}

/**
 * 内置兜底值。
 *
 * 只放「不是密钥」的那些（平台标识、版本号、IV 等）。
 * 所有真正的密钥从 secrets 文件读，缺失时为空串。
 */
export const BUILTIN_PROFILE = {
  version: "",
  accessSec: pick("RACCOON_ACCESS_SEC", "ACCESS_SEC"),
  secretReq: pick("RACCOON_SECRET_REQ", "SECRET_REQ"),
  secretRes: pick("RACCOON_SECRET_RES", "SECRET_RES"),
  flagKey: pick("RACCOON_FLAG_KEY", "FLAG_KEY"),
  uploadKey: pick("RACCOON_UPLOAD_KEY", "UPLOAD_KEY"),
  preidKey: pick("RACCOON_PREID_KEY", "PREID_KEY"),
  platform: "W.10056",
  appName: "saf-aliyun-com",
  appKey: pick("RACCOON_APP_KEY", "APP_KEY"),
  appVersion: "W20220202",
  deviceTokenHex: pick("RACCOON_DEVICE_HEX", "DEVICE_HEX"),
  iv: "0123456789ABCDEF",
  apiVersion: "2020-10-15",
  updatedAt: 0,
  source: "builtin",
}

export function readProfile() {
  try {
    if (!existsSync(PROFILE_FILE)) return { ...BUILTIN_PROFILE }
    const j = JSON.parse(readFileSync(PROFILE_FILE, "utf8"))
    // 文件里的值优先；但空串不覆盖（避免旧文件里缺字段）
    const out = { ...BUILTIN_PROFILE }
    for (const [k, v] of Object.entries(j)) {
      if (v !== "" && v !== null && v !== undefined) out[k] = v
    }
    return out
  } catch {
    return { ...BUILTIN_PROFILE }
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

/** 判断当前是否拿到了完整密钥（没有就说明得先跑 secrets:init） */
export function hasSecrets(profile = BUILTIN_PROFILE) {
  return Boolean(
    profile.accessSec &&
      profile.secretRes &&
      profile.flagKey &&
      profile.uploadKey &&
      profile.appKey &&
      profile.deviceTokenHex,
  )
}
