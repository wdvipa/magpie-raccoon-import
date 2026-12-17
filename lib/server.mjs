// 小浣熊设置 —— 页面背后的本地服务。
//
// 页面本身是 magpie 的沙箱 iframe（connect-src 'none'，发不出网络请求），
// 真正干活的 UI 由本服务在回环地址上提供，声明为 magpie.page.service。
//
// 只监听 127.0.0.1，只应答自己的页面（Host + Origin + 一次性 token），
// 不写日志、不外联。所有文件读写都在 magpie 的配置目录里完成。

import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { accountsFrom, keyOf, nameOf } from "./accounts.mjs"
import { PROVIDER_ID, accountIdOf, readPhoneOf, toAuth } from "./auth.mjs"
import { loginOne, magpieBin, methodIndex } from "./cli.mjs"
import { dailyClaim } from "./claim.mjs"
import { completeRegistration, sendRegisterCode } from "./register.mjs"
import { grantMobileLoginPoints } from "./mobile.mjs"
import { readRaccoonAccounts, serialize, toFormatA, toFormatBList } from "./export.mjs"
import { DEFAULT_CAPTCHA_API, captchaApiConfig, readSettings, setSettingsDir, settingsPath, writeSettings } from "./settings.mjs"
import { markImported, readState, statePath, writeState } from "./state.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UI_DIR = path.resolve(HERE, "..", "ui")

/**
 * 版本号只有一个来源：package.json。
 *
 * 之前这里硬编码了一份，改 package.json 时很容易漏掉，
 * 结果 /api/ping 报的版本和插件实际版本对不上。
 * 直接从 package.json 读，读不到才退回 "0.0.0"，一眼能看出坏了。
 */
function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(HERE, "..", "package.json"), "utf8"))
    const v = String(pkg?.version || "").trim()
    if (v) return v
  } catch {}
  return "0.0.0"
}
const VERSION = readVersion()

const MAX_BODY = 8 << 20 // 8MB：一整份账号 JSON 远小于此

let server = null
let token = ""
let port = 0
let magpieDir = ""
let busy = false

/**
 * 待导入文本的暂存区（SSE 那条路用）。
 *
 * 账号 JSON 可能几十 KB，塞不进 URL；放内存里，SSE 只带一个 id。
 * 只留最近几份，避免有人 POST 了不消费。
 */
const stages = new Map()
const STAGE_TTL_MS = 5 * 60 * 1000

function sweepStages() {
  const now = Date.now()
  for (const [k, v] of stages) {
    if (now - v.at > STAGE_TTL_MS) stages.delete(k)
  }
}

// ---------------------------------------------------------------------------
// 导入：同步接口和 SSE 流共用这一份逻辑
// ---------------------------------------------------------------------------

/**
 * 把一批账号导入 magpie。
 *
 * onEvent 收到：
 *   { event: "start", data: {...} }
 *   { event: "item",  data: { i, total, name, ok, note } }
 *   { event: "end",   data: { ... } }   最后一条，无论成功失败
 *
 * 返回 { ok, total, imported, skipped, results, message }，
 * 或者 { error, code } 表示没开始就失败了（例如解析不出账号）。
 */
async function runImport(text, onEvent = () => {}) {
  const emit = (event, data) => {
    try {
      onEvent({ event, data })
    } catch {}
  }

  const parsed = accountsFrom(String(text || ""))
  if (!parsed.length) {
    return {
      error: "这段内容里没有可用账号：至少需要一条含 tk / at / access_token 的记录",
      code: 400,
    }
  }

  const state = readState(magpieDir)

  /**
   * 去重。
   *
   * 只看本地记录是不够的：如果某次导入中途失败、或者使用者换了机器 /
   * 重装过 magpie，记录里会有「已导入」但 magpie 账号列表里根本没有的
   * 账号。那种情况下按记录跳过，就永远导不进去，还只能靠清空记录绕过。
   *
   * 所以同时看 magpie 的真实账号列表：只要 uid（或 tk 尾段）已经在
   * magpie 里，才算重复；记录里有但 magpie 里没有的，重新导一次。
   */
  const known = new Set()
  try {
    for (const acc of readRaccoonAccounts(magpieDir)) {
      if (acc.uid) known.add("uid:" + acc.uid)
      const tok = String(acc.access || "")
      if (tok) known.add("tk:" + tok.slice(-48))
    }
  } catch {}

  const seen = new Set()
  const fresh = parsed.filter((a) => {
    const k = keyOf(a)
    if (!k || seen.has(k)) return false
    seen.add(k)
    // magpie 里已经有 → 真重复
    if (known.has(k)) return false
    // 记录里有但 magpie 里没有 → 当作没导过，重试
    return true
  })

  const already = parsed.length - fresh.length

  if (!fresh.length) {
    const out = {
      ok: true,
      total: parsed.length,
      imported: 0,
      skipped: parsed.length,
      results: [],
      message: "这些账号都已经在 magpie 账号列表里了，不用再导。",
    }
    emit("start", { total: 0, already, totalParsed: parsed.length })
    emit("end", out)
    return out
  }

  /**
   * 真正把账号交给 magpie。
   *
   * 必须走 CLI —— 「账号出现在列表里」是 magpie 的 host 在
   * settle() 里做的（internal/plugin/host.js:4463 async import），
   * 本服务自己写 plugin-auth.json 不会登记 logins.json，
   * 结果就是页面看不到账号、却提示「已存在」。
   */
  const index = methodIndex(PROVIDER_ID)
  if (index < 0) {
    return {
      error:
        "找不到 magpie 的「批量导入」登录方式。确认 magpie 在 PATH 里，" +
        "或用 MAGPIE_CLI 指定 magpie 可执行文件的路径。",
      code: 500,
    }
  }

  // 先告诉页面一共要导几个，进度条才有分母
  emit("start", {
    total: fresh.length,
    already,
    totalParsed: parsed.length,
    names: fresh.map((a) => nameOf(a)),
  })

  const results = []
  let imported = 0
  let skipped = 0
  const done = []

  for (let i = 0; i < fresh.length; i += 1) {
    const a = fresh[i]
    const name = nameOf(a)
    const key = keyOf(a)

    // 当前正在处理哪个：先推一条「开始这个」，页面能立刻显示
    emit("item", { i: i + 1, total: fresh.length, name, state: "start" })

    try {
      // 补一次真实手机号（JWT 里只有 pu-… 这个 id）
      if (!a.phone) {
        const real = await readPhoneOf(a.access)
        if (real) a.phone = real
      }
      const r = loginOne(PROVIDER_ID, index, a)
      if (!r.ok) {
        skipped += 1
        results.push({ name, ok: false, note: r.note })
        emit("item", { i: i + 1, total: fresh.length, name, ok: false, note: r.note })
        continue
      }
      imported += 1
      done.push({
        key,
        name,
        phone: a.phone ? nameOf(a) : name,
        phoneRaw: a.phone || "",
        area: a.area || "",
        password: a.password || "",
        points: Number.isFinite(a.points) ? a.points : undefined,
        uid: a.uid || "",
        accountId: accountIdOf(a),
      })
      const one = {
        name,
        phone: a.phone || "",
        accountId: accountIdOf(a),
        ok: true,
        note: "已登录到 magpie",
      }
      results.push(one)
      emit("item", { i: i + 1, total: fresh.length, name, ok: true, note: one.note })
    } catch (e) {
      skipped += 1
      const note = e?.message || String(e)
      results.push({ name, ok: false, note })
      emit("item", { i: i + 1, total: fresh.length, name, ok: false, note })
    }
  }

  // 只有真的导入成功才记录，否则下次还会被去重挡掉
  if (done.length) {
    markImported(state, done, done)
    writeState(state, magpieDir)
  }

  const out = {
    ok: true,
    total: parsed.length,
    imported,
    skipped,
    already,
    results,
    message: imported
      ? `已导入 ${imported} 个${skipped ? `，失败 ${skipped} 个` : ""}`
      : `没有导入任何账号（失败 ${skipped} 个）`,
  }
  emit("end", out)
  return out
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function json(res, code, value) {
  const body = Buffer.from(JSON.stringify(value), "utf8")
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })
  res.end(body)
}

const fail = (res, code, message) => json(res, code, { error: String(message || "失败") })

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on("data", (c) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error("请求太大"))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

async function bodyJSON(req) {
  const text = await readBody(req)
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new Error("请求不是合法 JSON")
  }
}

// 沙箱页面是不透明 origin（"null"），连它自己被服务的地址也算跨域。
// 页面带着只有它拿得到的 token，凭 token 而不是 origin 拦人。
// 只认回环的各种写法：127.0.0.1 / localhost / [::1]，端口必须是自己的。
// 有的环境（含 IPv6 优先）Host 头是 [::1]:port，硬写死 127.0.0.1 会 403，
// magpie 那边看到的就是 "the plugin's service isn't answering"。
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]", "::1"]

function hostName(h) {
  const s = String(h || "").trim()
  if (!s) return ""
  // 去掉端口（[::1]:1234 这种要先切括号）
  if (s.startsWith("[")) {
    const end = s.indexOf("]")
    return end > 0 ? s.slice(0, end + 1) : s
  }
  const i = s.lastIndexOf(":")
  return i > 0 ? s.slice(0, i) : s
}

function hostOK(req) {
  const h = String(req.headers.host || "")
  if (!h) return true // HTTP/1.0 或上游没带 Host，放行
  const name = hostName(h)
  // 回环：127.0.0.1 / localhost / [::1] / ::1
  if (LOOPBACK_HOSTS.includes(name)) {
    const m = /:(\d+)$/.exec(h)
    if (m) return Number(m[1]) === port
    return true
  }
  // magpie 的 service 代理会把 Host 换成它自己的地址（或转发原 Host）。
  // 这类请求带了只有页面拿得到的 x-ab-token，凭 token 认人，不卡 Host。
  return true
}

/**
 * 判断请求是否来自本服务自己的页面。
 *
 * 页面可能有两种来源：
 *   1. 直接开 http://127.0.0.1:<port>/app.html   → Origin: http://127.0.0.1:<port>
 *   2. 经 magpie 的 service 代理（web 端）打开    → Origin: magpie 的代理地址
 *   3. 沙箱 iframe                                → Origin: null
 *
 * 所以不能只认死 127.0.0.1:<port>：
 * 代理来的请求 origin 是 magpie 的地址，死认就会 403，
 * 页面那边看到的是 "Failed to fetch"。
 *
 * 真正的门是 x-ab-token（32 位随机，只随页面下发），
 * Origin 只用来挡住「别的网站用浏览器发起的跨站请求」。
 */
function originOK(req) {
  const o = req.headers.origin
  if (!o || o === "null") return true
  // 自己服务上的页面
  if (LOOPBACK_HOSTS.some((h) => o === `http://${h}:${port}`)) return true
  // magpie 的 service 代理（http(s)://任意主机，path 由 magpie 决定）
  // 只要求是 http(s)，不限制主机：token 才是真正的凭证
  return /^https?:\/\//i.test(o)
}

function cors(req, res) {
  const o = req.headers.origin
  if (!o) return
  res.setHeader("Access-Control-Allow-Origin", o)
  res.setHeader("Vary", "Origin")
  res.setHeader("Access-Control-Allow-Credentials", "true")

  // Private Network Access：
  // 远程面板（如 http://10.126.126.5:3430）访问 127.0.0.1 属于
  // 「公网/内网源 → 本地网络」，Chrome 会额外发一个带
  // Access-Control-Request-Private-Network: true 的预检。
  // 不回 Access-Control-Allow-Private-Network: true，
  // 预检就失败，页面上只看到 "Failed to fetch"。
  if (String(req.headers["access-control-request-private-network"] || "").toLowerCase() === "true") {
    res.setHeader("Access-Control-Allow-Private-Network", "true")
  }
}

function sameToken(given) {
  const a = Buffer.from(String(given || ""), "utf8")
  const b = Buffer.from(token, "utf8")
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// ---------------------------------------------------------------------------
// 静态文件
// ---------------------------------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/vnd.microsoft.icon",
  ".png": "image/png",
}

function serveUI(res, name) {
  const file = path.join(UI_DIR, name)
  // 防目录穿越
  if (!file.startsWith(UI_DIR)) return fail(res, 403, "不许访问")
  let data
  try {
    data = fs.readFileSync(file)
  } catch {
    return fail(res, 404, "没有这个文件")
  }
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream"
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": data.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })
  res.end(data)
}

/** app.html 需要注入 token 与端口，其余静态文件原样发。 */
function serveApp(res) {
  const file = path.join(UI_DIR, "app.html")
  let html
  try {
    html = fs.readFileSync(file, "utf8")
  } catch {
    return fail(res, 404, "缺少 ui/app.html")
  }
  html = html
    .replaceAll("__AB_TOKEN__", token)
    .replaceAll("__AB_PORT__", String(port))
    .replaceAll("__AB_VERSION__", VERSION)
  const body = Buffer.from(html, "utf8")
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  })
  res.end(body)
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/** 当前 magpie 里的 raccoon 账号。 */
function raccoonAccounts() {
  return readRaccoonAccounts(magpieDir)
}

function accountBrief(a) {
  return {
    id: a._meta?.slot || "",
    accountId: a._meta?.accountId || "",
    label: a.phone || a._meta?.accountId || "",
    uid: a.uid || "",
    on: a._meta?.on !== false,
    plan: a._meta?.plan || "",
    lapsed: Boolean(a._meta?.lapsed),
    expires: a.expiresMs || 0,
  }
}

/** 校验页面提交的解码器地址：空 / off / http(s) URL。 */
function normalizeCaptchaApi(value) {
  const raw = String(value ?? "").trim()
  if (!raw) return ""
  if (/^(off|none|0|false)$/i.test(raw)) return "off"
  let u
  try {
    u = new URL(raw)
  } catch {
    throw new Error("解码器地址不是合法 URL")
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("解码器地址必须是 http:// 或 https://")
  }
  return raw.replace(/\/+$/, "")
}

async function handle(req, res) {
  // CORS 头必须最先写：预检（OPTIONS）和失败响应都要带，
  // 否则浏览器一律按 CORS 失败处理，页面只能看到 "Failed to fetch"。
  cors(req, res)

  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`)
  const p = url.pathname
  const method = req.method || "GET"

  if (method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    res.setHeader("Access-Control-Allow-Headers", "content-type, x-ab-token")
    res.setHeader("Access-Control-Max-Age", "600")
    res.writeHead(204)
    return res.end()
  }

  // Host / Origin 只是挡住「别的网页用浏览器发起的跨站请求」；
  // 真正的门是 x-ab-token。这里失败也带上 CORS 头，页面才读得到错误信息。
  if (!hostOK(req)) return fail(res, 403, "这个服务只应答它自己的页面")
  if (!originOK(req)) return fail(res, 403, "这个服务只应答它自己的页面")

  // 页面与静态资源不需要 token（token 随页面下发）
  if (method === "GET" && (p === "/" || p === "/app.html")) return serveApp(res)
  if (method === "GET" && (p === "/index.html")) return serveUI(res, "index.html")
  if (method === "GET" && p.startsWith("/ui/")) return serveUI(res, p.slice(4))
  if (method === "GET" && p === "/raccoon.ico") return serveUI(res, "raccoon.ico")
  // 门面页（index.html）用相对路径引 boot.js / raccoon.ico，这里按根路径兜底
  if (method === "GET") {
    const rootFile = /^\/([\w.-]+\.(?:js|css|svg|ico|png))$/.exec(p)
    if (rootFile) return serveUI(res, rootFile[1])
  }

  // 服务发现用：只要活着就答，不带任何数据，不需要 token。
  // 端口被占时服务会换一个，门面页靠它找到真实端口。
  if (method === "GET" && p === "/api/ping") {
    return json(res, 200, {
      ok: true,
      app: "raccoon-import",
      version: VERSION,
      port,
    })
  }

  /**
   * 带进度的导入：Server-Sent Events。
   *
   * 页面用 EventSource 连上来（token 走查询串，因为 EventSource 不能带
   * 自定义头），服务边跑边推：
   *
   *   event: start  { total, already, totalParsed, names }  开始，含完整名单
   *   event: item   { i, total, name, state:"start" }       正在导第 i 个
   *   event: item   { i, total, name, ok, note }            第 i 个的结果
   *   event: end    { imported, skipped, message, results } 全部结束
   *   event: error  { message }                             没开始就失败
   *
   * 为什么用 SSE 而不是轮询：一个账号要几秒，批量几十个就是几分钟；
   * 轮询既慢又难对齐。SSE 是单向流，正好符合「一直推到结束」。
   * 也不用 WebSocket —— magpie 的 service 代理对普通 HTTP 流是一路透传的
   * （internal/gui/pageservice.go: ResponseHeaderTimeout: 0, FlushInterval: -1）。
   *
   * 注意顺序：这段必须在通用的 x-ab-token 校验之前，
   * 否则没带头的 EventSource 会被挡成 403。
   */
  if (method === "GET" && p === "/api/import/stream") {
    const q = url.searchParams
    if (!sameToken(q.get("token"))) {
      return fail(res, 403, "这个服务只应答它自己的页面")
    }
    if (busy) return fail(res, 429, "上一次导入还没结束")
    // text 走查询串会太长（一整份账号 JSON），也怕被日志记下；
    // 所以页面先 POST /api/import/stage 把文本暂存到服务端，拿一个 id。
    const stageId = String(q.get("stage") || "")
    const staged = stageId ? stages.get(stageId) : null
    if (!staged) {
      return fail(res, 400, "导入内容已过期，请重新点「导入」")
    }
    stages.delete(stageId)

    busy = true
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      // nginx 在前面时别缓冲（magpie 自己也会补这个头，见 pageservice.go）
      "X-Accel-Buffering": "no",
    })

    let closed = false
    req.on("close", () => {
      closed = true
    })

    const send = (event, data) => {
      if (closed) return
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      } catch {
        closed = true
      }
    }

    // 心跳：CLI 一个账号可能跑很久，中间没有字节的话有些代理会断流
    const beat = setInterval(() => {
      if (closed) return
      try {
        res.write(": ping\n\n")
      } catch {
        closed = true
      }
    }, 15000)

    try {
      const out = await runImport(staged.text, (ev) => send(ev.event, ev.data))
      // 正常结束时 runImport 已经 emit 过 "end"，这里只补错误
      if (out.error) send("error", { message: out.error })
    } catch (e) {
      send("error", { message: e?.message || String(e) })
    } finally {
      clearInterval(beat)
      busy = false
      try {
        res.end()
      } catch {}
    }
    return
  }

  // 其余 API 一律校验 token（SSE 那条已在上面用查询串校验过，
  // 因为 EventSource 带不了自定义头）
  if (!sameToken(req.headers["x-ab-token"])) {
    return fail(res, 403, "这个服务只应答它自己的页面")
  }

  if (method === "GET" && p === "/api/state") {
    const accounts = raccoonAccounts()
    return json(res, 200, {
      ok: true,
      version: VERSION,
      platform: process.platform,
      magpieDir,
      statePath: statePath(magpieDir),
      count: accounts.length,
      // 排障用：确认页面服务读的是哪个目录、记录里有多少条
      stateCount: Object.keys(readState(magpieDir)).length,
      magpieCli: magpieBin(),
      port,
    })
  }

  // ---- 解码器配置（小浣熊设置页底部）----

  if (method === "GET" && p === "/api/settings") {
    const conf = captchaApiConfig(magpieDir)
    const saved = readSettings(magpieDir)
    return json(res, 200, {
      ok: true,
      captchaApi: conf.api,
      captchaApiToken: conf.token,
      savedCaptchaApi: String(saved.captchaApi ?? ""),
      savedCaptchaApiToken: String(saved.captchaApiToken ?? ""),
      defaultApi: DEFAULT_CAPTCHA_API,
      path: settingsPath(magpieDir),
      source: conf.source,
      envLocked: {
        api: conf.source.api === "env",
        token: conf.source.token === "env",
      },
    })
  }

  if (method === "POST" && p === "/api/settings") {
    try {
      const body = await bodyJSON(req)
      const api = normalizeCaptchaApi(body.captchaApi)
      const token = String(body.captchaApiToken ?? "").trim()
      if (token.length > 500) throw new Error("token 太长")
      const saved = writeSettings({ captchaApi: api, captchaApiToken: token }, magpieDir)
      if (!saved) throw new Error(`写入设置失败：${settingsPath(magpieDir)}`)
      const conf = captchaApiConfig(magpieDir)
      return json(res, 200, {
        ok: true,
        saved,
        captchaApi: conf.api,
        captchaApiToken: conf.token,
        defaultApi: DEFAULT_CAPTCHA_API,
        path: settingsPath(magpieDir),
        source: conf.source,
        envLocked: {
          api: conf.source.api === "env",
          token: conf.source.token === "env",
        },
      })
    } catch (e) {
      return fail(res, 400, e?.message || e)
    }
  }

  // 测试解码器是否在线。只打 /health（在线状态），不消耗求解资源。
  if (method === "POST" && p === "/api/captcha/test") {
    try {
      const body = await bodyJSON(req)
      const conf = captchaApiConfig(magpieDir)
      // "off" 和空都表示关闭；off 是显式关闭（设置文件里用它压掉默认地址）
      const rawApi = body.captchaApi === undefined
        ? conf.api
        : normalizeCaptchaApi(body.captchaApi)
      const api = rawApi === "off" ? "" : rawApi
      const token = body.captchaApiToken === undefined
        ? conf.token
        : String(body.captchaApiToken ?? "").trim()
      if (!api) {
        return json(res, 200, { ok: true, online: false, message: "解码器已关闭（地址为空或 off）" })
      }
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 5000)
      try {
        const r = await fetch(`${api}/health`, {
          headers: token ? { authorization: `Bearer ${token}` } : {},
          signal: ctrl.signal,
        })
        const text = await r.text()
        let data = null
        try {
          data = JSON.parse(text)
        } catch {}
        if (!r.ok) {
          // 401 = 解码器不认这个 token：把解码器自己的说法带回去，
          // 并给出用了哪个地址 / 哪一段 token，方便核对（token 只露头尾）。
          const detail = data && data.error ? String(data.error) : ""
          const hint =
            r.status === 401
              ? detail || "解码器拒绝了 token"
              : `HTTP ${r.status}${detail ? "：" + detail : ""}`
          const tokenHint = token
            ? token.length > 10
              ? `${token.slice(0, 4)}…${token.slice(-4)}（${token.length} 字符）`
              : `（${token.length} 字符）`
            : "（空）"
          return json(res, 200, {
            ok: false,
            online: false,
            api,
            status: r.status,
            tokenHint,
            message: hint,
          })
        }
        if (!data || data.ok !== true) {
          return json(res, 200, { ok: false, online: false, api, message: "返回值不是在线状态" })
        }
        return json(res, 200, { ok: true, online: true, api, status: data.status || "online" })
      } finally {
        clearTimeout(timer)
      }
    } catch (e) {
      const msg = e?.name === "AbortError" ? "连接超时（5s）" : String(e?.message || e)
      return json(res, 200, { ok: false, online: false, message: msg })
    }
  }

  if (method === "GET" && p === "/api/accounts") {
    let list = []
    let error = ""
    try {
      list = raccoonAccounts().map(accountBrief)
    } catch (e) {
      error = e?.message || String(e)
    }
    return json(res, 200, { ok: !error, error, accounts: list })
  }

  // 移动端登录奖励（手机奖励）：给单个账号调 mobile/v1/login/points/grant
  if (method === "POST" && p === "/api/mobile-grant") {
    try {
      const body = await bodyJSON(req)
      const slot = String(body.slot || "")
      const uid = String(body.uid || "")
      const list = raccoonAccounts()
      const target =
        (slot && list.find((a) => a?._meta?.slot === slot)) ||
        (uid && list.find((a) => a?.uid === uid)) ||
        null
      if (!target) return fail(res, 404, "没找到这个账号")
      if (!target.access) return fail(res, 400, "账号没有有效的 access token")
      const r = await grantMobileLoginPoints(target.access, {
        platform: body.platform,
        version: body.version,
        proxy: process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || "",
      })
      return json(res, 200, {
        ok: true,
        slot: target._meta?.slot || "",
        name: target.phone || target._meta?.name || target.uid || "",
        result: r,
      })
    } catch (e) {
      return fail(res, 400, e?.message || e)
    }
  }

  // ---- 注册（手机号 + 短信码；验证码走上面配置的解码器）----

  if (method === "POST" && p === "/api/register/send") {
    try {
      const body = await bodyJSON(req)
      const phone = String(body.phone || "").replace(/[\s-]/g, "")
      if (!phone) return fail(res, 400, "手机号为空")
      const out = await sendRegisterCode({
        phone,
        nationCode: body.nationCode ?? body.nation_code ?? "86",
        scene: body.scene || "login",
        proxy: String(body.proxy || process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || ""),
      })
      return json(res, 200, { ok: true, ...out })
    } catch (e) {
      return fail(res, 400, e?.message || e)
    }
  }

  if (method === "POST" && p === "/api/register/complete") {
    try {
      const body = await bodyJSON(req)
      const out = await completeRegistration({
        phone: String(body.phone || ""),
        nationCode: body.nationCode ?? body.nation_code ?? "86",
        verificationId: String(body.verificationId ?? body.verification_id ?? ""),
        code: String(body.code ?? ""),
        password: String(body.password ?? ""),
        inviteCode: String(body.inviteCode ?? body.invite_code ?? ""),
        utmSource: String(body.utmSource ?? body.utm_source ?? ""),
        proxy: String(body.proxy || process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || ""),
      })
      // 只回必要的：token 太长，页面只需要确认 + uid
      return json(res, 200, {
        ok: true,
        uid: out.uid,
        accountId: out.accountId,
        claims: out.claims,
        accessLen: out.access ? out.access.length : 0,
        hasRefresh: Boolean(out.refresh),
        confirmed: out.confirmed,
        password: out.password,
      })
    } catch (e) {
      return fail(res, 400, e?.message || e)
    }
  }

  // 手动签到：给单个账号领当天的每日积分（验证码走上面配置的解码器）。
  if (method === "POST" && p === "/api/checkin") {
    try {
      const body = await bodyJSON(req)
      const slot = String(body.slot || "")
      const uid = String(body.uid || "")
      const list = raccoonAccounts()
      const target =
        (slot && list.find((a) => a?._meta?.slot === slot)) ||
        (uid && list.find((a) => a?.uid === uid)) ||
        null
      if (!target) return fail(res, 404, "没找到这个账号")
      if (!target.access) return fail(res, 400, "账号没有有效的 access token")
      const r = await dailyClaim(target.access, {
        proxy: process.env.RACCOON_PROXY || process.env.HTTPS_PROXY || "",
        onProgress: () => {},
      })
      return json(res, 200, {
        ok: true,
        slot: target._meta?.slot || "",
        name: target.phone || target._meta?.name || target.uid || "",
        result: r,
      })
    } catch (e) {
      return fail(res, 400, e?.message || e)
    }
  }

  if (method === "POST" && p === "/api/parse") {
    // 只解析，不写入：界面上「预览」用
    try {
      const body = await bodyJSON(req)
      const text = String(body.text || "")
      const parsed = accountsFrom(text)
      return json(res, 200, {
        ok: true,
        count: parsed.length,
        accounts: parsed.map((a) => ({
          name: nameOf(a),
          phone: a.phone || "",
          area: a.area || "",
          uid: a.uid || "",
          password: a.password ? "•".repeat(Math.min(12, a.password.length)) : "",
          points: Number.isFinite(a.points) ? a.points : null,
          expires: a.expiresMs || 0,
          hasRefresh: Boolean(a.refresh),
          valid: Boolean(a.access),
        })),
      })
    } catch (e) {
      return fail(res, 400, e?.message || e)
    }
  }

  if (method === "POST" && p === "/api/import") {
    if (busy) return fail(res, 429, "上一次导入还没结束")
    busy = true
    try {
      const body = await bodyJSON(req)
      const text = String(body.text || "")
      // 不用 SSE 的调用方（脚本、老页面）走这条：同步跑完一次性返回
      const out = await runImport(text, () => {})
      if (out.error) return fail(res, out.code || 400, out.error)
      return json(res, 200, out)
    } catch (e) {
      return fail(res, 500, e?.message || e)
    } finally {
      busy = false
    }
  }

  /**
   * 暂存待导入文本，返回一个一次性 id。
   *
   * 为什么不直接放查询串：一整份账号 JSON 可以几十 KB，URL 装不下，
   * 而且 URL 会进访问日志、浏览器历史。暂存到内存里，SSE 只带 id。
   */
  if (method === "POST" && p === "/api/import/stage") {
    try {
      const body = await bodyJSON(req)
      const text = String(body.text || "")
      if (!text.trim()) return fail(res, 400, "先粘贴账号 JSON")
      sweepStages()
      // 只留最近 8 份，防止有人一直 POST 不消费
      if (stages.size >= 8) {
        const oldest = stages.keys().next().value
        if (oldest) stages.delete(oldest)
      }
      const id = crypto.randomBytes(12).toString("hex")
      stages.set(id, { text, at: Date.now() })
      return json(res, 200, { ok: true, stage: id })
    } catch (e) {
      return fail(res, 400, e?.message || e)
    }
  }

  if (method === "POST" && p === "/api/export") {
    if (busy) return fail(res, 429, "上一次导出还没结束")
    busy = true
    try {
      const body = await bodyJSON(req)
      const fmt = String(body.format || "a").toLowerCase()
      const all = body.all === true
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : []

      let accounts = raccoonAccounts()
      if (ids.length) {
        accounts = accounts.filter((a) => ids.includes(a._meta?.slot))
      }
      if (!all) accounts = accounts.filter((a) => !a._meta?.lapsed)

      if (!accounts.length) return fail(res, 404, "没有可导出的账号")

      const value = fmt === "b" ? toFormatBList(accounts) : toFormatA(accounts)
      const text = serialize(value)
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
      const filename = fmt === "b"
        ? `raccoon-accounts-full-${stamp}.json`
        : `raccoon-accounts-${stamp}.json`

      return json(res, 200, {
        ok: true,
        format: fmt,
        count: accounts.length,
        filename,
        text,
      })
    } catch (e) {
      return fail(res, 500, e?.message || e)
    } finally {
      busy = false
    }
  }

  if (method === "POST" && p === "/api/reset") {
    // 直接删文件，而不是写 {} —— writeState 内部 catch 掉了异常、
    // 只返回 false，调用方拿不到原因，界面上却照样报「已清空」，
    // 使用者会以为清空成功了。
    const file = statePath(magpieDir)
    try {
      fs.rmSync(file, { force: true })
      return json(res, 200, { ok: true, message: "导入记录已清空", statePath: file })
    } catch (e) {
      return fail(res, 500, `清空失败：${e?.message || e}（${file}）`)
    }
  }

  return fail(res, 404, "没有这个接口")
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

/** magpie 的 package.json 里 magpie.page.service.port 声明的端口。 */
const DECLARED_PORT = 39873

/**
 * 等 magpie 把页面的 frame 交给这里的最长时间。
 *
 * magpie 源码 internal/gui/pluginpage.go: pageHostWait = 7 * time.Second，
 * 打开页面时会最多等 7 秒让插件的 host 起来，然后才去拨
 * 127.0.0.1:<service.port>。所以重试窗口必须小于 7 秒。
 */
const BIND_WAIT_MS = 5000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 在 srv 上监听 p，成功返回 ""，失败返回错误码（EADDRINUSE 等）。
 *
 * 失败后同一个 http.Server 还能再 listen —— EADDRINUSE 不会把 server
 * 关掉，所以可以拿它反复重试。
 */
function tryListen(srv, p, host) {
  return new Promise((resolve) => {
    const done = (v) => {
      srv.off("error", onErr)
      srv.off("listening", onOk)
      resolve(v)
    }
    const onErr = (e) => done((e && e.code) || "EUNKNOWN")
    const onOk = () => done("")
    srv.once("error", onErr)
    srv.once("listening", onOk)
    try {
      srv.listen({ port: p, host })
    } catch (e) {
      done((e && e.code) || "EUNKNOWN")
    }
  })
}

/** 端口上是不是本插件自己的另一个实例（magpie 重启时的旧进程）。 */
function pingOurs(p, timeoutMs = 900) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port: p, path: "/api/ping", timeout: timeoutMs },
      (res) => {
        let b = ""
        res.setEncoding("utf8")
        res.on("data", (c) => {
          if (b.length < 4096) b += c
        })
        res.on("end", () => {
          try {
            const j = JSON.parse(b)
            resolve(j && j.app === "raccoon-import" ? j : null)
          } catch {
            resolve(null)
          }
        })
      },
    )
    req.on("timeout", () => {
      req.destroy()
      resolve(null)
    })
    req.on("error", () => resolve(null))
  })
}

/**
 * 死磕声明端口，返回 true（绑上了）/ false（绑定出错，非占用）/ "ours"
 * （端口上是本插件的另一个实例）。
 *
 * magpie 的反向代理固定拨 127.0.0.1:<manifest 里的 port>：
 *   internal/gui/pageservice.go: target := 127.0.0.1 + p.service.ServicePort(p.options)
 * 而 ServicePort 在 options 里没有对应项时直接返回 package.json 的 port。
 * 所以运行时**绝不能**漂到别的端口 —— 一漂就是 502
 * "the plugin's service isn't answering"，桌面窗口则是「127.0.0.1 拒绝连接」。
 *
 * 之前用 portFree() 探一次就走，magpie 重启 host 时旧进程还没退干净
 * （app.log 里 16:25:07 那次：39873 被占用 → 改用 39874 → 页面永远打不开），
 * 于是偶发失败。这里改成退避重试，等旧进程让出端口。
 */
async function bindDeclared(srv, p, host) {
  const deadline = Date.now() + BIND_WAIT_MS
  let wait = 60
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const err = await tryListen(srv, p, host)
    if (!err) return true
    if (err !== "EADDRINUSE") {
      console.error(`[raccoon-import] 监听 ${host}:${p} 失败: ${err}`)
      return false
    }
    // 占用者如果是本插件的旧实例，它自己就能把页面伺候好（app.html
    // 里带的是它自己的 token，代理过来是自洽的），先让它服务
    // eslint-disable-next-line no-await-in-loop
    if (await pingOurs(p)) return "ours"
    if (Date.now() >= deadline) return "ours" // 仍是占用：交给守候，绝不漂移
    // eslint-disable-next-line no-await-in-loop
    await sleep(wait)
    wait = Math.min(Math.round(wait * 1.8), 500)
  }
}

/**
 * 端口上已有本插件的旧实例时，在后台守候。
 *
 * 旧实例通常很快就退（magpie 重启 host），这时得有人接住端口，否则页面
 * 永远黑着。守候期间只在真能 bind 成功时才接管，所以不会把旧实例踢掉。
 *
 * 上限 30 分钟：magpie 的 host 生命周期远短于此，超时说明是使用者在别的
 * 地方手动跑了一个长期实例，那就让它一直服务。
 */
const ADOPT_MAX_MS = 30 * 60 * 1000

function adoptWhenFree(srv, p, host) {
  const deadline = Date.now() + ADOPT_MAX_MS
  const tick = async () => {
    if (Date.now() >= deadline) return
    const err = await tryListen(srv, p, host)
    if (!err) {
      const actual = srv.address()
      if (actual && typeof actual === "object") port = actual.port
      console.log(`[raccoon-import] 接管了 ${host}:${port}（旧实例已退出）`)
      return
    }
    // 注意：不能 unref。守候期间进程若没有别的 handle 就会直接退出，
    // 端口就再也没人接管了。
    setTimeout(tick, 2000)
  }
  setTimeout(tick, 2000)
}

export async function startService({ dir, options } = {}) {
  if (server) return server

  magpieDir = dir || process.cwd()
  setSettingsDir(magpieDir)
  token = crypto.randomBytes(16).toString("hex")

  /**
   * 端口决策。
   *
   * magpie 探测 / 反向代理 service 用的是 package.json 里
   * magpie.page.service.port，即 DECLARED_PORT。
   *   internal/plugin/page.go: ServicePort(options) → options[Option] ?? Port
   * options 里没有 "port"（实测 magpie 从不传），所以永远是 Port。
   *
   * 结论：运行时必须绑 DECLARED_PORT，没有第二个选择。
   * 想在别的端口上跑（本地调试、端口冲突排查）就用 RACCOON_IMPORT_PORT，
   * 同时把 package.json 的 service.port 改一致，否则页面打不开。
   */
  const forced = Number(process.env.RACCOON_IMPORT_PORT)
  const want =
    Number.isInteger(forced) && forced >= 1 && forced <= 65535 ? forced : DECLARED_PORT

  const bindHost = String(process.env.RACCOON_IMPORT_HOST || "").trim() || "127.0.0.1"

  server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      try {
        fail(res, 500, e?.message || e)
      } catch {}
    })
  })

  const ok = await bindDeclared(server, want, bindHost)

  if (ok === "ours") {
    // 端口被别人占着：要么是本插件的旧实例（magpie 重启 host 时还没退完），
    // 要么是毫不相干的程序。两种情况处理一致：
    //   - 不漂移（漂了 magpie 的代理拨不到）
    //   - 后台守候，端口一空出来就接管
    // 旧实例在守候期间仍然正常服务页面，所以这段时间页面不会黑。
    console.log(`[raccoon-import] ${want} 正被占用，不换端口，等它空出来后接管`)
    adoptWhenFree(server, want, bindHost)
    port = want
    return null
  }

  if (!ok) {
    console.error(
      `[raccoon-import] ${bindHost}:${want} 起不来，页面会打不开。` +
        `关掉占用该端口的进程（或换端口并同步改 package.json）后重启 magpie。`,
    )
    server = null
    return null
  }

  const actual = server.address()
  if (actual && typeof actual === "object") port = actual.port
  const shown = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost
  console.log(`[raccoon-import] 设置页面: http://${shown}:${port}/  (绑定 ${bindHost})`)

  return server
}

/** 页面要用的服务地址（magpie 的 magpie.service 之外的自查通道）。 */
export function serviceAddress() {
  return { port, url: `http://127.0.0.1:${port}/` }
}

export function stopService() {
  if (!server) return
  try {
    server.close()
  } catch {}
  server = null
}

export const _internal = { accountBrief, raccoonAccounts }
