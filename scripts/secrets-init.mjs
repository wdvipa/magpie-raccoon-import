// 生成 .raccoon-secrets.mjs —— 从阿里云 SDK 静态解出全部常量。
//
// 这个文件是 gitignored 的（含真实密钥）。
// 新克隆仓库后跑一次即可：
//
//   npm run secrets:init
//
// 原理见 scripts/sdk-decode.mjs。
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { writeFileSync, mkdirSync, existsSync } from "node:fs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const OUT = path.join(ROOT, ".raccoon-secrets.mjs")

// SDK 文件是 600KB 的第三方代码，没打包进仓库。
// 本地没有就去 .deobf 找；再没有就报错让用户自己放。
const SDK_CANDIDATES = [
  path.join(ROOT, ".deobf/source/original/target.js"),
  path.join(ROOT, "vendor/target.js"),
]

const sdk = SDK_CANDIDATES.find((p) => existsSync(p))
if (!sdk) {
  console.error("找不到阿里云验证码 SDK（target.js）。")
  console.error("请放到以下任一位置：")
  for (const p of SDK_CANDIDATES) console.error(`  ${p}`)
  process.exit(1)
}

// 让 sdk-decode 用这个路径
process.env.RACCOON_SDK = sdk

const { decodeSdk } = await import(pathToFileURL(path.join(HERE, "sdk-decode.mjs")).href)
const r = decodeSdk()

// 把 SDK 的 base64 密文密钥解成明文
const { aesDecrypt } = await import(pathToFileURL(path.join(HERE, "build-data.mjs")).href)

// IV 推导
let iv = "0123456789ABCDEF"
try {
  const b64 = Buffer.from(r.consts.AES_IV, "hex").toString("base64")
  if (Buffer.from(b64, "utf8").length === 16) iv = b64
} catch {}

// 两种形态都要留：
//   *_KEY        → 解密后的明文密钥（16 字符，用来做 AES）
//   *_CIPHER     → 原始 base64 密文（44 字符，用来再解一层）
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

const vals = {
  ACCESS_SEC: r.consts.ACCESS_SEC,
  // 明文密钥（16 字符）
  REQ_KEY: derived.REQ || "",
  RES_KEY: derived.RES || "",
  FLAG_KEY: derived.FLAG || "",
  UPLOAD_KEY: derived.UPLOAD || "",
  PREID_KEY: derived.PREID || "",
  // 原始密文（44 字符）—— 解 DeviceConfig 要用这个
  REQ_CIPHER: ciphers.REQ || "",
  RES_CIPHER: ciphers.RES || "",
  FLAG_CIPHER: ciphers.FLAG || "",
  UPLOAD_CIPHER: ciphers.UPLOAD || "",
  PREID_CIPHER: ciphers.PREID || "",
  APP_KEY: r.consts.APP_KEY,
}

const body = [
  "// 阿里云验证码 SDK 的常量（本地文件，不进 git）。",
  "//",
  "// 由 `npm run secrets:init` 生成：从 SDK 的字符串表静态解出。",
  "// 原理见 scripts/sdk-decode.mjs。",
  "//",
  `// SDK: ${path.relative(ROOT, sdk)}`,
  `// 表旋转: ${r.rotation} 次`,
  "export default " + JSON.stringify(vals, null, 2),
  "",
].join("\n")

writeFileSync(OUT, body, "utf8")

console.log(`✓ 已写 ${path.relative(ROOT, OUT)}`)
console.log(`  SDK 表旋转 ${r.rotation} 次`)
console.log("")
console.log("解出的常量：")
for (const [k, v] of Object.entries(vals)) {
  const note = !v ? "  ⚠ 空（需要手动填）" : ""
  console.log(`  ${k.padEnd(12)} ${v ? "✓ " + String(v).length + " 字符" : "✗"}${note}`)
}
