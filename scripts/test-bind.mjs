// 验证「死磕声明端口」的实现，不依赖 magpie。
// 用法：node scripts/test-bind.mjs
import http from "node:http"
import net from "node:net"
import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
// 默认用 39899：真实的 magpie 常驻占用 39873，测试不该跟它抢。
// startService 支持 RACCOON_IMPORT_PORT，所以换个端口语义完全一致。
const PORT = Number(process.env.RACCOON_TEST_PORT) || 39899

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function holdPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((s) => s.end())
    srv.once("error", reject)
    srv.listen(port, "127.0.0.1", () => resolve(srv))
  })
}

/** 等到端口真的空出来（进程被杀到内核释放有延迟）。 */
async function waitPortFree(port, ms = 8000) {
  const deadline = Date.now() + ms
  for (;;) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer()
      srv.once("error", () => resolve(false))
      srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)))
    })
    if (free) return true
    if (Date.now() > deadline) return false
    await sleep(150)
  }
}

function startPlugin() {
  const p = spawn(process.execPath, [path.join(ROOT, "scripts", "_boot-service.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      RACCOON_IMPORT_HOST: "127.0.0.1",
      RACCOON_IMPORT_PORT: String(PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let out = ""
  p.stdout.setEncoding("utf8")
  p.stderr.setEncoding("utf8")
  p.stdout.on("data", (c) => {
    out += c
  })
  p.stderr.on("data", (c) => {
    out += c
  })
  return { proc: p, text: () => out }
}

async function ping(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/ping", timeout: 1200 }, (res) => {
      let b = ""
      res.setEncoding("utf8")
      res.on("data", (c) => (b += c))
      res.on("end", () => {
        try {
          resolve(JSON.parse(b))
        } catch {
          resolve(null)
        }
      })
    })
    req.on("timeout", () => {
      req.destroy()
      resolve(null)
    })
    req.on("error", () => resolve(null))
  })
}

let failed = 0
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed += 1
}

// --- 1. 端口空闲：应当直接绑上 39873
{
  const a = startPlugin()
  await sleep(2500)
  const j = await ping(PORT)
  check(`端口空闲 → 绑到 ${PORT}`, j && j.ok && j.port === PORT, JSON.stringify(j))
  a.proc.kill("SIGKILL")
  await waitPortFree(PORT)
}

// --- 2. 端口被非本插件的进程占着：不漂移，后台守候
{
  const squatter = await holdPort(PORT)
  const b = startPlugin()
  await sleep(6500)
  const out = b.text()
  const j = await ping(PORT) // 占用者不该是插件
  check("端口被外人占用 → 不漂移到别的端口", !j || j.app !== "raccoon-import")
  check("端口被外人占用 → 说明不换端口、等它空出来", /不换端口|空出来后接管/.test(out), out.trim().split("\n").pop())
  b.proc.kill("SIGKILL")
  try { squatter.close() } catch {}
  await waitPortFree(PORT)
}

// --- 3. 端口上是本插件的旧实例：新版应当让路，不抢
{
  const first = startPlugin()
  await sleep(2500)
  const j1 = await ping(PORT)
  check(`第一个实例在 ${PORT} 上`, j1 && j1.port === PORT)

  const second = startPlugin()
  await sleep(3000)
  const out2 = second.text()
  const j2 = await ping(PORT) // 仍是第一个活着
  check("第二个实例让路（旧实例继续服务）", j2 && j2.ok, JSON.stringify(j2))
  check("第二个实例识别出「已有实例在跑」", /正被占用|空出来后接管/.test(out2), out2.trim().split("\n").pop())

  second.proc.kill("SIGKILL")
  first.proc.kill("SIGKILL")
  await waitPortFree(PORT)
}

// --- 4. 旧实例退得快：新实例应当等到端口并最终绑上
{
  const first = startPlugin()
  await sleep(2500)
  check("第一个实例起来了", Boolean(await ping(PORT)))

  // 同时起第二个，然后立刻杀掉第一个：第二个应当在重试窗口内接管
  const second = startPlugin()
  await sleep(400)
  first.proc.kill("SIGKILL")
  await sleep(4000)
  const j = await ping(PORT)
  check(`旧实例释放后新实例接管 ${PORT}`, j && j.ok && j.port === PORT, JSON.stringify(j))

  second.proc.kill("SIGKILL")
  await waitPortFree(PORT)
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
