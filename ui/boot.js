// 门面页：把 frame 带到真正的 UI。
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

;(() => {
  const DECLARED_PORT = 39873
  const label = () => document.getElementById("boot")

  const say = (text) => {
    const el = label()
    if (el) el.textContent = text
  }

  const go = (url) => {
    say("正在打开小浣熊导入/导出…")
    location.replace(url)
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

    // B：浏览器 / 远程面板 —— 走 magpie 自己的代理，最稳
    try {
      if (window.magpie) {
        await Promise.race([magpie.ready, new Promise((r) => setTimeout(r, 1500))])
        const svc = String(magpie.service || "").trim()
        if (svc) {
          // svc 是相对页面地址的（"../../_magpie/service/"），
          // new URL 会把它解析到 magpie 自己的地址上
          go(new URL("app.html", new URL(svc, location.href)).href)
          return
        }
      }
    } catch {
      /* 落到 A */
    }

    // A：桌面窗口 —— 页面服务和 magpie 同机，直连回环
    const p = await declaredPort()
    go(`http://127.0.0.1:${p}/app.html`)
  })()
})()
