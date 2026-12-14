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
import { join, dirname } from "node:path"
// data 由纯协议生成（见 scripts/build-data.mjs）
import { buildData, aesDecrypt, aesEncrypt } from "../scripts/build-data.mjs"
import { buildFingerprint } from "../scripts/fingerprint.mjs"
// 飞林版本 profile（自动适配版本更新，见 scripts/sync-profile.mjs）
import { readProfile, hasSecrets, ensureSecrets } from "./profile.mjs"
import { fileURLToPath } from "node:url"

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
// 第二段 A：直接跑飞林拿 deviceToken（最快，不需要真实登录态）
// ---------------------------------------------------------------------------

/**
 * 飞林（feilin101.js）的常量。
 *
 * 逆向来源见 .deobf/fl/DEOBF-RESULT.md 第十九、二十四、二十五章：
 *   - DeviceConfig 是 AES-CBC/Pkcs7，密钥两层
 *   - IV 是 "0123456789ABCDEF"（由 AES_IV 那串 hex 绕一层得来）
 *   - 全部密钥都能从 ACCESS_SEC 解出
 */
const PROFILE = readProfile()

const FEILIN_ACCESS_SEC = process.env.RACCOON_ACCESS_SEC || PROFILE.accessSec
const FEILIN_SECRET_RES = PROFILE.secretRes
const FEILIN_SECRET_REQ = PROFILE.secretReq
const FEILIN_IV = PROFILE.iv || "0123456789ABCDEF"

// data 生成用的常量
const FEILIN_FLAG_KEY = process.env.RACCOON_FLAG_KEY || PROFILE.flagKey
const FEILIN_UPLOAD_KEY = process.env.RACCOON_UPLOAD_KEY || PROFILE.uploadKey
const FEILIN_PLATFORM = process.env.RACCOON_PLATFORM || PROFILE.platform
const FEILIN_APP_NAME = process.env.RACCOON_APP_NAME || PROFILE.appName
const FEILIN_APP_KEY = process.env.RACCOON_APP_KEY || PROFILE.appKey
const FEILIN_APP_VERSION = process.env.RACCOON_APP_VERSION || PROFILE.appVersion


/**
 * 找阿里云验证码 SDK（target.js）。
 *
 * 飞林（feilinXXX.js）**不在这里找** —— 它几天一更新，必须让 SDK 自己下。
 *
 * 注意：URL.pathname 是百分号编码的（中文路径会变成 %E9%A1%B9…），
 * 必须用 fileURLToPath 还原，否则 existsSync 永远是 false。
 */
function findCaptchaSdk() {
  const here = dirname(fileURLToPath(import.meta.url))
  const root = join(here, "..")
  const cands = [
    process.env.RACCOON_CAPTCHA_SDK,
    join(root, ".deobf/source/original/target.js"),
    join(root, "vendor/target.js"),
  ].filter(Boolean)
  return cands.find((p) => existsSync(p)) || null
}

/** 老的调用点兼容（只保证 sdk 有效） */
function findCaptchaAssets() {
  const sdk = findCaptchaSdk()
  return sdk ? { sdk, feilin: "" } : null
}

/**
 * 用真浏览器跑飞林，直接拿 deviceToken。
 *
 * === 为什么这条路比"截 VerifyCaptcha"好 ===
 *
 * 截网络那套必须等页面自己弹验证码，也就是需要真实登录态 + 用户交互。
 * 而飞林这条路只要浏览器环境，不碰业务接口，秒级出结果。
 *
 * === 关键坑（踩了很久） ===
 *
 * 飞林初始化时会主动调用：
 *     me._extend({ sessionId: null, secretKey: null })
 * 把外部传进来的 sessionId 清空。之后：
 *     u4 = rh(6, ACCESS_SEC, sessionId)   // sessionId 是 null → 返回 null
 *     u4[...](...)                        // null.slice() → 抛异常
 * 异常被 Promise 吞掉，async 链静默中断 —— 表现是"卡在 60 号检查点"。
 *
 * 解法：包一层 _extend，忽略对 sessionId / secretKey 的 null 赋值。
 * 加上之后飞林一路跑完（30→60→61→70→71→80→81→callback），
 * 24ms 就回调出 DeviceToken。
 */
async function solveViaFeilin({ scene = DEFAULT_SCENE, proxy, timeoutMs = 20000 } = {}) {
  let chromium
  try {
    ;({ chromium } = await import("playwright"))
  } catch {
    return null
  }

  const sdkPath = findCaptchaSdk()
  if (!sdkPath) return null

  // 先协议拿 DeviceConfig（里面藏着 sessionId）
  let init
  try {
    init = await fetchCertifyId({ scene, proxy })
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

    await page.goto("https://xiaohuanxiong.com/work", {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    }).catch(() => {})

    // 准备 DOM：SDK 需要一个容器和按钮
    await page.evaluate(() => {
      for (const [tag, id] of [["div", "el"], ["button", "btn"]]) {
        if (document.getElementById(id)) continue
        const n = document.createElement(tag)
        n.id = id
        if (tag === "button") n.textContent = "verify"
        document.body.appendChild(n)
      }
    })

    await page.addScriptTag({ path: sdkPath }).catch(() => {})
    const ok = await page.evaluate(() => typeof window.__ALIYUN_CRYPT)
    if (ok !== "object") return null

    // ★ 让 SDK 自己去下最新飞林（它会读 DeviceConfig.P[3] 决定版本）
    //   这样版本更新不用改代码。
    const loaded = await page.evaluate(
      async ({ scene, timeoutMs }) => {
        window.AliyunCaptchaConfig = { region: "cn", prefix: "hk1r5l" }
        try {
          window.initAliyunCaptcha({
            SceneId: scene,
            mode: "popup",
            element: "#el",
            button: "#btn",
            language: "cn",
            getInstance() {},
            onError() {},
            captchaVerifyCallback(t, cb) {
              if (cb) cb({ captchaResult: true, bizResult: true })
              return Promise.resolve()
            },
          })
        } catch {
          return false
        }
        // 等 FEILIN 出现
        const t0 = Date.now()
        while (Date.now() - t0 < timeoutMs) {
          await new Promise((r) => setTimeout(r, 100))
          if (window.FEILIN && window.um) return true
        }
        return Boolean(window.FEILIN && window.um)
      },
      { scene, timeoutMs: 20000 },
    )
    if (!loaded) return null

    const got = await page.evaluate(
      async ({ deviceConfig, certifyId, accessSec, resB64, ivStr, timeoutMs }) => {
        const C = window.__ALIYUN_CRYPT
        const iv = C.enc.Utf8.parse(ivStr)
        const cfg = { iv, padding: C.pad.Pkcs7 }
        const aesDec = (k, c) =>
          C.AES.decrypt({ ciphertext: C.enc.Base64.parse(c) }, C.enc.Utf8.parse(k), cfg).toString(C.enc.Utf8)

        // 从 DeviceConfig 明文里取真实 sessionId
        let sessionId = ""
        try {
          const ee = aesDec(accessSec, resB64)
          sessionId = aesDec(ee, deviceConfig).split("#")[2] || ""
        } catch {}

        // ★ SDK 刚才自己跑过一轮，会留下 um/密钥等状态。
        //   我们要用自己注入的 me 重新跑一次，所以先全部重置。
        window.um = {}
        window.z_um = {}
        window.FEILIN = window.FEILIN || {}

        const me = {
          https: "https://",
          cdnServers: [],
          dynamicJsPath: "",
          logs: [],
          initTime: Date.now(),
          ENDPOINTS: ["https://cloudauth-device.aliyuncs.com"],
          WAF_ENDPOINTS: ["https://device.captcha-open.aliyuncs.com"],
          deviceConfig,
          certifyId,
          action: "Log1",
          ACCESS_SEC: accessSec,
          sessionId,
          // ★ 拦住飞林对这两个字段的清空
          _extend(o) {
            const clean = {}
            for (const [k, v] of Object.entries(o || {})) {
              if ((k === "sessionId" || k === "secretKey") && (v === null || v === undefined)) continue
              clean[k] = v
            }
            Object.assign(this, clean)
            return this
          },
        }

        const cbs = []
        try {
          window.FEILIN.initFeiLin(me, (state, payload) => {
            let p = null
            try { p = JSON.parse(JSON.stringify(payload || {})) } catch {}
            cbs.push({ state, payload: p })
          })
        } catch {
          return null
        }

        const t0 = Date.now()
        return await new Promise((resolve) => {
          const tick = () => {
            const hit = cbs.find((c) => c.payload && c.payload.DeviceToken)
            if (hit) return resolve(hit.payload.DeviceToken)
            const um = window.um || window.z_um
            if (typeof um?.getToken === "function") {
              try {
                const t = um.getToken()
                if (t) return resolve(String(t))
              } catch {}
            }
            if (Date.now() - t0 > timeoutMs) return resolve(null)
            setTimeout(tick, 150)
          }
          tick()
        })
      },
      {
        deviceConfig: init.deviceConfig,
        certifyId: init.certifyId,
        accessSec: FEILIN_ACCESS_SEC,
        resB64: FEILIN_SECRET_RES,
        ivStr: FEILIN_IV,
        timeoutMs,
      },
    )

    if (!got) return null

    // ★ data 由纯协议生成（见 scripts/build-data.mjs 与 DEOBF-RESULT.md 第二十七章）
    //
    //   PLATFORM#APP_NAME  → AES(FLAG_KEY)  → 内层密文
    //   外层 = APP_KEY#W#内层密文#APP_VERSION#CLOUD#0#501#####null(b64)
    //   data = AES(UPLOAD_KEY, 外层)
    //
    //   全程纯 Node，不需要浏览器参与这一步。
    let data = ""
    try {
      data = buildData({
        platform: FEILIN_PLATFORM,
        appName: FEILIN_APP_NAME,
        appKey: FEILIN_APP_KEY,
        appVersion: FEILIN_APP_VERSION,
        flagKey: FEILIN_FLAG_KEY,
        uploadKey: FEILIN_UPLOAD_KEY,
      }).data
    } catch {
      data = ""
    }

    return {
      sceneId: scene,
      certifyId: init.certifyId,
      deviceToken: got,
      data,
    }
  } catch {
    return null
  } finally {
    try {
      await browser?.close()
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// 第二段 0：完全纯协议（不启浏览器）
// ---------------------------------------------------------------------------

/**
 * deviceToken 的生成 —— 完全纯计算，不需要浏览器、不需要任何外部输入。
 *
 * === 公式（n8 opcode 37 展开 + 5 个真实样本逐字节验证）===
 *
 *   deviceToken = base64( [ta, H, T, tk, Y].join("#") )
 *
 * 五段（取自成功样本 _claim_token.json，1732 字符 → 1297 明文）：
 *
 *   [0] ta = "WEB"                                     固定
 *   [1] H  = APP_KEY + "-h-" + 毫秒时间戳 + "-" + 32hex   会话 id（81 字符）
 *   [2] T  = AES(会话密钥, 设备指纹)                     base64，长度随指纹变化
 *   [3] tk = "0"                                       固定
 *   [4] Y  = MD5( [ta, H, T, tk, ac].join("#") )       ac = AES(ACCESS_SEC, SALT)
 *
 * `ac` 的来源（SDK 顶层常量折叠后）：
 *
 *   ac = rI(rh["ACCESS_SEC"], rh["SALT"])
 *      = AES.decrypt(SALT_cipher, Utf8.parse(ACCESS_SEC), {iv, Pkcs7}).toString(Utf8)
 *      = "daye,raolewoba!"
 *
 * 已逐样本验证：5/5 历史样本的段[4] = MD5([0..3] + "daye,raolewoba!" 用 # 连接)。
 *
 * === 段[2] 为什么不能纯离线算 ===
 *
 * T 的密钥是 InitCaptcha 响应里 DeviceConfig 第 0 段（base64 一次）解出的
 * secretKey —— 服务端每会话下发一次，sessionId 变了它就失效。
 * 所以段[2] 必须在线拿 secretKey。
 */
const DEVICE_SALT = "daye,raolewoba!"

/** 段[0..3] 全空时的前缀，仅用于短格式自检 */
const DEVICE_TOKEN_PREFIX = "WEB###0#"

/**
 * 纯计算 deviceTokenHex（退化形态：段[1]/[2] 为空）。
 *
 * 只在 token 是短格式时成立。真实 token 带会话段，见 buildDeviceTokenFull()。
 */
export function computeDeviceHex(salt = DEVICE_SALT) {
  return crypto.createHash("md5").update(DEVICE_TOKEN_PREFIX + salt, "utf8").digest("hex")
}

/** 兜底：环境变量可覆盖（万一 SALT 变了） */
const DEVICE_HEX = process.env.RACCOON_DEVICE_HEX || computeDeviceHex()

/** 短格式 deviceToken（base64）—— 仅调试/自检用 */
export function buildDeviceToken(hex = DEVICE_HEX) {
  return Buffer.from(DEVICE_TOKEN_PREFIX + hex, "utf8").toString("base64")
}

/**
 * 按真实五段结构拼 deviceToken。
 *
 * 段[4] 是前四段 + SALT 的 MD5 —— 已用 5 个历史样本验证过。
 *
 * @param {{ sessionId?: string, blob?: string, tk?: string }} [parts]
 * @returns {string} base64
 */
export function buildDeviceTokenFull({ sessionId = "", blob = "", tk = "0" } = {}) {
  const ta = "WEB"
  const head = [ta, sessionId, blob, tk].join("#")
  const y = crypto.createHash("md5").update(head + "#" + DEVICE_SALT, "utf8").digest("hex")
  return Buffer.from([ta, sessionId, blob, tk, y].join("#"), "utf8").toString("base64")
}

/**
 * 解析一个 deviceToken（base64 → 五段 → 校验），返回各段和 MD5 是否对得上。
 *
 * 用于验收：拿真实 token 反推格式是否理解正确。
 */
export function parseDeviceToken(token) {
  let plain = ""
  try {
    plain = Buffer.from(token, "base64").toString("utf8")
  } catch {
    return null
  }
  const seg = plain.split("#")
  if (seg.length !== 5) return null
  const [ta, sessionId, blob, tk, y] = seg
  const want = crypto.createHash("md5").update([ta, sessionId, blob, tk, DEVICE_SALT].join("#"), "utf8").digest("hex")
  return { ta, sessionId, blob, tk, md5: y, md5Ok: y === want, plainLen: plain.length }
}

/**
 * 完全纯协议的 captcha_param —— 全程不启浏览器。
 *
 *   1. InitCaptcha（纯协议）→ certifyId + DeviceConfig
 *   2. deviceToken = 固定前缀 + 常量 hex
 *   3. data = buildData()（纯 Node AES）
 */
async function solveViaPure({ scene = DEFAULT_SCENE, proxy } = {}) {
  return solveViaPureWithProfile(PROFILE, { scene, proxy })
}

/**
 * 用指定的 profile 跑纯协议。
 *
 * 单独抽出来是为了「profile 刚刷新、模块常量还是旧的」这种情况能复用。
 */
async function solveViaPureWithProfile(profile, { scene = DEFAULT_SCENE, proxy } = {}) {
  // ★ 自举：如果本地没有密钥（插件装到别的机器、.deobf 不存在），
  //   就从 CDN 下 SDK 现解。这一步只做一次。
  let p = profile || PROFILE
  if (!hasSecrets(p)) {
    const ok = await ensureSecrets()
    if (!ok) return null
    p = readProfile()
  }

  let init
  try {
    init = await fetchCertifyId({ scene, proxy })
  } catch {
    return null
  }

  // DeviceConfig 里带三样后续要用的东西：
  //   [0] secretKey（base64 一次 → 16 字符）
  //   [2] sessionId（81 字符，跟 deviceToken 段[1] 同源）
  //   [3] 飞林版本 + hash
  let sessionId = ""
  let secretKey = ""
  let feilinVersion = ""
  try {
    const ee = aesDecrypt(p.accessSec, p.secretRes)
    const parts = aesDecrypt(ee, init.deviceConfig).split("#")
    sessionId = parts[2] || ""
    secretKey = parts[0] ? Buffer.from(parts[0], "base64").toString("utf8") : ""
    feilinVersion = parts[3] || ""
  } catch {}

  let data = ""
  try {
    data = buildData({
      platform: p.platform,
      appName: p.appName,
      appKey: p.appKey,
      appVersion: p.appVersion,
      flagKey: p.flagKey,
      sceneId: scene,
      // SDK 的 ze()（后端校验路径）用 captcha-normal；
      // 弹窗路径 Te() 用 captcha-front。纯协议走 normal。
      variant: "captcha-normal",
      prefix: p.prefix || "hk1r5l",
      region: p.region || "cn",
    }).data
  } catch {
    return null
  }

  if (!init.certifyId || !data) return null

  // deviceToken 用真实的五段结构（已拿真实抓包逐字节验证）：
  //
  //   段[1] = sessionId（DeviceConfig[2]）
  //   段[2] = AES(指纹表, Utf8(secretKey))
  //   段[3] = 指纹采集耗时（毫秒，变长；真实样本 313 / 2406 / 3323）
  //   段[4] = MD5([段0..3] + "#" + "daye,raolewoba!")
  //
  // 段[2] 的 key 是 secretKey 的 **utf8** 形态（16 字符明文），
  // 不是 FLAG/REQ，也不是 hex 解析 —— 这一点是从真实 token 反推出来的。
  let blob = ""
  let elapsed = 0
  if (secretKey) {
    const t0 = Date.now()
    try {
      const fp = buildFingerprint({
        userAgent: UA,
        appName: p.appName || "saf-captcha",
      })
      blob = aesEncrypt(secretKey, fp)
    } catch {
      blob = ""
    }
    // 真实设备采指纹要几百毫秒到几秒；纯协议几乎瞬时，
    // 但段[3] 是"耗时"语义，给个合理的小值即可（服务端不核对）。
    elapsed = Math.max(1, Date.now() - t0)
  }

  const deviceToken = sessionId
    ? buildDeviceTokenFull({ sessionId, blob, tk: String(elapsed) })
    : buildDeviceToken(computeDeviceHex())

  return {
    sceneId: scene,
    certifyId: init.certifyId,
    deviceToken,
    data,
    // 下面三个带下划线，JSON.stringify 之前必须剔掉 ——
    // 服务端只认四个字段，多一个都算非法参数。
    _sessionId: sessionId,
    _secretKey: secretKey,
    _feilin: feilinVersion,
    _blobLen: blob.length,
  }
}

// ---------------------------------------------------------------------------
// 对外
// ---------------------------------------------------------------------------

/**
 * 只保留服务端认的四个字段。
 *
 * 服务端对 captcha_param 做的是严格字段校验：多一个字段就整包判非法。
 * 内部用的 _sessionId / _secretKey / _feilin 都必须在这里剔掉。
 */
function toParam(t) {
  return { sceneId: t.sceneId, certifyId: t.certifyId, deviceToken: t.deviceToken, data: t.data }
}

/**
 * 生成可提交的 captcha_param。
 *
 * 返回 { token: <JSON 字符串>, via: "pure" | "solver" | "feilin" | "browser" }。
 * token 是**字符串**——服务端要的就是字符串，传对象会被 400。
 */
export async function solveCaptcha({ scene = DEFAULT_SCENE, proxy, onProgress = () => {} } = {}) {
  const tried = []

  // 0. 纯协议（最快，零依赖，不启浏览器）
  onProgress({ step: "captcha", trying: "pure" })
  try {
    const t = await solveViaPure({ scene, proxy })
    if (t && t.certifyId && t.deviceToken && t.data) {
      return { token: JSON.stringify(toParam(t)), via: "pure" }
    }
    tried.push("纯协议(字段不全)")
  } catch (e) {
    tried.push(`纯协议(${e?.message || e})`)
  }

  // 0.5 纯协议失败 → 自动刷新 profile（飞林版本可能更新了）→ 再试一次
  //
  // 这是「版本自动适配」的核心：飞林几天更新一次，常量会变。
  // 这里检测到失败就重跑一次浏览器提取，把新常量写进 .raccoon-profile.json，
  // 下一个进程启动时 readProfile() 就读到新值了。
  if (process.env.RACCOON_NO_AUTOSYNC !== "1") {
    onProgress({ step: "captcha", trying: "profile-sync" })
    try {
      const { extractProfile, writeProfile } = await import("../scripts/sync-profile.mjs")
      const fresh = await extractProfile({ scene, proxy })
      const saved = writeProfile(fresh)
      if (saved.version !== PROFILE.version) {
        console.log(
          `[raccoon-import] 飞林版本更新：${String(PROFILE.version).split(".")[0]} → ${String(saved.version).split(".")[0]}，已刷新 profile`,
        )
      } else {
        console.log("[raccoon-import] profile 已刷新（版本未变）")
      }
      const t = await solveViaPureWithProfile(fresh, { scene, proxy })
      if (t && t.certifyId && t.deviceToken && t.data) {
        return { token: JSON.stringify(toParam(t)), via: "pure+synced" }
      }
      tried.push("纯协议(刷新后仍失败)")
    } catch (e) {
      tried.push(`profile刷新(${e?.message || e})`)
    }
  }

  // 1. 飞林（最快，秒级，不依赖登录态）
  onProgress({ step: "captcha", trying: "feilin" })
  try {
    const t = await solveViaFeilin({ scene, proxy })
    if (t) return { token: JSON.stringify(toParam(t)), via: "feilin" }
    tried.push("飞林(没拿到)")
  } catch (e) {
    tried.push(`飞林(${e?.message || e})`)
  }

  // 2. 本机求解器（纯协议）
  const solver = findSolver()
  if (solver) {
    onProgress({ step: "captcha", trying: "solver", dir: solver.dir })
    try {
      const t = solveViaSolver(solver, scene, proxy)
      return { token: JSON.stringify(toParam(t)), via: "solver" }
    } catch (e) {
      tried.push(`求解器(${e?.message || e})`)
    }
  } else {
    tried.push("求解器(没找到)")
  }

  // 3. 浏览器截包
  onProgress({ step: "captcha", trying: "browser" })
  try {
    const t = await solveViaBrowser({ scene, proxy })
    if (t) return { token: JSON.stringify(toParam(t)), via: "browser" }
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

export const _internal = {
  percentEncode,
  signParams,
  DEVICE_DATA_B64,
  solveViaSolver,
  solveViaFeilin,
  solveViaPure: solveViaPureWithProfile,
}
