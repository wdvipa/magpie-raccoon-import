process.on("uncaughtException", (e) => console.log("UNCAUGHT:", String(e?.message || e).slice(0, 300)))
process.on("unhandledRejection", (e) => console.log("UNHANDLED:", String(e?.message || e).slice(0, 300)))

// 在纯 Node 里真调 window.FEILIN.initFeiLin，看能走到哪一步。
//
// 结论（已实测）：
//   飞林能在纯 Node 里**加载并初始化**（只需补 focus / Text / Attr 三个全局，
//   外加阿里云 SDK 提供的 window.__ALIYUN_CRYPT），
//   但拿不到 deviceToken —— 它卡在指纹采集阶段（me.logs 停在 "30-4"）。
//
// 这个脚本就是用来复现/观察那个边界的，不是用来出 token 的。
// 真要拿 token，用 scripts/probe-feilin.mjs（走真浏览器）。
//
//   node scripts/probe-feilin-call.mjs --with-captcha
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SRC = path.resolve(ROOT, ".deobf/fl/source/original/feilin101.js")
const CAPTCHA = path.resolve(ROOT, ".deobf/source/original/target.js")
const WITH_CAPTCHA = process.argv.includes("--with-captcha")
const WAIT_MS = Number((() => {
  const i = process.argv.indexOf("--wait")
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : "15000"
})())

const code = readFileSync(SRC, "utf8")

// ---------- 沙箱（与 probe-feilin-auto.mjs 保持一致） ----------
function makeStorage() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size } }
}
function makeStyle() {
  return new Proxy({}, { get: (t, p) => (p === "setProperty" ? () => {} : p === "getPropertyValue" ? () => "" : p === "removeProperty" ? () => "" : t[p]), set: (t, p, v) => { t[p] = v; return true }, has: () => true })
}
function makeFakeEl() {
  return {
    style: makeStyle(), dataset: {}, children: [], childNodes: [],
    appendChild(c) { this.children.push(c); return c }, removeChild(c) { return c }, insertBefore(c) { this.children.push(c); return c },
    setAttribute() {}, getAttribute() { return null }, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    getContext(kind) {
      if (kind === "2d") return { getImageData: () => ({ data: new Uint8ClampedArray(64) }), fillText() {}, measureText: () => ({ width: 42 }), fillRect() {}, drawImage() {} }
      return makeFakeGL()
    },
    toDataURL: () => "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 300, height: 150, right: 300, bottom: 150, x: 0, y: 0 }),
    querySelector: () => null, querySelectorAll: () => [], cloneNode() { return makeFakeEl() },
    focus() {}, blur() {}, click() {}, getElementsByTagName: () => [], attachShadow: () => makeFakeEl(),
  }
}
function makeFakeGL() {
  const base = { VENDOR: 0x1f00, RENDERER: 0x1f01, VERSION: 0x1f02, SHADING_LANGUAGE_VERSION: 0x8b8c, MAX_TEXTURE_SIZE: 0x0d33, MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c, MAX_VERTEX_ATTRIBS: 0x8869, MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb, MAX_VARYING_VECTORS: 0x8dfc, ALIASED_LINE_WIDTH_RANGE: 0x846e, ALIASED_POINT_SIZE_RANGE: 0x846d, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d, MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd, MAX_RENDERBUFFER_SIZE: 0x84e8 }
  return new Proxy(base, { get(t, p) { if (p in t) return t[p]; if (typeof p !== "string") return undefined; if (p === "getParameter") return (x) => `fake-${x}`; if (p === "getExtension") return (n) => (n === "WEBGL_debug_renderer_info" ? { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 } : null); if (p === "getSupportedExtensions") return () => ["WEBGL_debug_renderer_info"]; if (p === "getShaderPrecisionFormat") return () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }); if (p === "getContextAttributes") return () => ({}); return () => null } })
}

const noop = () => {}
const T0 = Date.now()
const logs = []
const sb = {
  document: {
    createElement: () => makeFakeEl(), createTextNode: () => makeFakeEl(), createDocumentFragment: () => makeFakeEl(),
    documentElement: makeFakeEl(), head: makeFakeEl(), body: makeFakeEl(), cookie: "",
    addEventListener: noop, removeEventListener: noop, querySelector: () => null, querySelectorAll: () => [],
    getElementsByTagName: () => [], getElementById: () => null,
    currentScript: { src: "https://example.invalid/feilin.js" }, hasFocus: () => true, hidden: false, visibilityState: "visible",
  },
  location: { href: "https://xiaohuanxiong.com/work", protocol: "https:", host: "xiaohuanxiong.com", hostname: "xiaohuanxiong.com", origin: "https://xiaohuanxiong.com", pathname: "/work", search: "", hash: "", assign: noop, replace: noop, reload: noop, toString: () => "https://xiaohuanxiong.com/work" },
  navigator: {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    language: "zh-CN", languages: ["zh-CN", "zh"], platform: "Win32", vendor: "Google Inc.",
    hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, webdriver: false,
    mimeTypes: [], plugins: [], cookieEnabled: true, onLine: true,
    mediaDevices: { enumerateDevices: async () => [], getUserMedia: async () => null },
    permissions: { query: async () => ({ state: "denied" }) }, connection: { effectiveType: "4g", rtt: 50, downlink: 10 },
  },
  screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 860, colorDepth: 24, pixelDepth: 24, availLeft: 0, availTop: 0 },
  performance: { now: () => Date.now() - T0, timing: {}, getEntriesByType: () => [], getEntries: () => [] },
  indexedDB: { open: () => ({ onupgradeneeded: null, onsuccess: null, onerror: null, result: { createObjectStore: () => ({}) } }) },
  localStorage: makeStorage(), sessionStorage: makeStorage(),
  addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
  setTimeout, clearTimeout, setInterval, clearInterval,
  requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 16), cancelAnimationFrame: clearTimeout,
  btoa, atob, TextDecoder, TextEncoder, URL, URLSearchParams,
  crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (Math.random() * 256) | 0; return a }, randomUUID: () => "00000000-0000-4000-8000-000000000000" },
  Intl,
  // 注意：这里**不传** Promise / Object / Array / Date 等内建 —— 见下面 createContext 的说明
  decodeURIComponent, encodeURIComponent, parseInt, parseFloat, isNaN,
  matchMedia: () => ({ matches: false, media: "", addListener: noop, removeListener: noop, addEventListener: noop, removeEventListener: noop }),
  getComputedStyle: () => ({ getPropertyValue: () => "", length: 0, item: () => "" }),
  createImageBitmap: async () => ({ width: 1, height: 1, close: noop }),
  history: { length: 1, pushState: noop, replaceState: noop },
  CSS: { supports: () => false, escape: (s) => String(s) },
  console: { log: (...a) => logs.push("log: " + a.map(String).join(" ")), warn: (...a) => logs.push("warn: " + a.map(String).join(" ")), error: (...a) => logs.push("error: " + a.map(String).join(" ")), info: noop, debug: noop },
  Text: function () {}, Attr: function () {}, focus: undefined,
  XMLHttpRequest: function () { return { open: noop, send: noop, setRequestHeader: noop } },
  Blob: function () {}, MediaStream: function () {}, HTMLElement: function () {}, Element: function () {},
  Node: function () {}, CSSRule: function () {}, Range: function () {}, Option: function () {}, History: function () {},
  DOMParser: function () {}, Document: function () {}, Window: function () {},
  WebGLRenderingContext: function () {}, WebGL2RenderingContext: function () {},
  MutationObserver: function () { return { observe: noop, disconnect: noop, takeRecords: () => [] } },
  CustomEvent: function () {}, Event: function () {},
}
sb.window = sb; sb.self = sb; sb.top = sb; sb.parent = sb; sb.frames = sb

// vm.createContext(sb) 会在沙箱里生成**独立**的内建（Promise/Object/Array/…）。
// 这样飞林改写 Promise 时只影响它自己，宿主脚本的 await 不会被搞坏。
const ctx = vm.createContext(sb)
vm.runInContext("globalThis.globalThis = globalThis", ctx)

// 顺手校验：宿主 Promise 必须完好
const hostPromiseOk = /\[native code\]/.test(Promise.resolve.toString())
if (!hostPromiseOk) {
  console.error("宿主 Promise 已被污染，无法继续")
  process.exit(9)
}

console.log(`飞林 ${(code.length / 1024).toFixed(0)} KB`)
console.log("=".repeat(60))

if (WITH_CAPTCHA) {
  try {
    vm.runInContext(readFileSync(CAPTCHA, "utf8"), ctx, { timeout: 30000 })
    console.log(`验证码 SDK 已加载，__ALIYUN_CRYPT = ${typeof ctx.__ALIYUN_CRYPT}`)
  } catch (e) {
    console.log(`验证码 SDK 加载失败：${String(e?.message || e).split("\n")[0].slice(0, 160)}`)
  }
}

try {
  vm.runInContext(code, ctx, { timeout: 30000 })
  console.log("飞林已加载")
} catch (e) {
  console.log(`✗ 飞林加载失败：${String(e?.message || e).split("\n")[0].slice(0, 200)}`)
  process.exit(1)
}

if (typeof ctx.FEILIN?.initFeiLin !== "function") {
  console.log(`✗ FEILIN.initFeiLin 不是函数（FEILIN=${typeof ctx.FEILIN}）`)
  process.exit(2)
}

// ---------- 调 initFeiLin ----------
console.log("\n调 initFeiLin(me, cb)...")

const me = {
  https: true,
  cdnServers: [],
  dynamicJsPath: "",
  logs: [],
  initTime: Date.now(),
  feilinLoad: true,
  deviceConfig: null,
  action: "Log1",
  _extend(obj) { Object.assign(this, obj); return this },
}

let cbCalls = 0
let cbPayload = []

// initFeiLin 返回的 Promise 可能一直不 resolve（内部等网络），
// 所以不能 await —— 只把它当「触发」用，靠轮询 window.um.getToken 判断结果。
try {
  const p = ctx.FEILIN.initFeiLin(me, (state, payload) => {
    cbCalls++
    const s = `callback(${state}) ${JSON.stringify(payload)?.slice(0, 300)}`
    cbPayload.push(s)
    console.log("  " + s)
  })
  if (p && typeof p.then === "function") {
    p.then(
      () => console.log("  initFeiLin 已 resolve"),
      (e) => console.log(`  initFeiLin rejected：${String(e?.message || e).slice(0, 160)}`),
    )
  }
} catch (e) {
  console.log(`  initFeiLin 同步抛错：${String(e?.message || e).split("\n")[0].slice(0, 200)}`)
}

// ---------- 等 getToken ----------
// 注意：不能 await 沙箱里的 Promise —— vm 的微任务队列跟宿主不共享，
// 会触发 "unsettled top-level await"。这里用宿主侧的回调计时器轮询。
console.log(`\n等 window.um.getToken 出现（最多 ${WAIT_MS}ms）...`)

const result = await new Promise((resolve) => {
  const t0 = Date.now()
  let lastLog = 0
  let settled = false
  const finish = (payload) => {
    if (settled) return
    settled = true
    resolve(payload)
  }
  // 硬超时兜底：不管轮询链发生什么，到点就收
  setTimeout(() => {
    finish({ token: null, err: "硬超时", um: ctx.window?.um ?? ctx.um })
  }, WAIT_MS + 2000)

  const tick = () => {
    if (settled) return
    const um = ctx.window?.um ?? ctx.um
    if (typeof um?.getToken === "function") {
      let tok = null
      let err = null
      try { tok = um.getToken() } catch (e) { err = String(e?.message || e) }
      return finish({ token: tok, err, um })
    }
    const dt = Date.now() - t0
    if (dt - lastLog > 3000) {
      lastLog = dt
      console.log(`  t+${dt}ms  um=${typeof um}  getToken=${typeof um?.getToken}`)
    }
    if (dt >= WAIT_MS) return finish({ token: null, err: "超时", um })
    setTimeout(tick, 300)
  }
  tick()
})

const token = result.token

console.log("\n--- 结果 ---")
const um2 = result.um
console.log(`  window.um         = ${typeof um2}`)
console.log(`  um.getToken       = ${typeof um2?.getToken}`)
console.log(`  initFeiLin 回调    = ${cbCalls} 次`)
if (token !== null) {
  const s = typeof token === "string" ? token : JSON.stringify(token)
  console.log(`\n✓ deviceToken（${s.length} 字符）：`)
  console.log(`  ${s.slice(0, 400)}${s.length > 400 ? "..." : ""}`)
} else {
  console.log(`\n✗ 没拿到 deviceToken（原因：${result.err}）`)
  console.log("  这是纯 Node 的预期结果 —— 飞林卡在指纹采集阶段。")
  console.log("  要拿 token 请用：node scripts/probe-feilin.mjs")
}

if (logs.length) {
  console.log(`\n页面日志（${logs.length} 条，最后 10 条）：`)
  for (const l of logs.slice(-10)) console.log(`  ${l.slice(0, 200)}`)
}

console.log(`\nme.logs（飞林内部记录）：`)
for (const l of (me.logs || []).slice(-15)) console.log(`  ${JSON.stringify(l)}`)
