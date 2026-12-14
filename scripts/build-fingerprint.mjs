// 构造 deviceToken 段[2] 需要的设备指纹明文。
//
// 段[2] = AES.encrypt(指纹JSON, Hex.parse(FLAG_HEX), {iv, Pkcs7}).toString()
//
// 长度规律（实测 3 个样本吻合）：
//   明文 640 → 876 字符
//   明文 864 → 1176 字符
//
// 指纹有 112 个字段（SDK 里是一张固定的 key 表），其中大部分是空串。
// 这里按「能采到的都填，采不到的留空」来构造。
import crypto from "node:crypto"
import os from "node:os"

/** SDK 里的 112 个指纹字段名（顺序固定，全部保留 —— 空值也要占位） */
export const FINGERPRINT_KEYS = [
  "0", "dghfh565", "asdfasdf", "sdfgsdf", "zxcvzxcv", "asdfccv", "sdfg433", "sdfgsf4",
  "sdfgfds4", "asdfd6", "cvxgfh6", "nvbcn65", "hdgfh65", "GNqKiMVQOyAw", "OfnVdSmIhxwg",
  "ZSfcDaumzvFB", "visWxLTJXFqx", "KlUgiJuBoZkV", "yhQRPdYymrtY", "cexdmMFamwCB",
  "gdfhvcb6", "fhgjgfhd675", "v78d98s", "vbmnbn67", "vbjghj7", "vbnmbn3", "dfxvsdf4",
  "asdfadsf34", "cvbncv6", "fghgf6", "jhgkjgh", "cvfbbv2", "fghjcv3", "vbnmvbn4",
  "fghjfgh5", "a87sg9", "dfghfg64", "lk4n6ll", "zvcxv234", "ItlBExkjIcrr",
  "GfzRbgwQjEZs", "fghjghs", "fghjfghe", "ifghjgfhjp", "nghjdfgsh", "csdfgdfd",
  "tyjhtyge", "jcvhve", "dfghcbn", "ihgnghyt", "IMVHvaqEMHTN", "wuCersyraktr",
  "IxXEXGWBUsFj", "dfghfgdh6", "koZxRuaEsloo", "ZDihxbVdSoDN", "BvOnVMdRfqNT",
  "zSWchRMnywQo", "GtwdlatZHrfF", "fRgKwlTiqcnO", "DsGVHJLwIHYY", "GijEAxuXOjAS",
  "hInFRZhwzjNi", "wertwer", "wertdxfgs", "sdfghtrh", "sdfgfdghjf", "hdfghgf",
  "gfdsfd675", "gdfggc", "gfdb5456", "asf65445", "gfdc6456", "hgvh4435", "gdffd98u9",
  "cxvcx324", "fvcb343", "xcvbrt454", "vcxb45", "bytrre54", "rewtq2354", "aYEdddIIPMLG",
  "cClIcFgdTozm", "VbdFTsqSblQo", "RtAsTGOtRUDu", "gdfh6574", "gdfgs23145", "h9w87s9",
  "v8w7102", "bgnb89435", "cvxhgftw312", "vcvbtryr43", "hgdf53425", "dfasf345",
  "dafs3455d", "gfdg3424", "fxcv342", "xc12", "qwergfd32", "dfg645", "vc234", "vv4c234",
  "fd324", "cxv324g", "nhtret", "vbgfx342", "dr5435", "vcx4321", "q9qs8g7", "asdjf789",
  "gs8d67g9", "as78f5",
]

/** 一个稳定的 32 位随机串（用作设备 id，跨进程保持一致：按机器信息派生） */
export function machineId() {
  const seed = [os.hostname(), os.platform(), os.arch(), String(os.cpus()?.length ?? 0)].join("|")
  return crypto.createHash("md5").update(seed, "utf8").digest("hex")
}

/**
 * 采集一份设备指纹。
 *
 * 纯 Node 能拿到的都填上，拿不到的留空 —— 服务端不会因为某个字段空就拒绝，
 * 它看的是整体的一致性和 deviceToken 的 MD5 校验。
 *
 * @param {{ platform?: string, appName?: string, userAgent?: string, language?: string }} [opts]
 */
export function collectFingerprint(opts = {}) {
  const {
    platform = "W.10056",
    appName = "saf-aliyun-com",
    userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    language = "zh-CN",
  } = opts

  const now = Date.now()
  const devId = machineId()
  const cp = os.cpus()?.[0]?.model || ""
  const totalMem = String(Math.round((os.totalmem() || 0) / 1024 ** 3))

  // 默认全空，然后填能采到的
  const fp = {}
  for (const k of FINGERPRINT_KEYS) fp[k] = ""

  Object.assign(fp, {
    "0": platform,
    dghfh565: platform,
    sdfg433: os.platform() === "win32" ? "Win32" : os.platform(),
    sdfgsf4: "Chrome",
    sdfgfds4: "131.0.0.0",
    vbmnbn67: Math.max(1, os.cpus()?.length ?? 4),
    vbnmvbn4: devId,
    a87sg9: Math.max(1, os.cpus()?.length ?? 4),
    lk4n6ll: os.platform() === "win32" ? "Windows" : os.platform(),
    zvcxv234: String(os.release() || "").split(".")[0] || "10",
    csdfgdfd: true,
    tyjhtyge: true,
    dfghcbn: "1440*900",
    IMVHvaqEMHTN: 10,
    koZxRuaEsloo: "https://xiaohuanxiong.com/work/home",
    wertdxfgs: "131.0.0.0",
    sdfghtrh: userAgent,
    gfdsfd675: appName,
    gdfggc: 1,
    gfdc6456: devId.slice(0, 40),
    hgvh4435: now,
    gdffd98u9: devId.slice(0, 40),
    cxvcx324: now,
    fvcb343: "desktop",
    bytrre54: crypto.createHash("md5").update(devId + language, "utf8").digest("hex"),
    aYEdddIIPMLG: userAgent.replace(/^Mozilla\//, ""),
    gdfgs23145: "1",
    h9w87s9: "1",
    v8w7102: now,
    as78f5: ["Chromium", "Chrome", "Not)A;Brand"],
    dfghfgdh6: "00000566e6000000000000000e3fbc0000000000e951000000",
    dfghfg64: cp.slice(0, 40),
    v78d98s: totalMem,
  })

  return fp
}

/** 把指纹序列化成段[2] 的明文（紧凑 JSON，和 SDK 一致） */
export function fingerprintPlain(fp = collectFingerprint()) {
  return JSON.stringify(fp)
}
