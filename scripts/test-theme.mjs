// 验证主题逻辑：hash 解码、tokens 映射、message 事件。
//
// 不起浏览器：把 app.html 里那段脚本抠出来，在最小 DOM 假体上跑。
//
// 用法：node scripts/test-theme.mjs
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")

let failed = 0
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`)
  if (!ok) failed += 1
}

/** 从 app.html 里取出内联脚本（页面自己的那段，不是注释里的示例）。 */
function inlineScript() {
  const html = readFileSync(path.join(ROOT, "ui", "app.html"), "utf8")
  const m = /<script>([\s\S]*?)<\/script>/.exec(html)
  if (!m) throw new Error("app.html 里找不到 <script>")
  return m[1]
    .replaceAll("__AB_TOKEN__", "t")
    .replaceAll("__AB_PORT__", "1")
    .replaceAll("__AB_VERSION__", "0")
}

// ---------------------------------------------------------------- DOM 假体

function makeDom({ hash = "", dark = false } = {}) {
  const styleMap = new Map()
  const root = {
    dataset: {},
    style: {
      colorScheme: "",
      setProperty: (k, v) => styleMap.set(k, v),
      getPropertyValue: (k) => styleMap.get(k) || "",
    },
  }
  const listeners = new Map()
  const mediaListeners = []

  const el = () => ({
    className: "",
    textContent: "",
    innerHTML: "",
    style: {},
    value: "",
    checked: false,
    addEventListener: () => {},
    appendChild: () => {},
    querySelectorAll: () => [],
    onclick: null,
  })

  const doc = {
    documentElement: root,
    title: "",
    hash,
    getElementById: () => el(),
    createElement: () => el(),
    querySelectorAll: () => [],
    addEventListener: () => {},
  }

  const win = {
    document: doc,
    location: { hash, replace: () => {} },
    addEventListener: (t, fn) => {
      if (!listeners.has(t)) listeners.set(t, [])
      listeners.get(t).push(fn)
    },
    matchMedia: (q) => ({
      matches: q.includes("dark") ? dark : false,
      addEventListener: (_e, fn) => mediaListeners.push(fn),
    }),
    setTimeout,
    clearTimeout,
    confirm: () => true,
    fetch: () => Promise.reject(new Error("no network")),
  }
  return { win, root, styleMap, listeners, fire: (type, data) => {
    for (const fn of listeners.get(type) || []) fn({ data, source: null })
  } }
}

// ---------------------------------------------------------------- 跑脚本

function run(dom) {
  const src = inlineScript()
  // 页面脚本末尾有启动 IIFE（会 fetch），网络被拒也没关系，它自己 catch
  const fn = new Function(
    "window", "document", "location", "matchMedia", "atob", "btoa",
    "TextDecoder", "TextEncoder", "Uint8Array", "navigator", "console",
    src,
  )
  fn(
    dom.win, dom.win.document, dom.win.location, dom.win.matchMedia,
    globalThis.atob, globalThis.btoa, TextDecoder, TextEncoder,
    Uint8Array, { clipboard: { writeText: async () => {} } },
    { log() {}, error() {}, warn() {} },
  )
}

const b64url = (obj) => {
  const json = JSON.stringify(obj)
  const bytes = new TextEncoder().encode(json)
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

// --- 1. 没有主题、也没有系统暗色 → 亮色
{
  const d = makeDom({})
  run(d)
  check("无主题 → 亮色", d.root.dataset.theme === "light", d.root.dataset.theme)
}

// --- 2. 没有 magpie 主题，但系统是暗色 → 暗色
{
  const d = makeDom({ dark: true })
  run(d)
  check("无 magpie 主题 + 系统暗色 → 暗色", d.root.dataset.theme === "dark", d.root.dataset.theme)
}

// --- 3. hash 里带暗色主题 → 立刻是暗色（不闪白）
{
  const theme = {
    dark: true,
    lang: "zh",
    tokens: { bg: "#101216", card: "#191c21", fg: "#e6e9ee", line: "#2a2f36", accent: "#34d399" },
    wall: false,
  }
  const d = makeDom({ hash: "#theme=" + b64url(theme) })
  run(d)
  check("hash 主题 → dark", d.root.dataset.theme === "dark", d.root.dataset.theme)
  check("hash 主题 → 用 magpie 的 bg", d.styleMap.get("--bg") === "#101216", d.styleMap.get("--bg"))
  check("hash 主题 → 用 magpie 的 accent", d.styleMap.get("--brand") === "#34d399", d.styleMap.get("--brand"))
  check("hash 主题 → 用 magpie 的 fg", d.styleMap.get("--text") === "#e6e9ee", d.styleMap.get("--text"))
}

// --- 3b. 输入框底色跟着 magpie 的 pane（暗色下不能是白的）
{
  const darkTheme = {
    dark: true,
    tokens: { bg: "#101216", card: "#191c21", pane: "#121418", fg: "#e6e9ee", line: "#2a2f36" },
  }
  const d = makeDom({ hash: "#theme=" + b64url(darkTheme) })
  run(d)
  check("暗色：--field 来自 pane", d.styleMap.get("--field") === "#121418", d.styleMap.get("--field"))
  check("暗色：--field 不是白色", d.styleMap.get("--field") !== "#fcfdfe" && d.styleMap.get("--field") !== "#fff")

  const lightTheme = {
    dark: false,
    tokens: { bg: "#ffffff", card: "#ffffff", pane: "#f7f8fa", fg: "#111111" },
  }
  const d2 = makeDom({ hash: "#theme=" + b64url(lightTheme) })
  run(d2)
  check("亮色：--field 来自 pane", d2.styleMap.get("--field") === "#f7f8fa", d2.styleMap.get("--field"))
}

// --- 4. 之后 magpie 推 message 切换主题 → 实时更新
{
  const d = makeDom({})
  run(d)
  check("初始亮色", d.root.dataset.theme === "light", d.root.dataset.theme)

  d.fire("message", {
    magpie: 1,
    event: "theme",
    data: {
      dark: true,
      tokens: { bg: "#0b0d10", card: "#14171b", fg: "#dfe4ea", muted: "#8b949f", line: "#252a31", accent: "#4ade80" },
    },
  })
  check("实时切到暗色", d.root.dataset.theme === "dark", d.root.dataset.theme)
  check("实时更新 --bg", d.styleMap.get("--bg") === "#0b0d10", d.styleMap.get("--bg"))
  check("实时更新 --muted", d.styleMap.get("--muted") === "#8b949f", d.styleMap.get("--muted"))

  // 再切回亮色
  d.fire("message", {
    magpie: 1,
    event: "theme",
    data: { dark: false, tokens: { bg: "#ffffff", fg: "#111111", accent: "#0b7a5a" } },
  })
  check("实时切回亮色", d.root.dataset.theme === "light", d.root.dataset.theme)
  check("实时更新 --bg（亮）", d.styleMap.get("--bg") === "#ffffff", d.styleMap.get("--bg"))
}

// --- 5. 不是 magpie 的消息不理会
{
  const d = makeDom({})
  run(d)
  d.fire("message", { magpie: 1, event: "theme", data: { dark: true } })
  check("magpie 消息生效", d.root.dataset.theme === "dark")
  d.fire("message", { hello: "world", event: "theme", data: { dark: false } })
  check("非 magpie 消息被忽略", d.root.dataset.theme === "dark", d.root.dataset.theme)
  d.fire("message", null)
  check("null 消息不崩", d.root.dataset.theme === "dark")
}

// --- 6. magpie 给过主题后，系统配色变化不再覆盖
{
  const d = makeDom({})
  run(d)
  d.fire("message", { magpie: 1, event: "theme", data: { dark: true, tokens: { bg: "#000" } } })
  check("magpie 主题生效", d.root.dataset.theme === "dark")
  check("已记录 magpie 给过主题", d.win.__magpieThemed === true)
}

// --- 7. boot.js 能把主题编进 hash，app.html 能解出来（端到端一致性）
{
  // 手工复现 boot.js 的 withTheme 编码
  const theme = { dark: true, lang: "zh", tokens: { bg: "#123456", accent: "#abcdef" }, wall: true }
  const encoded = b64url({ dark: !!theme.dark, lang: theme.lang || "", tokens: theme.tokens || {}, wall: !!theme.wall })
  const d = makeDom({ hash: "#theme=" + encoded })
  run(d)
  check("boot.js 编码 → app.html 解码一致", d.styleMap.get("--bg") === "#123456", d.styleMap.get("--bg"))
  check("boot.js 编码的 dark 生效", d.root.dataset.theme === "dark")
}

// --- 8. 坏的 hash 不崩
{
  const d = makeDom({ hash: "#theme=!!!notbase64!!!" })
  run(d)
  check("坏 hash 不崩、退回亮色", d.root.dataset.theme === "light", d.root.dataset.theme)
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过")
process.exit(failed ? 1 : 0)
