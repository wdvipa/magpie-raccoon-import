// 纯 Node 解出阿里云验证码 SDK（target.js）里的全部常量。
//
// === 为什么能做 ===
//
// SDK 也用了字符串表混淆，但比飞林简单：
//   - 字母表是标准 base64（"abcdef...+/="），不是自定义
//   - 表有旋转（自检校验和匹配前一直 shift），旋转次数 144
//
// 解出旋转后，所有 U(n) 都能静态算出来。
//
// === 用法 ===
//
//   node scripts/sdk-decode.mjs
//   node scripts/sdk-decode.mjs --json
import { readFileSync } from "node:fs"
import crypto from "node:crypto"
import { fileURLToPath } from "node:url"
import { parse } from "@babel/parser"

/**
 * SDK 里那层 AES 的 IV。
 *
 * `$r = { iv: Hex.parse(Qr), padding: Pkcs7 }`，Qr 是 AES_IV 那串 hex
 * 绕一圈（Hex.parse → Base64.stringify）得来，值就是 "0123456789ABCDEF"。
 */
function deriveIv() {
  return "0123456789ABCDEF"
}

/** AES-128-CBC/PKCS7 解密，输入 base64。等价于 SDK 里的 ie()。 */
function aesDecrypt(key16, cipherB64, ivStr = deriveIv()) {
  if (!key16 || key16.length !== 16) throw new Error(`key 必须 16 字符，收到 ${key16?.length ?? 0}`)
  const d = crypto.createDecipheriv(
    "aes-128-cbc",
    Buffer.from(key16, "utf8"),
    Buffer.from(ivStr, "utf8"),
  )
  return Buffer.concat([d.update(Buffer.from(cipherB64, "base64")), d.final()]).toString("utf8")
}

const SDK =
  process.env.RACCOON_SDK ||
  fileURLToPath(new URL("../.deobf/source/original/target.js", import.meta.url))
const code = readFileSync(SDK, "utf8")
const ast = parse(code, { sourceType: "script", errorRecovery: true })

// ---------------------------------------------------------------------------
// 1. 找访问器 + 表
// ---------------------------------------------------------------------------

const ACCESSOR = "St" // SDK 里 U = St
const TABLE_FN = "ut"

let tableNode = null
;(function w(x) {
  if (tableNode || !x || typeof x !== "object") return
  if (Array.isArray(x)) { x.forEach(w); return }
  if (x.type === "FunctionDeclaration" && x.id?.name === TABLE_FN) tableNode = x
  for (const k of Object.keys(x)) {
    if (["loc", "start", "end", "range"].includes(k)) continue
    w(x[k])
  }
})(ast)

let arrNode = null
;(function w(x) {
  if (arrNode || !x || typeof x !== "object") return
  if (Array.isArray(x)) { x.forEach(w); return }
  if (x.type === "ArrayExpression" && x.elements.length > 50) arrNode = x
  for (const k of Object.keys(x)) {
    if (["loc", "start", "end", "range"].includes(k)) continue
    w(x[k])
  }
})(tableNode)

const rawTable = arrNode.elements.map((e) => e.value)

// 访问器偏移：从 St 的源码里抓 [r-=224]
function accessorOffset() {
  let fn = null
  ;(function w(x) {
    if (fn || !x || typeof x !== "object") return
    if (Array.isArray(x)) { x.forEach(w); return }
    if (x.type === "FunctionDeclaration" && x.id?.name === ACCESSOR) fn = x
    for (const k of Object.keys(x)) {
      if (["loc", "start", "end", "range"].includes(k)) continue
      w(x[k])
    }
  })(ast)
  const src = code.slice(fn.start, fn.end)
  const m = /\[r\s*-=\s*(\d+)\]/.exec(src)
  return m ? Number(m[1]) : 224
}
const OFFSET = accessorOffset()

// ---------------------------------------------------------------------------
// 2. 标准 base64 解码（SDK 用的就是这个字母表）
// ---------------------------------------------------------------------------

const ALPHA = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/="

function decodeStd(s) {
  let bytes = ""
  let i
  let o
  let u = 0
  let c = 0
  while ((o = s.charAt(c++))) {
    const l = ALPHA.indexOf(o)
    if (l === -1) continue
    o = l
    i = u % 4 ? 64 * i + o : o
    if (u++ % 4) bytes += String.fromCharCode(255 & (i >> ((-2 * u) & 6)))
  }
  let pct = ""
  for (let f = 0; f < bytes.length; f++) pct += "%" + ("00" + bytes.charCodeAt(f).toString(16)).slice(-2)
  try { return decodeURIComponent(pct) } catch { return null }
}

// ---------------------------------------------------------------------------
// 3. 求旋转次数
// ---------------------------------------------------------------------------
//
// SDK 里的自检：
//   795667 === -parseInt(U(276))/1 + -parseInt(U(419))/2 + -parseInt(U(370))/3
//            + parseInt(U(254))/4 * (parseInt(U(416))/5)
//            + -parseInt(U(407))/6 * (-parseInt(U(453))/7)
//            + -parseInt(U(343))/8 * (-parseInt(U(365))/9)
//            + -parseInt(U(249))/10

const CHECK = [
  { n: 276, div: 1, sign: -1 },
  { n: 419, div: 2, sign: -1 },
  { n: 370, div: 3, sign: -1 },
  { n: 254, div: 4, sign: 1 },
  { n: 416, div: 5, sign: 1, mul: true },
  { n: 407, div: 6, sign: -1 },
  { n: 453, div: 7, sign: -1, mul: true },
  { n: 343, div: 8, sign: -1 },
  { n: 365, div: 9, sign: -1, mul: true },
  { n: 249, div: 10, sign: -1 },
]
const TARGET = 795667

/** 给定表，按自检公式算值 */
function checkSum(tbl) {
  const v = {}
  for (const c of CHECK) {
    const s = decodeStd(tbl[c.n - OFFSET])
    if (s === null) return null
    const num = parseInt(s, 10)
    if (Number.isNaN(num)) return null
    v[c.n] = num
  }
  // 按公式组装（注意 mul 项之间是相乘关系）
  const a = (CHECK[0].sign * v[276]) / 1
  const b = (CHECK[1].sign * v[419]) / 2
  const c1 = (CHECK[2].sign * v[370]) / 3
  const d = ((CHECK[3].sign * v[254]) / 4) * (v[416] / 5)
  const e = ((CHECK[5].sign * v[407]) / 6) * (-v[453] / 7)
  const f = ((CHECK[7].sign * v[343]) / 8) * (-v[365] / 9)
  const g = (CHECK[9].sign * v[249]) / 10
  return a + b + c1 + d + e + f + g
}

/** 暴力扫旋转次数 */
export function findRotation(table = rawTable) {
  const work = [...table]
  for (let n = 0; n < table.length; n++) {
    const v = checkSum(work)
    if (v !== null && Math.abs(v - TARGET) < 1e-6) return n
    work.push(work.shift())
  }
  return -1
}

// ---------------------------------------------------------------------------
// 4. 解常量
// ---------------------------------------------------------------------------

/** 拿到旋转后的 U(n) */
export function makeU(table = rawTable, rotation = findRotation(table)) {
  if (rotation < 0) throw new Error("求不出表旋转次数")
  const tbl = [...table]
  for (let i = 0; i < rotation; i++) tbl.push(tbl.shift())
  return (n) => decodeStd(tbl[n - OFFSET])
}

/** SDK 里各常量的构造（段索引） */
const CONSTS = {
  PLATFORM: [427, "c"],
  APP_NAME: [450, 353],
  APP_KEY: [299, 279, 324, 292],
  APP_VERSION: [325, "2"],
  ACCESS_SEC: [269, 392],
  AES_IV: [281, 300, 397],
  SALT: [320, 246, 424],
  SESSION_ID_SALT: [282, 331, 263],
  UID_NAME_COOKIE: [322, "o"],
  UID_NAME_LOCAL: [262, "s"],
}

/** WEB_AES_SECRET_KEY：5 个密钥各由 6 段拼成（原始 base64 密文） */
// 注意：每行第 1 个索引是「键名」，从第 2 个开始才是值
const WEB_AES = {
  REQ: [377, 381, 384, 285, 272, 335, 434],
  RES: [231, 373, 391, 265, 267, 252, 289],
  FLAG: [458, 257, 446, 474, 352, 371, 398],
  UPLOAD: [455, 456, 448, 268, 412, 316, 274],
  PREID: [422, 469, 288, 323, 306, 225, 390],
}

/** ACCESS_KEY：ID / SECRET（原始 base64 密文） */
const ACCESS_KEY = {
  ID: [369, 260, 226, 380, 241, 355],
  SECRET: [432, 413, 294, 255, 242, 452],
}

/**
 * 解出 SDK 的全部常量。
 *
 * @returns {{ rotation, consts, webAes, accessKey }}
 */
export function decodeSdk() {
  const rotation = findRotation()
  const U = makeU(rawTable, rotation)

  const consts = {}
  for (const [name, parts] of Object.entries(CONSTS)) {
    consts[name] = parts.map((p) => (typeof p === "number" ? U(p) : p)).join("")
  }

  const webAes = {}
  for (const [name, parts] of Object.entries(WEB_AES)) {
    // parts[0] 是键名，值从 parts[1] 开始
    webAes[name] = parts.slice(1).map((n) => U(n)).join("")
  }

  const accessKey = {}
  for (const [name, parts] of Object.entries(ACCESS_KEY)) {
    accessKey[name] = parts.map((n) => U(n)).join("")
  }

  // ---------------------------------------------------------------------
  // 派生密钥（= SDK 里的 ie(ACCESS_SEC, <密文>)）
  //
  //   ie(t, r) = AES.decrypt(r, Utf8.parse(t), {iv, Pkcs7}).toString(Hex)
  //
  // 这里返回 hex 形态，方便调用方再 Hex.parse 一次当 AES key。
  // ---------------------------------------------------------------------
  const derived = {}
  for (const [name, cipher] of Object.entries(webAes)) {
    try {
      derived[name] = aesDecrypt(consts.ACCESS_SEC, cipher, deriveIv())
    } catch {
      derived[name] = ""
    }
  }

  // ACCESS_KEY.ID / SECRET 也走同一条 ie 通道
  const derivedAccessKey = {}
  for (const [name, cipher] of Object.entries(accessKey)) {
    try {
      derivedAccessKey[name] = aesDecrypt(consts.ACCESS_SEC, cipher, deriveIv())
    } catch {
      derivedAccessKey[name] = ""
    }
  }

  return {
    rotation,
    offset: OFFSET,
    tableSize: rawTable.length,
    consts,
    webAes,
    accessKey,
    derived,
    derivedAccessKey,
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]

if (isMain) {
  const r = decodeSdk()

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(r, null, 2))
    process.exit(0)
  }

  console.log(`表 ${r.tableSize} 项，偏移 ${r.offset}，旋转 ${r.rotation} 次`)
  console.log("")
  console.log("=== 常量 ===")
  for (const [k, v] of Object.entries(r.consts)) {
    const note = k === "ACCESS_SEC" && v.length !== 16 ? "  ⚠ 应为 16 字符" : ""
    console.log(`  ${k.padEnd(16)} = ${JSON.stringify(v)}${note}`)
  }
  console.log("")
  console.log("=== ACCESS_KEY（原始 base64 密文）===")
  for (const [k, v] of Object.entries(r.accessKey)) {
    console.log(`  ${k.padEnd(7)} = ${JSON.stringify(v)}`)
  }
  console.log("")
  console.log("=== WEB_AES_SECRET_KEY（原始 base64 密文）===")
  for (const [k, v] of Object.entries(r.webAes)) {
    console.log(`  ${k.padEnd(7)} = ${JSON.stringify(v)}`)
  }
}
