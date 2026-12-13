// 验证签到链路：协议形态、状态机、回退。
//
// 不打真实网络（除了可选的 --live），所以能在任何机器上跑。
//
// 用法：
//   node scripts/test-claim.mjs          离线，用假的 fetch
//   node scripts/test-claim.mjs --live   打真实接口（需要有效账号）
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const LIVE = process.argv.includes("--live")

let failed = 0
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed += 1
}

const mod = (x) => import(pathToFileURL(path.join(ROOT, x)).href)
const claim = await mod("lib/claim.mjs")
const captcha = await mod("lib/captcha.mjs")

// ---------------------------------------------------------------- 1. 工具

check("stripBearer 去前缀", claim.stripBearer("Bearer abc") === "abc")
check("stripBearer 不动裸 token", claim.stripBearer("abc") === "abc")
check("stripBearer 处理空值", claim.stripBearer(null) === "")

// beijingDateKey：北京时间日切，不是 UTC
{
  // 2026-12-13T15:59:00Z = 北京 23:59 → 还是 13
  const a = claim.beijingDateKey(Date.parse("2026-12-13T15:59:00Z"))
  // 2026-12-13T16:01:00Z = 北京次日 00:01 → 14
  const b = claim.beijingDateKey(Date.parse("2026-12-13T16:01:00Z"))
  check("北京日切：23:59 仍是当天", a === "2026-12-13", a)
  check("北京日切：跨 00:00 进次日", b === "2026-12-14", b)
}

// ---------------------------------------------------------------- 2. 验证码签名

// percentEncode 的三个特殊替换（阿里云网关要求）
{
  const p = captcha._internal.percentEncode
  check("percentEncode 空格 → %20", p("a b") === "a%20b", p("a b"))
  check("percentEncode * → %2A", p("a*b") === "a%2Ab", p("a*b"))
  check("percentEncode ~ 不编码", p("a~b") === "a~b", p("a~b"))
}

// 签名是确定性 HMAC-SHA1，同样的入参必须同样的结果
{
  const params = {
    AaduaneId: "x",
    Action: "InitCaptcha",
    Timestamp: "2026-01-01T00:00:00Z",
    SignatureNonce: "fixed",
  }
  const a = captcha._internal.signParams({ ...params })
  const b = captcha._internal.signParams({ ...params })
  check("签名确定性", a === b, a)
  check("签名是 base64 的 SHA1（28 字节 → 28 字符）", /^[A-Za-z0-9+/]{27}=$/.test(a), a)
  // 改一个参数必须变
  const c = captcha._internal.signParams({ ...params, Action: "Other" })
  check("换参数签名就变", a !== c)
}

// DeviceData 是 144 字节（决定服务端是否下发 DeviceConfig）
{
  const b64 = captcha._internal.DEVICE_DATA_B64
  const len = Buffer.from(b64, "base64").length
  check("DeviceData 是 144 字节", len === 144, String(len))
}

// ---------------------------------------------------------------- 3. 求解器发现

{
  const s = captcha.findSolver()
  if (s) {
    check("找到本机求解器", true, s.dir)
    check("求解器有自带 Python", /python/i.test(s.python), s.python)
  } else {
    // 没装求解器是合法状态，不该让测试失败
    console.log("SKIP  本机没装求解器（不失败）")
  }
}

// ---------------------------------------------------------------- 4. 状态机（假 fetch）

/** 临时替换全局 fetch，返回预设的响应序列。 */
function withFetch(handler, fn) {
  const orig = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, opt = {}) => {
    calls.push({ url: String(url), opt })
    const r = handler(String(url), opt)
    if (r instanceof Error) throw r
    return {
      ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300,
      status: r.status ?? 200,
      text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {})),
    }
  }
  return Promise.resolve(fn(calls)).finally(() => {
    globalThis.fetch = orig
  })
}

const okJSON = (data) => ({ body: { code: 0, biz_code: "OK", message: "success", data } })

// 4.1 已领取 → 不调 prepare
if (!LIVE) {
  await withFetch(
    (url) => {
      if (url.includes("setting_info")) {
        return okJSON({ daily_point_claim: { enabled: true, status: "claimed", points: 300 } })
      }
      return new Error("不该请求 " + url)
    },
    async (calls) => {
      const r = await claim.dailyClaim("tok")
      check("已领取 → outcome=done", r.outcome === "done", r.message)
      check("已领取 → 只查状态，不 prepare", calls.length === 1, String(calls.length))
    },
  )
}

// 4.2 没有手动领取 → skip
if (!LIVE) {
  await withFetch(
    () => okJSON({}),
    async () => {
      const r = await claim.dailyClaim("tok")
      check("没有每日领取 → outcome=skip", r.outcome === "skip", r.outcome)
    },
  )
}

// 4.3 prepare 失败 → failed
if (!LIVE) {
  await withFetch(
    (url) => {
      if (url.includes("setting_info")) {
        return okJSON({ daily_point_claim: { enabled: true, status: "claimable", points: 300 } })
      }
      return { status: 500, body: { message: "boom" } }
    },
    async () => {
      const r = await claim.dailyClaim("tok")
      check("prepare 失败 → outcome=failed", r.outcome === "failed", r.message)
      check("失败信息带原因", /boom/.test(r.message), r.message)
    },
  )
}

// 4.4 401 要能被识别（登录态过期）
if (!LIVE) {
  await withFetch(
    () => ({ status: 401, body: { message: "expired" } }),
    async () => {
      const r = await claim.dailyClaim("tok")
      check("401 → failed 且提到过期", r.outcome === "failed" && /过期/.test(r.message), r.message)
    },
  )
}

// 4.5 captcha_param 必须是字符串（服务端硬要求）
{
  // submitClaim 会把对象也序列化成字符串，这里验证两种输入都能给出字符串
  let sent = null
  await withFetch(
    (url, opt) => {
      sent = opt.body
      return okJSON({ status: "claimed", granted_points: 300, available_points: 900 })
    },
    async () => {
      await claim.submitClaim("tok", "claim-1", { sceneId: "s", certifyId: "c", deviceToken: "d", data: "x" })
    },
  )
  const body = JSON.parse(sent)
  check("提交时 captcha_param 是字符串", typeof body.captcha_param === "string", typeof body.captcha_param)
  const parsed = JSON.parse(body.captcha_param)
  check("字符串里是四字段", ["sceneId", "certifyId", "deviceToken", "data"].every((k) => k in parsed),
    Object.keys(parsed).join(","))
}

// 4.6 成功 → claimed，带上积分和余额
if (!LIVE) {
  await withFetch(
    (url) => {
      if (url.includes("setting_info")) {
        return okJSON({ daily_point_claim: { enabled: true, status: "claimable", points: 300 } })
      }
      if (url.includes("prepare")) return okJSON({ claim_token: "ct-1", points: 300 })
      if (url.includes("daily-claim")) {
        return okJSON({ status: "claimed", granted_points: 300, available_points: 1234 })
      }
      return { status: 404, body: {} }
    },
    async () => {
      // 依赖本机求解器；没有就跳过（不失败）
      const s = captcha.findSolver()
      if (!s) {
        console.log("SKIP  完整领取链路需要本机求解器")
        return
      }
      const r = await claim.dailyClaim("tok")
      check("完整链路 → claimed", r.outcome === "claimed", r.message)
      check("带上到账积分", r.credit === 300, String(r.credit))
    },
  )
}

// ---------------------------------------------------------------- 5. 真实接口（可选）

if (LIVE) {
  const ex = await mod("lib/export.mjs")
  const { homedir } = await import("node:os")
  const dir = process.env.MAGPIE_HOME || path.join(homedir(), ".config", "magpie")
  const accs = ex.readRaccoonAccounts(dir)
  const a = accs.find((x) => x.access && !x._meta?.lapsed)
  if (!a) {
    console.log("SKIP  没有可用账号")
  } else {
    console.log(`\n[真实] 用 ${a.phone || a.uid} 测试`)
    const st = await claim.readClaimState(a.access)
    check("[真实] 读到领取状态", st.enabled === true, JSON.stringify(st))

    if (st.status === "claimed") {
      console.log("[真实] 今天已领过，跳过实际领取")
    } else {
      const r = await claim.dailyClaim(a.access)
      check("[真实] 领取成功", r.outcome === "claimed", JSON.stringify(r))
      if (r.outcome === "claimed") console.log(`  ${r.message}`)
    }
  }
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
