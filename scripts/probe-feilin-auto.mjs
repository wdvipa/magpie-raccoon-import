// 自动补齐：反复跑飞林，每次遇到 `X is not defined` 就补一个 X，直到跑通。
//
//   node scripts/probe-feilin-auto.mjs
//   node scripts/probe-feilin-auto.mjs --with-captcha
//   node scripts/probe-feilin-auto.mjs --max 200
//
// 输出：缺了哪些全局、补了多少轮、最后停在哪。
// 这不代表指纹是「真」的 —— 只是把「能不能在纯 Node 里跑起来」这件事量化。
//
// 实测结论：只需要补 focus / Text / Attr 三个全局就能完整执行，
// 且 window.FEILIN 的键正好是逆向推出的 initFeiLin —— 反向验证了结论。
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"))
const getArg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : d
}
const SRC = path.resolve(positional[0] || path.join(ROOT, ".deobf/fl/source/original/feilin101.js"))
const CAPTCHA = path.resolve(ROOT, ".deobf/source/original/target.js")
const WITH_CAPTCHA = process.argv.includes("--with-captcha")
const MAX_ROUNDS = Number(getArg("max", "400"))

const code = readFileSync(SRC, "utf8")

function makeStorage() {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size },
  }
}

function makeStyle() {
  return new Proxy({}, {
    get: (t, p) => (p === "setProperty" ? () => {} : p === "getPropertyValue" ? () => "" : p === "removeProperty" ? () => "" : t[p]),
    set: (t, p, v) => { t[p] = v; return true },
    has: () => true,
  })
}

function makeFakeEl() {
  return {
    style: makeStyle(),
    dataset: {},
    children: [],
    childNodes: [],
    appendChild(c) { this.children.push(c); return c },
    removeChild(c) { return c },
    insertBefore(c) { this.children.push(c); return c },
    setAttribute() {}, getAttribute() { return null }, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    getContext(kind) {
      if (kind === "2d") {
        return { getImageData: () => ({ data: new Uint8ClampedArray(64) }), fillText() {}, measureText: () => ({ width: 42 }), fillRect() {}, drawImage() {} }
      }
      return makeFakeGL()
    },
    toDataURL: () => "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 300, height: 150, right: 300, bottom: 150, x: 0, y: 0 }),
    querySelector: () => null, querySelectorAll: () => [],
    cloneNode() { return makeFakeEl() },
    focus() {}, blur() {}, click() {},
    getElementsByTagName: () => [],
    attachShadow: () => makeFakeEl(),
  }
}

function makeFakeGL() {
  const base = {
    VENDOR: 0x1f00, RENDERER: 0x1f01, VERSION: 0x1f02, SHADING_LANGUAGE_VERSION: 0x8b8c,
    MAX_TEXTURE_SIZE: 0x0d33, MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c, MAX_VERTEX_ATTRIBS: 0x8869,
    MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb, MAX_VARYING_VECTORS: 0x8dfc,
    ALIASED_LINE_WIDTH_RANGE: 0x846e, ALIASED_POINT_SIZE_RANGE: 0x846d,
    MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
    MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd, MAX_RENDERBUFFER_SIZE: 0x84e8,
  }
  return new Proxy(base, {
    get(t, p) {
      if (p in t) return t[p]
      if (typeof p !== "string") return undefined
      if (p === "getParameter") return (x) => `fake-${x}`
      if (p === "getExtension") {
        return (n) => (n === "WEBGL_debug_renderer_info" ? { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 } : null)
      }
      if (p === "getSupportedExtensions") return () => ["WEBGL_debug_renderer_info"]
      if (p === "getShaderPrecisionFormat") return () => ({ precision: 23, rangeMin: 127, rangeMax: 127 })
      if (p === "getContextAttributes") return () => ({})
      return () => null
    },
  })
}

function buildSandbox() {
  const noop = () => {}
  const T0 = Date.now()
  const doc = {
    createElement: () => makeFakeEl(),
    createTextNode: () => makeFakeEl(),
    createDocumentFragment: () => makeFakeEl(),
    documentElement: makeFakeEl(),
    head: makeFakeEl(),
    body: makeFakeEl(),
    cookie: "",
    addEventListener: noop,
    removeEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
    getElementById: () => null,
    currentScript: { src: "https://example.invalid/feilin.js" },
    hasFocus: () => true,
    hidden: false,
    visibilityState: "visible",
  }
  doc.documentElement.style = makeStyle()

  const sb = {
    document: doc,
    location: {
      href: "https://xiaohuanxiong.com/work", protocol: "https:", host: "xiaohuanxiong.com",
      hostname: "xiaohuanxiong.com", origin: "https://xiaohuanxiong.com", pathname: "/work",
      search: "", hash: "", assign: noop, replace: noop, reload: noop, toString: () => "https://xiaohuanxiong.com/work",
    },
    navigator: {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      language: "zh-CN", languages: ["zh-CN", "zh"], platform: "Win32", vendor: "Google Inc.",
      hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, webdriver: false,
      mimeTypes: [], plugins: [], cookieEnabled: true, onLine: true,
      mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => null },
      permissions: { query: async () => ({ state: "denied" }) },
      connection: { effectiveType: "4g", rtt: 50, downlink: 10 },
    },
    screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 860, colorDepth: 24, pixelDepth: 24, availLeft: 0, availTop: 0 },
    performance: { now: () => Date.now() - T0, timing: {}, getEntriesByType: () => [], getEntries: () => [] },
    indexedDB: { open: () => ({ onupgradeneeded: null, onsuccess: null, onerror: null, result: { createObjectStore: () => ({}) } }) },
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 16),
    cancelAnimationFrame: clearTimeout,
    btoa, atob, TextDecoder, TextEncoder, URL, URLSearchParams,
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (Math.random() * 256) | 0; return a }, randomUUID: () => "00000000-0000-4000-8000-000000000000" },
    Intl, Math, Date, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error, TypeError,
    decodeURIComponent, encodeURIComponent, parseInt, parseFloat, isNaN,
    Symbol, Map, Set, WeakMap, WeakSet, Proxy, Reflect,
    ArrayBuffer, Uint8Array, Uint8ClampedArray, DataView,
    matchMedia: () => ({ matches: false, media: "", addListener: noop, removeListener: noop, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "", length: 0, item: () => "" }),
    createImageBitmap: async () => ({ width: 1, height: 1, close: noop }),
    history: { length: 1, pushState: noop, replaceState: noop },
    CSS: { supports: () => false, escape: (s) => String(s) },
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
  }
  sb.window = sb
  sb.self = sb
  sb.globalThis = sb
  sb.top = sb
  sb.parent = sb
  sb.frames = sb
  return sb
}

// 能补的「空壳」：函数、对象、数组、字符串
function makeFiller(name) {
  if (/Array(Buffer)?$/.test(name)) {
    const known = { Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array,
      BigInt64Array, BigUint64Array, SharedArrayBuffer }
    return known[name] ?? function () {}
  }
  if (/Observer$/.test(name)) return function () { return { observe() {}, disconnect() {}, unobserve() {}, takeRecords: () => [] } }
  if (/Event$/.test(name)) return function () {}
  if (/^(Audio|Video|Image|Option|Blob|File|MediaStream|BlobEvent|FontFace)$/.test(name)) return function () {}
  if (/^(HTML|SVG|Element|Node|Text|Comment|Document|Attr|Range|DOMPoint|DOMRect|CSSStyleDeclaration)/.test(name)) return function () {}
  return undefined
}

const added = []
let rounds = 0
let lastError = null
let ok = false

const sb = buildSandbox()

while (rounds++ < MAX_ROUNDS) {
  const ctx = vm.createContext(sb)

  if (WITH_CAPTCHA) {
    try { vm.runInContext(readFileSync(CAPTCHA, "utf8"), ctx, { timeout: 30000 }) } catch {}
  }

  try {
    vm.runInContext(code, ctx, { timeout: 30000 })
    ok = true
    lastError = null
    // 存一下最终状态供检查
    globalThis.__finalCtx = ctx
    break
  } catch (e) {
    const msg = String(e?.message || e).split("\n")[0]
    lastError = `${e?.constructor?.name || "Error"}: ${msg.slice(0, 160)}`

    const m = /^(\w[\w$]*) is not defined$/.exec(msg)
    if (!m) break   // 不是缺全局，是别的错，停下来
    const name = m[1]
    if (name in sb) break   // 补过了还报，说明补的方式不对
    const f = makeFiller(name)
    sb[name] = f !== undefined ? f : undefined
    added.push(name + (f === undefined ? "(undefined)" : `(${typeof f})`))
  }
}

console.log(`飞林 ${(code.length / 1024).toFixed(0)} KB${WITH_CAPTCHA ? "（带验证码 SDK）" : ""}`)
console.log("=".repeat(60))
console.log(`轮次 ${rounds}，自动补齐 ${added.length} 个全局`)
if (added.length) console.log(`  补齐：${added.join(", ")}`)
console.log(`\n${ok ? "✓ 脚本执行完成" : "✗ 停在：" + lastError}`)

const ctx = globalThis.__finalCtx
if (ctx) {
  console.log("\n--- 结果 ---")
  for (const k of ["FEILIN", "um", "z_um", "__ALIYUN_CRYPT"]) {
    const v = ctx[k] ?? ctx.window?.[k]
    console.log(`  ${k.padEnd(16)} = ${v === undefined ? "undefined" : typeof v}`)
  }
  if (ctx.FEILIN) console.log(`  FEILIN 键：${Object.keys(ctx.FEILIN).join(", ")}`)
  if (ctx.um) console.log(`  um 键：${Object.keys(ctx.um).join(", ")}`)

  writeFileSync(
    path.join(ROOT, "probe-feilin-missing-globals.json"),
    JSON.stringify({ rounds, added, ok, lastError }, null, 2),
    "utf8",
  )
  console.log(`\n清单已写入 probe-feilin-missing-globals.json`)
}
