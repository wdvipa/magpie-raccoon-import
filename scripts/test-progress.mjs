// 验证带进度的导入：SSE 事件序列、暂存、去重、失败处理。
//
// 用法：node scripts/test-progress.mjs
import { spawn } from "node:child_process"
import http from "node:http"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const PORT = Number(process.env.RACCOON_TEST_PORT) || 39897

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed += 1
}

/** 造一个 JWT，sub 决定 uid。 */
function jwt(sub) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc({ sub })}.sig`
}

function req(port, p, { method = "GET", token, body } = {}) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : JSON.stringify(body)
    const headers = { Origin: "null" }
    if (token) headers["x-ab-token"] = token
    if (data) {
      headers["content-type"] = "application/json"
      headers["content-length"] = Buffer.byteLength(data)
    }
    const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      let b = ""
      res.setEncoding("utf8")
      res.on("data", (c) => (b += c))
      res.on("end", () => {
        let j = null
        try {
          j = JSON.parse(b)
        } catch {}
        resolve({ code: res.statusCode, body: b, json: j })
      })
    })
    r.on("error", () => resolve({ code: 0, body: "", json: null }))
    if (data) r.write(data)
    r.end()
  })
}

/** 读 SSE，按 { event, data } 收事件，直到 end/error 或超时。 */
function sse(port, p, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const events = []
    const r = http.request(
      { host: "127.0.0.1", port, path: p, method: "GET", headers: { Origin: "null" } },
      (res) => {
        let buf = ""
        res.setEncoding("utf8")
        res.on("data", (c) => {
          buf += c
          // 事件块以空行分隔
          let idx
          while ((idx = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, idx)
            buf = buf.slice(idx + 2)
            let ev = "message"
            const dataLines = []
            for (const line of chunk.split("\n")) {
              if (line.startsWith(":")) continue // 心跳
              if (line.startsWith("event:")) ev = line.slice(6).trim()
              else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim())
            }
            if (!dataLines.length) continue
            let data = null
            try {
              data = JSON.parse(dataLines.join("\n"))
            } catch {}
            events.push({ event: ev, data })
            if (ev === "end" || ev === "error") {
              r.destroy()
              resolve({ events, head: res.statusCode })
              return
            }
          }
        })
        res.on("end", () => resolve({ events, head: res.statusCode }))
      },
    )
    r.on("error", () => resolve({ events, head: 0 }))
    r.setTimeout(timeoutMs, () => {
      r.destroy()
      resolve({ events, head: 0 })
    })
    r.end()
  })
}

// ---------------------------------------------------------------- 起服务

const dir = mkdtempSync(path.join(tmpdir(), "raccoon-progress-"))
writeFileSync(path.join(dir, "plugin-auth.json"), "{}", "utf8")
writeFileSync(path.join(dir, "logins.json"), "[]", "utf8")
writeFileSync(path.join(dir, "raccoon-import-state.json"), "{}", "utf8")

const env = {
  ...process.env,
  RACCOON_IMPORT_HOST: "127.0.0.1",
  RACCOON_IMPORT_PORT: String(PORT),
  RACCOON_TEST_DIR: dir,
  MAGPIE_CLI: path.join(ROOT, "scripts", "_fake-magpie.mjs"),
  FAKE_MAGPIE_DIR: dir,
  FAKE_MAGPIE_LOG: path.join(dir, "fake.log"),
}

const svc = spawn(process.execPath, [path.join(ROOT, "scripts", "_boot-service.mjs")], {
  cwd: ROOT,
  env,
  stdio: "ignore",
})
await sleep(2500)

const app = await req(PORT, "/app.html")
const token = (/const TOKEN = "([^"]*)"/.exec(app.body || "") || [])[1] || ""
check("服务起来了", Boolean(token))

const mk = (n) =>
  JSON.stringify(
    Array.from({ length: n }, (_, i) => ({
      区号: "+852",
      账号: `2222000${i + 1}`,
      tk: jwt(`pu-prog-${i + 1}`),
    })),
  )

// --- 1. 暂存端点
{
  const r = await req(PORT, "/api/import/stage", { method: "POST", token, body: { text: mk(3) } })
  check("stage 返回 id", r.code === 200 && typeof r.json?.stage === "string", r.json?.stage)
  check("stage 没 token 被拒", (await req(PORT, "/api/import/stage", { method: "POST", body: { text: "x" } })).code === 403)
}

// --- 2. SSE 完整事件序列
{
  const st = await req(PORT, "/api/import/stage", { method: "POST", token, body: { text: mk(3) } })
  const { events, head } = await sse(PORT, `/api/import/stream?stage=${st.json.stage}&token=${token}`)

  check("SSE 200", head === 200, String(head))

  const start = events.find((e) => e.event === "start")
  check("有 start 事件", Boolean(start))
  check("start 带总数", start?.data?.total === 3, JSON.stringify(start?.data?.total))
  check("start 带完整名单", Array.isArray(start?.data?.names) && start.data.names.length === 3,
    JSON.stringify(start?.data?.names))

  const items = events.filter((e) => e.event === "item")
  // 每个账号两条：一条 start（正在做），一条结果
  check("item 数量 = 账号数 × 2", items.length === 6, String(items.length))

  const starts = items.filter((e) => e.data?.state === "start")
  check("每个账号都有「正在做」标记", starts.length === 3, String(starts.length))
  check("「正在做」按顺序", starts.map((e) => e.data.i).join(",") === "1,2,3",
    starts.map((e) => e.data.i).join(","))
  check("「正在做」带账号名", starts.every((e) => typeof e.data.name === "string" && e.data.name),
    JSON.stringify(starts.map((e) => e.data.name)))

  const results = items.filter((e) => e.data?.state !== "start")
  check("每个账号都有结果", results.length === 3, String(results.length))
  check("结果都成功", results.every((e) => e.data.ok === true))

  const end = events.find((e) => e.event === "end")
  check("有 end 事件", Boolean(end))
  check("end 汇总正确", end?.data?.imported === 3 && end?.data?.skipped === 0,
    JSON.stringify({ i: end?.data?.imported, s: end?.data?.skipped }))
  check("end 之后没有多余事件", events[events.length - 1].event === "end",
    events.map((e) => e.event).join(","))
}

// --- 3. stage 一次性：用过就失效
{
  const st = await req(PORT, "/api/import/stage", { method: "POST", token, body: { text: mk(1) } })
  await sse(PORT, `/api/import/stream?stage=${st.json.stage}&token=${token}`)
  const again = await req(PORT, `/api/import/stream?stage=${st.json.stage}&token=${token}`)
  check("stage 用过即失效", again.code === 400, String(again.code))
}

// --- 4. 没 token / 假 token 的 SSE 被拒
{
  const st = await req(PORT, "/api/import/stage", { method: "POST", token, body: { text: mk(1) } })
  const r1 = await req(PORT, `/api/import/stream?stage=${st.json.stage}`)
  check("SSE 没 token 被拒", r1.code === 403, String(r1.code))
  const r2 = await req(PORT, `/api/import/stream?stage=${st.json.stage}&token=deadbeefdeadbeefdeadbeefdeadbeef`)
  check("SSE 假 token 被拒", r2.code === 403, String(r2.code))
}

// --- 5. 全部重复时：start.total = 0，直接 end
{
  // 上一轮已经导入了 22220001/2/3 与 22220001，这里全用已存在的
  const st = await req(PORT, "/api/import/stage", { method: "POST", token, body: { text: mk(3) } })
  const { events } = await sse(PORT, `/api/import/stream?stage=${st.json.stage}&token=${token}`)
  const start = events.find((e) => e.event === "start")
  const end = events.find((e) => e.event === "end")
  check("全重复时 start.total = 0", start?.data?.total === 0, String(start?.data?.total))
  check("全重复时 end 说不用导", /都已经在 magpie 账号列表里/.test(end?.data?.message || ""), end?.data?.message)
}

// --- 6. 部分重复：already 计数正确
{
  const mixed = JSON.stringify([
    { 区号: "+852", 账号: "22220001", tk: jwt("pu-prog-1") }, // 已有
    { 区号: "+852", 账号: "33330009", tk: jwt("pu-prog-new") }, // 新的
  ])
  const st = await req(PORT, "/api/import/stage", { method: "POST", token, body: { text: mixed } })
  const { events } = await sse(PORT, `/api/import/stream?stage=${st.json.stage}&token=${token}`)
  const start = events.find((e) => e.event === "start")
  check("部分重复：一共只导 1 个", start?.data?.total === 1, String(start?.data?.total))
  check("部分重复：already = 1", start?.data?.already === 1, String(start?.data?.already))
}

// --- 7. 解析不出账号：走 error 事件
{
  const st = await req(PORT, "/api/import/stage", { method: "POST", token, body: { text: "这不是 JSON" } })
  const { events } = await sse(PORT, `/api/import/stream?stage=${st.json.stage}&token=${token}`)
  const err = events.find((e) => e.event === "error")
  check("解析失败走 error 事件", Boolean(err), JSON.stringify(events.map((e) => e.event)))
  check("error 带原因", /没有可用账号|没有可用/.test(err?.data?.message || ""), err?.data?.message)
}

// --- 8. 同步接口仍然可用（脚本、老页面）
{
  const r = await req(PORT, "/api/import", { method: "POST", token, body: { text: mk(1) } })
  check("同步 /api/import 仍可用", r.code === 200 && typeof r.json?.imported === "number", String(r.code))
}

svc.kill("SIGKILL")
try {
  rmSync(dir, { recursive: true, force: true })
} catch {}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
