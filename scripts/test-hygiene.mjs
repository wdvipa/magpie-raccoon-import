// 检查仓库里有没有不该提交的真实凭据 / 本地路径。
//
// 为什么需要它：这个插件是公开仓库，示例里很容易顺手粘进真实账号、
// token、密码、本机绝对路径。一次疏忽就是一次泄露。
//
// 用法：node scripts/test-hygiene.mjs
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")

let failed = 0
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed += 1
}

/** 要检查的文本文件后缀。 */
const EXTS = new Set([".md", ".json", ".mjs", ".js", ".html", ".cmd", ".txt", ".yml", ".yaml"])

/** 不看的目录。
 *
 * `.deobf` 是本地逆向工作区，已经在 .gitignore 里，永远不会提交。
 * 里面的脚本会大量出现本机绝对路径（分析产物），扫它会一直误报。
 */
const SKIP_DIRS = new Set(["node_modules", ".git", "vendor", ".deobf"])

/** 这些文件名本身不提交（本地状态）。 */
const SKIP_FILES = new Set(["package-lock.json", "bun.lock"])

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = path.join(dir, name)
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) walk(full, out)
    else if (EXTS.has(path.extname(name).toLowerCase()) && !SKIP_FILES.has(name)) out.push(full)
  }
  return out
}

const files = walk(ROOT)

/**
 * 禁止出现的模式。
 *
 * 每一条要么是真实数据，要么是只在本机成立的东西。
 * 占位示例用 51234567 / 13800138000 / your-password 这类明显假的。
 *
 * 注意：规则本身不能写成完整字面量，否则会匹配到自己（这个文件也在
 * 扫描范围里）。所以长串一律用数组拼，或者用字符类打断。
 */
const join = (...p) => p.join("")
const BANS = [
  // 本机绝对路径（Windows 盘符 + 中文项目名）
  { re: new RegExp("[A-Za-z]:[\\\\/]" + join("Pro", "jet")), why: "本机绝对路径" },
  // 用户名
  { re: new RegExp(join("Users", "[\\\\/]", "Admini", "strator")), why: "本机用户目录" },
  // 真实测试账号（这些是使用者提供过的，不能进公开仓库）
  { re: new RegExp(join("9473", "2915")), why: "真实账号" },
  { re: new RegExp(join("9367", "1690")), why: "真实账号" },
  { re: new RegExp(join("17170", "245145")), why: "真实账号" },
  { re: new RegExp(join("17200", "969940")), why: "真实账号" },
  { re: new RegExp(join("15658", "555056")), why: "真实账号" },
  { re: new RegExp(join("15008", "229662")), why: "真实账号" },
  { re: new RegExp(join("15008", "229113")), why: "真实账号" },
  { re: new RegExp(join("19733", "718402")), why: "真实账号" },
  { re: new RegExp(join("13874", "928130")), why: "真实账号" },
  { re: new RegExp(join("17010", "112059")), why: "真实账号" },
  { re: new RegExp(join("9572", "9012")), why: "真实账号" },
  // 个人 QQ 邮箱 —— 规则里不写具体地址，否则规则本身就成了泄露源
  { re: /[A-Za-z0-9._%+-]+@qq\.com/, why: "真实邮箱" },
  // 真实 uid 前缀（示例里应该用假的）
  { re: new RegExp(join("pu-01a2", "375e-4541")), why: "真实 uid" },
  { re: new RegExp(join("pu-01a2", "587e-5c4c")), why: "真实 uid" },
  { re: new RegExp(join("pu-01a2", "5880-454b")), why: "真实 uid" },
  { re: new RegExp(join("pu-01a2", "5920-a174")), why: "真实 uid" },
  // 真 JWT：三段 base64url，头里必然有 eyJ
  { re: new RegExp(join("eyJ", "[A-Za-z0-9_-]{20,}\\.", "eyJ", "[A-Za-z0-9_-]{20,}\\.", "[A-Za-z0-9_-]{10,}")), why: "真实 JWT" },
  // 接码平台记录接口 —— 同样只写路径特征，不写域名
  { re: /\/api\/v1\/smpp\/record\?token=/, why: "接码 API" },
  // 代理凭据：域名里带这些标记且后面跟端口和密码
  { re: new RegExp(join("(", "22ip", "|", "jlip", ")\\.cc:\\d+\\|")), why: "代理凭据" },
]

const hits = []
for (const f of files) {
  let text
  try {
    text = readFileSync(f, "utf8")
  } catch {
    continue
  }
  const rel = path.relative(ROOT, f).replace(/\\/g, "/")
  for (const { re, why, requires } of BANS) {
    // requires：只有该文件里同时出现这些标识才判（减少误报）
    if (requires && !requires.test(text)) continue
    const m = re.exec(text)
    if (!m) continue
    // 找出所在行号，方便定位
    const line = text.slice(0, m.index).split("\n").length
    hits.push({ file: rel, line, why, sample: m[0].slice(0, 40) })
  }
}

// ---------------------------------------------------------------------------
// 精确比对：本地 secrets 文件里的真实密钥能不能在待提交文件里找到
//
// 比「按形态猜」准得多 —— 我们确知哪些值是真密钥，直接字符串包含判断。
// ---------------------------------------------------------------------------
const SECRETS = path.join(ROOT, ".raccoon-secrets.mjs")
if (existsSync(SECRETS)) {
  try {
    const txt = readFileSync(SECRETS, "utf8")
    const obj = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1))
    const reals = Object.values(obj).filter((v) => typeof v === "string" && v.length >= 14)
    if (reals.length) {
      for (const f of files) {
        // 跳过本地文件（secrets / profile 都是 gitignored 的）
        const base = path.basename(f)
        if (base === ".raccoon-secrets.mjs" || base === ".raccoon-profile.json") continue
        if (base.startsWith(".device-")) continue
        let text
        try {
          text = readFileSync(f, "utf8")
        } catch {
          continue
        }
        const rel = path.relative(ROOT, f).replace(/\\/g, "/")
        for (const v of reals) {
          const i = text.indexOf(v)
          if (i < 0) continue
          const line = text.slice(0, i).split("\n").length
          hits.push({
            file: rel,
            line,
            why: "secrets 里的真实密钥",
            sample: v.slice(0, 4) + "…（长度 " + v.length + "）",
          })
        }
      }
    }
  } catch {
    // secrets 文件格式不对就跳过这项检查
  }
}

if (hits.length) {
  console.log("发现不该提交的内容：\n")
  for (const h of hits) console.log(`  ${h.file}:${h.line}  ${h.why}  → ${h.sample}`)
  console.log()
}
check("仓库里没有真实凭据 / 本机路径", hits.length === 0, hits.length ? `${hits.length} 处` : "")

// --- 另外检查：示例里的 tk 是不是占位
{
  const tpl = readFileSync(path.join(ROOT, "accounts.template.json"), "utf8")
  check(
    "模板里 tk 是占位而不是真 token",
    !/eyJ[A-Za-z0-9_-]{20,}\./.test(tpl),
    /eyJ[A-Za-z0-9_-]{20,}\./.test(tpl) ? "含真 JWT" : "",
  )
}

// --- README 的命令都是可复制的（不指向本机路径）
{
  const readme = readFileSync(path.join(ROOT, "README.md"), "utf8")
  check(
    "README 的安装命令用 GitHub 地址",
    /magpie plugin add github:wdvipa\/magpie-raccoon-import/.test(readme),
  )
  check(
    "README 不再出现本机绝对路径",
    // 复用 BANS[0]，不在这里重复写项目名（规则文件本身也会被扫描）
    !BANS[0].re.test(readme),
  )
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
