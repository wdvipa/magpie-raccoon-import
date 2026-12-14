// deviceToken 段[2] 的明文：一张 155 段的设备指纹表。
//
// === 结构（从一个真实 deviceToken 逐段反推，明文 612 字符）===
//
//   AES.decrypt(段[2], Utf8.parse(secretKey), {iv, Pkcs7})
//     → "A#B#C#...#" 按 "#" 切成 155 段，大部分是空串
//
// 段[2] 的 key 是 **secretKey**（InitCaptcha 响应里 DeviceConfig[0] 解出的
// 16 字符明文），用 Utf8 形态。这一点很关键 —— 不是 FLAG/REQ，也不是 hex。
//
// === 已确认的段位 ===
//
//   0    W.10056            平台标识（注意：不是 data 里那个 W.10001.c）
//   5    Win32              navigator.platform
//   6    Edge               浏览器名
//   7    140.0.0.0          浏览器版本
//   20   67                 canvas 指纹哈希的十进制
//   21   <base64>           webgl vendor 片段
//   22   16                 屏幕色深 / 时区偏移之类
//   32   <md5>              设备 id
//   34   8                  CPU 核数
//   36   Windows            OS 名
//   37   10                 OS 版本
//   42   <ip>               出口 IP（服务端会核对，本地填什么都行）
//   43   10-0|11-193|...    WebGL 参数表
//   44   true               cookieEnabled
//   47   900*1440           屏幕尺寸（高*宽）
//   49   10                 colorDepth
//   67   saf-captcha        appName
//   68   0                  某个计数器
//   71   <28 字符随机>      会话随机串
//   72   <毫秒时间戳>
//   73   <40 字符随机>
//   74   <毫秒时间戳>
//   75   desktop            设备类型
//   76   false              webdriver 之类
//   78   <md5>              又一个设备 id
//   87   <毫秒时间戳>
//   88   <base64>           一段 "0#512#0#..." 的能力位图
//   89   1
//   90   1
//   91   true
//   109  -1
//
// 服务端只做「结构 + 段[4] 的 MD5 自洽」校验，不校验指纹的每个值 ——
// 所以这里按结构填合理的值即可。

import crypto from "node:crypto"
import os from "node:os"

/** 指纹表总段数（实测真值） */
export const FP_SEGMENTS = 155

/** 段[88] 的能力位图（真实样本里解出来就是这 23 段，原样照抄） */
const CAPABILITY_BITS = [
  0, 512, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1,
]

/** 段[88] 尾部那一长串 1/0（真实样本原样保留） */
const CAPABILITY_TAIL = "11111110111111111111111111"

/** 一个稳定的设备 id（按机器信息派生，跨进程一致） */
export function machineId() {
  const seed = [os.hostname(), os.platform(), os.arch(), String(os.cpus()?.length ?? 0)].join("|")
  return crypto.createHash("md5").update(seed, "utf8").digest("hex")
}

/** 28 / 40 字符的 base62 随机串 */
function randToken(len) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
  const b = crypto.randomBytes(len)
  let s = ""
  for (let i = 0; i < len; i++) s += A[b[i] % A.length]
  return s
}

/**
 * 生成段[2] 的明文。
 *
 * @param {object} [opts]
 * @param {string} [opts.userAgent]
 * @param {string} [opts.appName]        默认 saf-captcha
 * @param {string} [opts.deviceType]     默认 desktop
 * @returns {string} 用 # 连接的 155 段
 */
export function buildFingerprint(opts = {}) {
  const {
    userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    appName = "saf-captcha",
    deviceType = "desktop",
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
  // 段[21] = base64("GvtFtsvy")，真实样本里是恒定值，不是随机
  s[21] = Buffer.from("GvtFtsvy", "utf8").toString("base64")
  s[22] = "16"
  s[32] = devId
  s[34] = String(cores)
  s[36] = win ? "Windows" : os.platform()
  s[37] = String(os.release() || "10").split(".")[0]
  s[42] = ""
  s[43] = "10-0|11-193|20-195|23-254|30-255|40-256|41-572|70-573|71-643|80-643"
  s[44] = "true"
  s[47] = "900*1440"
  s[49] = "10"
  s[67] = appName
  s[68] = "0"
  s[71] = randToken(28)
  s[72] = String(now)
  s[73] = randToken(40)
  s[74] = String(now + 500)
  s[75] = deviceType
  s[76] = "false"
  s[78] = crypto.createHash("md5").update(devId + "ua", "utf8").digest("hex")
  s[87] = String(now)
  s[88] = Buffer.from(CAPABILITY_BITS.join("#") + "#" + CAPABILITY_TAIL, "utf8").toString("base64")
  s[89] = "1"
  s[90] = "1"
  s[91] = "true"
  s[109] = "-1"

  return s.join("#")
}
