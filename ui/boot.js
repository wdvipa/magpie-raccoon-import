// 门面页：把 frame 带到真正的 UI，并把 magpie 的配色一起带过去。
//
// 为什么要绕这一下 —— magpie 给插件页面的 CSP 是：
//   internal/gui/pluginpage.go: pagePolicy()
//     sandbox allow-scripts
//     default-src 'none'
//     connect-src 'none'      ← 页面里 fetch / XHR / WebSocket 全被拦
//     frame-src 'none'
//     form-action 'none'
// 所以插件页面自己发不出任何网络请求（不是我不想写，是浏览器直接拒）。
// 导航不受 connect-src 约束，只有导航这条路。
//
// 两条路，取决于 magpie 是把页面给桌面窗口还是给浏览器：
//
//   A. 桌面窗口（magpie web 关着）
//      internal/gui/pluginpage.go: servePluginPage(rw, r, web=false)
//        if strings.HasPrefix(rel, pageServicePath) {
//            if !web || ... { http.NotFound }   ← _magpie/service/ 直接 404
//        }
//      所以桌面下代理路径不存在，必须自己去 127.0.0.1:<port>。
//
//   B. 浏览器 / 远程面板（magpie web）
//      internal/gui/pageservice.go: servePageService()
//        反向代理到 127.0.0.1:<service.port>
//      并且 /api/plugin-pages 会把 Service 填成 "_magpie/service/" 相对路径，
//      bridge 把它解析成 magpie.service（绝不要自己拼 127.0.0.1：那指的是
//      浏览器那台机器，不是跑 magpie 的那台）。
//
// 端口为什么能写死：magpie 的反向代理固定拨 package.json 里声明的
// magpie.page.service.port（ServicePort(options) 在没有 options[option]
// 时直接返回 Port），而 lib/server.mjs 现在死磕同一个端口、绝不漂移。
// 两边必须是同一个数：39873。
//
// 主题：lib/server.mjs 提供的 app.html 不在 magpie 的 frame 里（是导航
// 过去的独立文档），拿不到 bridge 的 theme 事件。所以在导航前把 magpie
// 此刻的配色读出来，塞进 URL 的 hash 一起带走；app.html 拿到后自己应用。
// 之后主题再变，app.html 会重新载入（见 applyTheme 的 storage 监听）。
//
//   主题来自 bridge 的 magpie.theme：internal/gui/assets/pluginpages.js
//   theme() 返回 { dark, lang, tokens, wall }，tokens 是
//   ["bg","card","fg","fg-2","muted","faint","line","accent","accent-soft",
//    "accent-fg","green","red","amber","font","code"] 这些 CSS 变量的值。

;(() => {
  const DECLARED_PORT = 39873
  const label = () => document.getElementById("boot")

  const say = (text) => {
    const el = label()
    if (el) el.textContent = text
  }

  /** 把主题编码进 hash：app.html 用 #theme=<base64url(json)> 读它。 */
  const withTheme = (url, theme) => {
    try {
      if (!theme) return url
      // 只带用得上的字段：整份 tokens 有时能有几 KB
      const slim = {
        dark: !!theme.dark,
        lang: theme.lang || "",
        tokens: theme.tokens || {},
        wall: !!theme.wall,
      }
      const json = JSON.stringify(slim)
      // encodeURIComponent + btoa 对非 ASCII 会炸，先转 UTF-8 字节
      const bytes = new TextEncoder().encode(json)
      let bin = ""
      for (const b of bytes) bin += String.fromCharCode(b)
      const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
      const u = new URL(url)
      u.hash = "theme=" + b64
      return u.href
    } catch {
      return url
    }
  }

  const go = (url, theme) => {
    say("正在打开小浣熊导入/导出…")
    location.replace(withTheme(url, theme))
  }

  // 有脚本在跑就别让 meta refresh 抢跑（那会把 magpie web 的用户带出代理）
  const dropMeta = () => {
    document.querySelector('meta[http-equiv="refresh"]')?.remove()
  }

  /** 尽力问一下 magpie 声明的端口；问不到就用默认值。 */
  async function declaredPort() {
    try {
      if (!window.magpie) return DECLARED_PORT
      await Promise.race([magpie.ready, new Promise((r) => setTimeout(r, 1500))])
      const opts = await magpie.options.get()
      const p = Number(opts && opts.port)
      if (Number.isInteger(p) && p >= 1 && p <= 65535) return p
    } catch {
      /* bridge 不在或 options 读不到，用默认值 */
    }
    return DECLARED_PORT
  }

  ;(async () => {
    dropMeta()

    // 先拿主题（magpie.ready 之后才有）
    let theme = null
    try {
      if (window.magpie) {
        await Promise.race([magpie.ready, new Promise((r) => setTimeout(r, 1500))])
        theme = magpie.theme || null
      }
    } catch {
      /* 拿不到就不带主题，app.html 用默认浅色 */
    }

    // B：浏览器 / 远程面板 —— 走 magpie 自己的代理，最稳
    try {
      if (window.magpie) {
        const svc = String(magpie.service || "").trim()
        if (svc) {
          // svc 是相对页面地址的（"../../_magpie/service/"），
          // new URL 会把它解析到 magpie 自己的地址上
          go(new URL("app.html", new URL(svc, location.href)).href, theme)
          return
        }
      }
    } catch {
      /* 落到 A */
    }

    // A：桌面窗口 —— 页面服务和 magpie 同机，直连回环
    const p = await declaredPort()
    go(`http://127.0.0.1:${p}/app.html`, theme)
  })()
})()
