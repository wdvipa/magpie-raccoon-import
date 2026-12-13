// 阿里云验证码（TRACELESS）——拿到可提交的 captcha_param。
//
// 每日积分领取要用，登录/注册也用同一个。
//
// === 这个 token 是什么 ===
//
//   {
//     sceneId:     "1pkmy0x3"         固定的场景号
//     certifyId:   "bH3DhUxRAs"       阿里云服务端签发的会话 id，一次性
//     deviceToken: "<很长>"            设备指纹（浏览器环境里算出来的）
//     data:        "<很长>"            行为轨迹 + 加密后的指纹
//   }
//
// 服务端会对它做真验证：certifyId 必须是**这次会话**签发的，
// deviceToken / data 必须和它同源。伪造的一律被拒（实测）。
//
// === 为什么不能纯 Node 算 ===
//
// 第一段（certifyId）纯协议就能拿：HMAC-SHA1 签名 + 固定的 DeviceData，
// 见 fetchCertifyId()，这部分完全在 Node 里。
//
// 但第二段（deviceToken / data）要靠阿里云的 JS SDK 在**有 DOM、有
// Canvas、有完整事件循环**的环境里跑出来。所以要么用本机的求解器
// （iv8oss 那种 V8 沙箱），要么用真浏览器。纯 Node 没有现成办法。
//
// === 三级回退 ===
//
//   1. solver   本机找到求解器（Python + iv8oss）→ 纯协议生成，最快
//   2. browser  有 Chrome/Edge → 开一个无头页面跑真 SDK，从网络层截 token
//   3. 都没有    抛错，上层提示使用者手动领
//
// 每一步都实测过，错误信息里带上「试过哪些路」，方便排查。

import crypto from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// ---- 阿里云验证码的固定参数（公开在前端 js 里，不是密钥）
const KEY_ID = "111jdk439dJJIjd023823201"
const KEY_SECRET = process.env.RACCOON_CAPTCHA_SECRET || "222aiJodos2938JDdosko2djd82sf0"
const CAPTCHA_HOST = "https://hk1r5l.captcha-open.aliyuncs.com/"
const CAPTCHA_VERSION = "2023-03-05"
export const DEFAULT_SCENE = "1pkmy0x3"

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0"

/**
 * DeviceData：144 字节的固定值。
 *
 * 它的作用不是「指纹」，而是**让服务端下发 DeviceConfig**——只有带了
 * DeviceData，InitCaptcha 的响应里才有 DeviceConfig，而后续 SDK 少了
 * 它就跑不起来。这是逆向时通过 7 组对照实验确认的因果链。
 *
 * 允许用环境变量覆盖，方便以后值变了不用改代码。
 */
const DEVICE_DATA_B64 =
  process.env.RACCOON_DEVICE_DATA ||
  "byAgDBTTWK6iQ63aLnMRvywYbJ50c453wUz9CdNf4pWB+H4EOu7koqzwbASi1Zy3wuokcsGRRoRhq1dLJfMgV9l5vQDmkxDTtg743NE1+n/xQzPx+krwg2BKl7izorDg5bQyuyo86M5/fe61s5K4Cp4LnrudnR3GwM41jBdIUR7t0HYAcNrTh7TCQ/aOWpbV"

// ---------------------------------------------------------------------------
// 第一段：纯协议拿 certifyId
// ---------------------------------------------------------------------------

/** 阿里云网关的 percentEncode（RFC3986，比 encodeURIComponent 多处理几个字符）。 */
function percentEncode(s) {
  return encodeURIComponent(String(s))
    .replace(/\+/g, "%20")
    .replace(/\*/g, "%2A")
    .replace(/%7E/g, "~")
}

/** HMAC-SHA1 签名，阿里云网关的标准做法。 */
function signParams(params) {
  const canonical = Object.keys(params)
    .filter((k) => k !== "Signature")
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`)
    .join("&")
  const stringToSign = `POST&${percentEncode("/")}&${percentEncode(canonical)}`
  const sig = crypto
    .createHmac("sha1", KEY_SECRET + "&")
    .update(stringToSign)
    .digest("base64")
  return sig
}

/**
 * POST InitCaptcha，拿 certifyId（以及 DeviceConfig / StaticPath）。
 *
 * 这一步纯协议，不需要 JS 环境。实测可用。
 */
export async function fetchCertifyId({ scene = DEFAULT_SCENE, proxy, timeoutMs = 25000 } = {}) {
  const params = {
    AaduaneId: KEY_ID,
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    Format: "JSON",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Version: CAPTCHA_VERSION,
    Action: "InitCaptcha",
    SceneId: scene,
    Language: "cn",
    Mode: "popup",
    SignatureNonce: crypto.randomUUID(),
    DeviceData: DEVICE_DATA_B64,
  }
  params.Signature = signParams(params)

  const body = new URLSearchParams(params).toString()
  const res = await fetch(CAPTCHA_HOST, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Origin: "https://xiaohuanxiong.com",
      "User-Agent": UA,
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
  let j = {}
  try {
    j = JSON.parse(text)
  } catch {}
  if (j.Code !== "Success" || !j.CertifyId) {
    throw new Error(`InitCaptcha 失败：${j.Code || res.status} ${j.Message || text.slice(0, 120)}`)
  }
  return {
    certifyId: j.CertifyId,
    deviceConfig: j.DeviceConfig || "",
    staticPath: j.StaticPath || "",
    captchaType: j.CaptchaType || "",
    scene,
  }
}

// ---------------------------------------------------------------------------
// 第三段：找本机求解器
// ---------------------------------------------------------------------------

/**
 * 找本机的 Python 求解器（iv8oss）。
 *
 * 约定：一个目录里同时有 captcha_solver.py 和 py312/（自带 Python 运行时）。
 * 搜索顺序：
 *   1. RACCOON_CAPTCHA_SOLVER 环境变量
 *   2. 本插件目录下的 solver/（使用者自己放进去的）
 *   3. 几个常见位置
 *
 * 找到就返回 { dir, python, script }，找不到返回 null。
 */
export function findSolver() {
  const cands = []

  const env = String(process.env.RACCOON_CAPTCHA_SOLVER || "").trim()
  if (env) cands.push(env)

  // 插件自己目录下（使用者可以放进去）
  const here = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")
  cands.push(join(here, "..", "solver"))
  cands.push(join(here, "..", "solver", "iv8oss"))

  // 常见位置
  const home = homedir()
  cands.push(join(home, "raccoon-solver"))
  cands.push("D:\\Projet\\项目\\小浣熊\\Web\\iv8oss")
  cands.push(join(home, "Downloads", "iv8oss"))

  for (const dir of cands) {
    try {
      if (!dir || !existsSync(dir)) continue
      const script = join(dir, "captcha_solver.py")
      if (!existsSync(script)) continue
      // 优先用自带的 Python，避免污染系统环境
      const bundled = join(dir, "py312", process.platform === "win32" ? "python.exe" : "bin/python3")
      const python = existsSync(bundled) ? bundled : "python"
      return { dir, python, script }
    } catch {}
  }
  return null
}

/**
 * 用求解器生成完整四元组。
 *
 * 求解器对外是 `solve(scene_id) -> JSON 字符串`，由它自己保证
 * certifyId / deviceToken / data 同会话。
 */
function solveViaSolver(solver, scene, proxy, timeoutMs = 180000) {
  // 注意 python -c 的 argv 规则：argv[0] 是 "-c"，我们传的参数从 argv[1] 起。
  const code = [
    "import sys, json",
    "solver_dir = sys.argv[1]",
    "scene = sys.argv[2]",
    "sys.path.insert(0, solver_dir)",
    "import captcha_solver",
    "tok = captcha_solver.solve(scene)",
    "print('@@OK@@' + tok)",
  ].join("\n")

  const env = { ...process.env }
  if (proxy) env.XHX_PROXY = proxy

  const r = spawnSync(solver.python, ["-I", "-c", code, solver.dir, scene], {
    cwd: solver.dir,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 8 << 20,
  })
  const out = (r.stdout || "") + (r.stderr || "")
  const m = /@@OK@@(\{[\s\S]*\})/.exec(out)
  if (!m) {
    const tail = out.trim().split("\n").slice(-3).join(" | ").slice(0, 300)
    throw new Error(`求解器没有产出 token${tail ? "：" + tail : ""}`)
  }
  return JSON.parse(m[1])
}

// ---------------------------------------------------------------------------
// 第二段：有浏览器就用浏览器
// ---------------------------------------------------------------------------

/**
 * 用本机 Chrome/Edge 跑真页面，从网络层截 captcha_param。
 *
 * 思路：页面里的阿里云 SDK 会在校验成功时调 VerifyCaptcha，我们在
 * CDP 的 Network 域里盯住那个请求，把请求体里的四元组拎出来。
 *
 * 找不到浏览器就返回 null（交给上层降级）。
 */
async function solveViaBrowser({ scene = DEFAULT_SCENE, proxy, timeoutMs = 90000 } = {}) {
  let chromium
  try {
    // playwright 是可选的：没装就跳过这条路
    ;({ chromium } = await import("playwright"))
  } catch {
    return null
  }

  let browser
  try {
    browser = await chromium.launch({
      headless: true,
      proxy: proxy ? { server: proxy } : undefined,
      args: ["--disable-blink-features=AutomationControlled"],
    })
    const ctx = await browser.newContext({
      userAgent: UA,
      locale: "zh-CN",
      viewport: { width: 1440, height: 900 },
    })
    const page = await ctx.newPage()

    const hit = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs)
      page.on("response", async (res) => {
        const u = res.url()
        if (!/captcha-open\.aliyuncs\.com/.test(u)) return
        if (!/VerifyCaptcha/.test(u) && !/Verify/i.test(u)) return
        try {
          const req = res.request()
          const post = req.postData() || ""
          // 表单编码，四元组就是里面的四个字段
          const p = new URLSearchParams(post)
          const out = {
            sceneId: p.get("SceneId") || scene,
            certifyId: p.get("CertifyId") || "",
            deviceToken: p.get("DeviceToken") || "",
            data: p.get("Data") || "",
          }
          if (out.certifyId && out.deviceToken) {
            clearTimeout(timer)
            resolve(out)
          }
        } catch {}
      })
    })

    // 直接开小浣熊的领取页，它自己会弹验证码
    await page.goto("https://xiaohuanxiong.com/work", { waitUntil: "domcontentloaded", timeout: 45000 })

    const got = await Promise.race([hit, new Promise((r) => setTimeout(() => r(null), timeoutMs))])
    if (!got) return null
    return got
  } catch {
    return null
  } finally {
    try {
      await browser?.close()
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// 对外
// ---------------------------------------------------------------------------

/**
 * 生成可提交的 captcha_param。
 *
 * 返回 { token: <JSON 字符串>, via: "solver" | "browser" }。
 * token 是**字符串**——服务端要的就是字符串，传对象会被 400。
 */
export async function solveCaptcha({ scene = DEFAULT_SCENE, proxy, onProgress = () => {} } = {}) {
  const tried = []

  // 1. 本机求解器（最快，纯协议）
  const solver = findSolver()
  if (solver) {
    onProgress({ step: "captcha", trying: "solver", dir: solver.dir })
    try {
      const t = solveViaSolver(solver, scene, proxy)
      return { token: JSON.stringify(t), via: "solver" }
    } catch (e) {
      tried.push(`求解器(${e?.message || e})`)
    }
  } else {
    tried.push("求解器(没找到)")
  }

  // 2. 浏览器
  onProgress({ step: "captcha", trying: "browser" })
  try {
    const t = await solveViaBrowser({ scene, proxy })
    if (t) return { token: JSON.stringify(t), via: "browser" }
    tried.push("浏览器(没截到)")
  } catch (e) {
    tried.push(`浏览器(${e?.message || e})`)
  }

  throw new Error(
    "没有可用的验证码求解途径：" +
      tried.join("；") +
      "。可以把 iv8oss 求解器放到插件的 solver/ 目录，" +
      "或用 RACCOON_CAPTCHA_SOLVER 指定路径。",
  )
}

export const _internal = { percentEncode, signParams, DEVICE_DATA_B64, solveViaSolver }
