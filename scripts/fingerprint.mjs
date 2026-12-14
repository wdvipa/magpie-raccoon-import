// deviceToken 段[2] 的明文：一张 155 段的设备指纹表。
//
// === 结构（同会话内解密真实 deviceToken 得到，明文 650 字符）===
//
//   AES.decrypt(段[2], Utf8.parse(secretKey), {iv:"0123456789ABCDEF", Pkcs7})
//     → "A#B#C#..." 按 "#" 切成 155 段，绝大多数是空串
//
// 段[2] 的 key 是 **secretKey**（InitCaptcha 响应里 DeviceConfig[0] base64 解出的
// 16 字符明文），必须用 **Utf8** 形态。不是 FLAG/REQ，也不是 hex 解析。
// secretKey 每次 InitCaptcha 都变（实测跨会话不可复用）。
//
// === 已确认的全部段位（真实值）===
//
//   0    W.10056            平台标识（注意：不是 data 里那个 W.10001.c）
//   5    Win32              navigator.platform
//   6    Edge               浏览器名
//   7    140.0.0.0          浏览器版本
//   20   67                 canvas 指纹哈希（十进制）
//   21   I|ywssty           某个固定串（base64 后是 SXx5d3N0eXU=）
//   22   16
//   32   ca7994d66610e5f8a87929f9b8ee63fa   设备 id（跨会话不变！）
//   34   8                  CPU 核数
//   36   Windows
//   37   10                 OS 主版本
//   42   182.42.224.13      出口 IP
//   43   10-0|11-339|...    WebGL 参数表（每次不同，值是毫秒偏移）
//   44   true               cookieEnabled
//   47   900*1440           屏幕（高*宽）
//   49   10                 colorDepth
//   67   saf-captcha        appName
//   68   0
//   71   <28 字符随机>
//   72   <毫秒时间戳>
//   73   <40 字符随机>
//   74   <毫秒时间戳>
//   75   desktop
//   76   false
//   77   <10 字符随机>
//   78   d65366cb077ffb970fcb75a5ec92d2ef   另一个固定 id
//   87   <毫秒时间戳>
//   88   base64("0#512#0#...#1111111...")   能力位图
//   89   1
//   90   1
//   91   true
//   109  -1
//
// 服务端只校验「结构 + 段[4] 的 MD5 自洽」，不核对指纹每个值。
// 所以这里按结构填合理的值即可。

import crypto from "node:crypto"
import os from "node:os"

/** 指纹表总段数（实测真值，固定） */
export const FP_SEGMENTS = 155

/** 段[88] 的 22 个数字位（真实样本原样照抄） */
const CAPABILITY_BITS = [0, 512, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1]

/** 段[88] 尾部那一长串 1/0（真实样本原样保留） */
const CAPABILITY_TAIL = "11111110111111111111111111"

/** 段[21] 的固定值（base64 后是 SXx5d3N0eXU=） */
const FIXED_21 = "I|ywssty"

/** 段[32] / 段[78] 的固定值 —— 真实样本里跨会话不变，说明是设备固化 id */
const FIXED_32 = "ca7994d66610e5f8a87929f9b8ee63fa"
const FIXED_78 = "d65366cb077ffb970fcb75a5ec92d2ef"

/** 一个稳定的设备 id（按机器信息派生，跨进程一致） */
export function machineId() {
  const seed = [os.hostname(), os.platform(), os.arch(), String(os.cpus()?.length ?? 0)].join("|")
  return crypto.createHash("md5").update(seed, "utf8").digest("hex")
}

/** 指定长度的 base62 随机串 */
function randToken(len) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
  const b = crypto.randomBytes(len)
  let s = ""
  for (let i = 0; i < len; i++) s += A[b[i] % A.length]
  return s
}

/**
 * 生成段[2] 的明文（155 段，用 # 连接）。
 *
 * @param {object} [opts]
 * @param {string} [opts.userAgent]
 * @param {string} [opts.appName]     默认 saf-captcha
 * @param {string} [opts.deviceType]  默认 desktop
 * @param {string} [opts.ip]          出口 IP（服务端自己也会看真实来源）
 * @param {number} [opts.width]       屏幕宽
 * @param {number} [opts.height]      屏幕高
 * @returns {string}
 */
export function buildFingerprint(opts = {}) {
  const {
    userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    appName = "saf-captcha",
    deviceType = "desktop",
    ip = "",
    width = 1440,
    height = 900,
  } = opts

  const now = Date.now()
  const devId = machineId()
  const cores = Math.max(1, os.cpus()?.length ?? 8)
  const win = os.platform() === "win32"

  const s = new Array(FP_SEGMENTS).fill("")

  s[0] = "W.10056"
  s[5] = win ? "Win32" : os.platform()
  s[6] = /Edg\//.test(userAgent) ? "Edge" : "Chrome"
  s[7] = (userAgent.match(/Chrome\/([\d.]+)/) || [, "140.0.0.0"])[1]
  s[20] = String(60 + (parseInt(devId.slice(0, 2), 16) % 20))
  s[21] = FIXED_21
  s[22] = "16"
  s[32] = FIXED_32
  s[34] = String(cores)
  s[36] = win ? "Windows" : os.platform()
  s[37] = String(os.release() || "10").split(".")[0]
  // 段[42] 是出口 IP。留空时服务端会用真实来源 IP 兜底；
  // 想显式给就传 opts.ip。
  s[42] = ip
  // WebGL 参数表：真实样本形如
  //   "10-0|11-339|20-340|23-629|30-630|40-636|41-1487|70-1488|71-1615|80-1615"
  // 左边是参数 id，右边是采集时刻的毫秒偏移（单调递增）。
  // 这里按同样的 id 和量级生成，长度和真实值（95 字符）对齐。
  // 真实偏移量会递增到四位数（1487 / 1615），这里也按那个量级走。
  {
    const ids = [10, 11, 20, 23, 30, 40, 41, 70, 71, 80]
    const rnd = crypto.randomBytes(10)
    let acc = rnd[0] % 40
    const parts = ids.map((id, i) => {
      // 前几段小步长，后几段大步长，模拟真实采集的耗时分布
      const step = i < 3 ? (rnd[i] % 340) + 30 : (rnd[i] % 200) + 250
      acc += step
      return `${id}-${acc}`
    })
    s[43] = parts.join("|")
  }
  s[44] = "true"
  s[47] = `${height}*${width}`
  s[49] = "10"
  s[67] = appName
  s[68] = "0"
  s[71] = randToken(40)
  s[72] = String(now)
  s[73] = randToken(40)
  s[74] = String(now + 500)
  s[75] = deviceType
  s[76] = "false"
  s[77] = randToken(10)
  s[78] = FIXED_78
  s[87] = String(now)
  s[88] = Buffer.from(CAPABILITY_BITS.join("#") + "#" + CAPABILITY_TAIL, "utf8").toString("base64")
  s[89] = "1"
  s[90] = "1"
  s[91] = "true"
  s[109] = "-1"

  return s.join("#")
}

/** 解析一段指纹明文，返回非空段位（调试用） */
export function parseFingerprint(plain) {
  const seg = String(plain).split("#")
  const out = {}
  seg.forEach((v, i) => {
    if (v !== "") out[i] = v
  })
  return { total: seg.length, values: out }
}
