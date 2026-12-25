// 403 自动标记账号不可用（vendor 本地补丁 forbiddenAnswer）的回归测试。
// 函数未导出，这里从 vendor 源码抽出函数体，配上桩函数后直接测。
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const src = readFileSync(path.join(ROOT, "vendor/opencode-raccoon-auth.mjs"), "utf8")
const start = src.indexOf("const FORBIDDEN_REST_S")
const end = src.indexOf("// ---- SSE model rewrite")
if (start < 0 || end < 0) { console.log("FAIL  forbiddenAnswer not found"); process.exit(1) }
const code = src.slice(start, end)
const NO_SERVICE_CODE = 200114
const vendorErrorText = (p, d) => p?.error?.message || p?.message || p?.msg || d
const maskSaid = (s) => s
const replySaid = (s) => s
const forbiddenAnswer = eval(code + "\nforbiddenAnswer")

let failed = 0
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed += 1 }
const res403 = (body) => new Response(body, { status: 403, headers: { "Content-Type": "application/json" } })

// 账号级 403（业务 code）→ 429 + resets_at + Retry-After，magpie 标记不可用并换号
{
  const out = await forbiddenAnswer(res403(JSON.stringify({ code: 200003, message: "账号已被禁用" })), "kept", "tok")
  check("account 403 -> 429", out?.status === 429)
  const body = await out.clone().json()
  check("resets_at ~24h", Math.abs(body.error.resets_at - (Date.now() / 1000 + 86400)) < 60)
  check("Retry-After 86400", out.headers.get("Retry-After") === "86400")
  check("vendor words kept", body.error.message.includes("账号已被禁用"))
  check("suspended hint present (magpie marks unavailable)", body.error.message.includes("has suspended this account: it isn't asked again until you press Check again"))
}
// WAF 403 空 body / 非 JSON → 不标记
check("WAF empty 403 untouched", (await forbiddenAnswer(res403(""), "kept", "tok")) === null)
check("WAF html 403 untouched", (await forbiddenAnswer(res403("<html>blocked</html>"), "kept", "tok")) === null)
// 200114 模型服务拒绝 → 不标记（全账号问题）
check("200114 untouched", (await forbiddenAnswer(res403(JSON.stringify({ code: 200114, message: "当前请求无权访问模型服务" })), "kept", "tok")) === null)
// 无 code 无文案的 JSON → 不标记
check("bare json 403 untouched", (await forbiddenAnswer(res403("{}"), "kept", "tok")) === null)
// 非 403 不动
check("200 untouched", (await forbiddenAnswer(new Response("{}", { status: 200 }), "kept", "tok")) === null)

process.exit(failed ? 1 : 0)
