// magpie 给页面的 frame 是沙箱（connect-src 'none'），发不出网络请求。
// 真正的 UI 跑在插件的本地服务上（magpie.page.service）。
// 导航不受 connect-src 限制，所以这里把 frame 带到服务地址。
//
// 三种运行形态要分开处理：
//
//   A. 桌面窗口 / 面板与本机同机：服务在 127.0.0.1:<port>
//   B. 远程面板（如 http://10.126.126.5:3430）：浏览器在另一台机器上，
//      页面里的 127.0.0.1 指的是**浏览器那台**，不是跑 magpie 的那台。
//      这时必须用页面自己的主机名（10.126.126.5）去拼服务地址。
//   C. magpie web 给了 magpie.service 代理地址：直接用。
//
// 之前只走了 A 和 C，B 会跳到错误的 127.0.0.1，就是
// "连不上本地服务：Failed to fetch"。

(async () => {
  const label = document.getElementById("boot")
  const DEFAULT_PORT = 39873
  const SPAN = 20

  const go = (url) => {
    label.textContent = "正在打开小浣熊导入/导出…"
    location.replace(url)
  }

  /** 探测某个地址的服务（/api/ping 不需要 token）。 */
  async function alive(base, timeoutMs = 1200) {
    try {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), timeoutMs)
      const res = await fetch(base + "/api/ping", {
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

  /** 在当前主机上从 start 开始找第一个应答的端口。 */
  async function findPortOn(host, start, count = SPAN) {
    for (let i = 0; i < count; i += 1) {
      const p = start + i
      if (p > 65535) break
      // eslint-disable-next-line no-await-in-loop
      if (await alive(`http://${host}:${p}`)) return p
    }
    return 0
  }

  try {
    // 有脚本时不要走 meta refresh：那会把 magpie web 的用户带出代理
    document.querySelector('meta[http-equiv="refresh"]')?.remove()

    if (window.magpie) {
      try {
        await Promise.race([magpie.ready, new Promise((r) => setTimeout(r, 2500))])
      } catch {}

      let declared = DEFAULT_PORT
      try {
        const opts = await magpie.options.get()
        const p = Number(opts && opts.port)
        if (Number.isInteger(p) && p >= 1 && p <= 65535) declared = p
      } catch {}

      // C：magpie 自己的代理地址（web 端），最准
      const svc = String((window.magpie && magpie.service) || "").trim()
      if (svc) {
        const root = svc.endsWith("/") ? svc : svc + "/"
        go(new URL("app.html", root).href)
        return
      }

      // B：远程面板 —— 页面主机名不是回环，服务在同一个主机名上
      const host = location.hostname
      const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
      if (!loopback) {
        const hit = await findPortOn(host, declared)
        if (hit) {
          go(`http://${host}:${hit}/app.html`)
          return
        }
        // 远程主机连不上：退回本机再试一次（同机场景）
      }

      // A：本机
      const hit = await findPortOn("127.0.0.1", declared)
      go(`http://127.0.0.1:${hit || declared}/app.html`)
      return
    }

    // 没有 bridge（直接开在浏览器里）：先按页面主机名找，再按本机找
    const host = location.hostname
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
    if (!loopback) {
      const hit = await findPortOn(host, DEFAULT_PORT)
      if (hit) {
        go(`http://${host}:${hit}/app.html`)
        return
      }
    }
    const hit = await findPortOn("127.0.0.1", DEFAULT_PORT)
    go(`http://127.0.0.1:${hit || DEFAULT_PORT}/app.html`)
  } catch (err) {
    label.textContent = "页面没能启动：" + String((err && err.message) || err)
    setTimeout(() => go(`http://127.0.0.1:${DEFAULT_PORT}/app.html`), 600)
  }
})()