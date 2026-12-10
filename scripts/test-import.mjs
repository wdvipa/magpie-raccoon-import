// 验证 /api/import 真的会调用 magpie CLI，而不是只写本地状态。
//
// 用 scripts/_fake-magpie.mjs 冒充 magpie，检查三件事：
//   1. 导入成功后，magpie（假）确实收到了账号
//   2. 去重记录只在成功后写入
//   3. 同一个账号再导一次，提示「已存在」而不是重复提交
//
// 用法：node scripts/test-import.mjs

import { spawn } from "node:child_process"
import http from "node:http"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const PORT = Number(process.env.RACCOON_TEST_PORT) || 39898

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed += 1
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

const dir = mkdtempSync(path.join(tmpdir(), "raccoon-import-"))
const fakeLog = path.join(dir, "fake-magpie.log")

const env = {
  ...process.env,
  RACCOON_IMPORT_HOST: "127.0.0.1",
  RACCOON_IMPORT_PORT: String(PORT),
  RACCOON_TEST_DIR: dir,
  MAGPIE_CLI: path.join(ROOT, "scripts", "_fake-magpie.mjs"),
  FAKE_MAGPIE_LOG: fakeLog,
  FAKE_MAGPIE_DIR: dir,
}
// MAGPIE_CLI 直接指向 .mjs：lib/cli.mjs 见到 .mjs 会用当前 node 跑它。
// 不做 .cmd 垫片 —— 路径里带中文时 Windows 的 cmd 会报「系统找不到指定的路径」。

const svc = spawn(process.execPath, [path.join(ROOT, "scripts", "_boot-service.mjs")], {
  cwd: ROOT,
  env,
  stdio: ["ignore", "pipe", "pipe"],
})
let svcOut = ""
svc.stdout.setEncoding("utf8")
svc.stderr.setEncoding("utf8")
svc.stdout.on("data", (c) => (svcOut += c))
svc.stderr.on("data", (c) => (svcOut += c))

await sleep(2500)

const app = await req(PORT, "/app.html")
const m = /const TOKEN = "([^"]*)"/.exec(app.body || "")
const token = m ? m[1] : ""
check("页面服务起来了", Boolean(token), token ? "" : svcOut.trim().split("\n").pop())

const ACCOUNT = JSON.stringify([
  { 区号: "+852", 账号: "12345678", 密码: "testpass", 积分: 100, tk: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwdS10ZXN0LTEyMyJ9.sig" },
])

// --- 1. 第一次导入：应当调用 CLI 并成功
{
  const r = await req(PORT, "/api/import", { method: "POST", token, body: { text: ACCOUNT } })
  check("导入返回 200", r.code === 200, r.code === 200 ? "" : r.body?.slice(0, 160))
  check("imported = 1", r.json?.imported === 1, JSON.stringify(r.json?.results))
  const log = existsSync(fakeLog) ? readFileSync(fakeLog, "utf8") : ""
  check("magpie CLI 真的被调用了", /imported 12345678/.test(log), log.trim())
}

// --- 2. 再导一次：应当被去重挡掉，不再调用 CLI
{
  const before = existsSync(fakeLog) ? readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).length : 0
  const r = await req(PORT, "/api/import", { method: "POST", token, body: { text: ACCOUNT } })
  const after = existsSync(fakeLog) ? readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).length : 0
  check("重复导入提示已在列表里", /都已经在 magpie 账号列表里/.test(r.json?.message || ""), r.json?.message)
  check("重复导入没再调 CLI", after === before, `before=${before} after=${after}`)
}

// --- 3. CLI 失败时不写去重记录（否则下次永远导不进）
{
  const badShim = path.join(ROOT, "scripts", "_fake-magpie-fail.mjs")
  svc.kill("SIGKILL")
  await sleep(600)

  const svc2 = spawn(process.execPath, [path.join(ROOT, "scripts", "_boot-service.mjs")], {
    cwd: ROOT,
    env: { ...env, MAGPIE_CLI: badShim },
    stdio: "ignore",
  })
  await sleep(2500)
  const app2 = await req(PORT, "/app.html")
  const t2 = (/const TOKEN = "([^"]*)"/.exec(app2.body || "") || [])[1] || ""

  const fresh = JSON.stringify([
    { 区号: "+86", 账号: "13900000001", tk: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwdS10ZXN0LTQ1NiJ9.sig" },
  ])
  const r = await req(PORT, "/api/import", { method: "POST", token: t2, body: { text: fresh } })
  check("CLI 失败时 imported = 0", r.json?.imported === 0, JSON.stringify(r.json?.results))

  // 换回好 CLI，再导同一个账号：应当仍算「新」，说明失败没污染去重记录
  svc2.kill("SIGKILL")
  await sleep(600)
  const svc3 = spawn(process.execPath, [path.join(ROOT, "scripts", "_boot-service.mjs")], {
    cwd: ROOT,
    env,
    stdio: "ignore",
  })
  await sleep(2500)
  const app3 = await req(PORT, "/app.html")
  const t3 = (/const TOKEN = "([^"]*)"/.exec(app3.body || "") || [])[1] || ""
  const r2 = await req(PORT, "/api/import", { method: "POST", token: t3, body: { text: fresh } })
  check("失败过的账号能重新导入", r2.json?.imported === 1, JSON.stringify(r2.json?.results))
  svc3.kill("SIGKILL")
}

try {
  svc.kill("SIGKILL")
} catch {}
try {
  rmSync(dir, { recursive: true, force: true })
} catch {}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
