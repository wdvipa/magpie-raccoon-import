// magpie 给页面的 frame 是沙箱（connect-src 'none'），发不出网络请求。
// 真正的 UI 跑在插件的本地服务上（magpie.page.service）。
// 导航不受 connect-src 限制，所以这里把 frame 带到服务地址。
//
// 端口可能不是包里声明的那个：被占用时服务会自动往后找一个空端口。
// 所以这里不写死端口，而是先在候选端口上问 /api/ping（不需要 token），
// 谁应答就去谁那里。

(async () => {
  const label = document.getElementById("boot")
  const DEFAULT_PORT = 39873
  const SPAN = 20

  const go = (url) => {
    label.textContent = "正在打开小浣熊导入/导出…"
    location.replace(url)
  }

  /** 探测某个端口的服务（/api/ping 不需要 token，只回一句 ok）。 */
  async function alive(port, timeoutMs = 900) {
    try {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), timeoutMs)
      const res = await fetch(`http://127.0.0.1:${port}/api/ping`, {
        cache: "no-store",
        signal: ctl.signal,
      })
      clearTimeout(t)
      if (!res.ok) return false
      const j = await res.json().catch(() => null)
      return Boolean(j && j.ok && j.app === "raccoon-import")
    } catch {
      return false
    }
  }

  /** 从 start 开始找第一个应答的端口。 */
  async function findPort(start, count = SPAN) {
    for (let i = 0; i < count; i += 1) {
      const p = start + i
      if (p > 65535) break
      // eslint-disable-next-line no-await-in-loop
      if (await alive(p)) return p
    }
    return 0
  }

  try {
    // 有脚本时不要走 meta refresh：那会把 magpie web 的用户带出代理
    document.querySelector('meta[http-equiv="refresh"]')?.remove()

    // 1) magpie 给了 service 地址就直接用（最准）
    if (window.magpie) {
      try {
        await Promise.race([
          magpie.ready,
          new Promise((r) => setTimeout(r, 2500)),
        ])
      } catch {}

      let declared = DEFAULT_PORT
      try {
        const opts = await magpie.options.get()
        const p = Number(opts && opts.port)
        if (Number.isInteger(p) && p >= 1 && p <= 65535) declared = p
      } catch {}

      // service 是 magpie 自己的代理地址（web 端），优先用它
      const svc = String((window.magpie && magpie.service) || "").trim()
      if (svc) {
        const root = svc.endsWith("/") ? svc : svc + "/"
        go(new URL("app.html", root).href)
        return
      }

      // 没给 service：在自己声明的端口附近找
      const hit = await findPort(declared)
      go(`http://127.0.0.1:${hit || declared}/app.html`)
      return
    }

    // 2) 没有 bridge（直接开在桌面窗口）：从默认端口往后找
    const hit = await findPort(DEFAULT_PORT)
    go(`http://127.0.0.1:${hit || DEFAULT_PORT}/app.html`)
  } catch (err) {
    label.textContent = "页面没能启动：" + String((err && err.message) || err)
    // 兜底：直接跳默认端口
    setTimeout(() => go(`http://127.0.0.1:${DEFAULT_PORT}/app.html`), 600)
  }
})()
