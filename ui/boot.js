// magpie 给页面的 frame 是沙箱（connect-src 'none'），发不出网络请求。
// 真正的 UI 跑在插件的本地服务上（magpie.page.service）。
// 导航不受 connect-src 限制，所以这里把 frame 带到服务地址。

(async () => {
  const label = document.getElementById("boot")
  const FALLBACK_PORT = 39873
  try {
    // 有脚本时不要走 meta refresh：那会把 magpie web 的用户带出代理
    document.querySelector('meta[http-equiv="refresh"]')?.remove()

    if (!window.magpie) {
      label.textContent = "正在打开小浣熊导入/导出…"
      location.replace(`http://127.0.0.1:${FALLBACK_PORT}/app.html`)
      return
    }

    await magpie.ready

    let port = FALLBACK_PORT
    try {
      const opts = await magpie.options.get()
      const p = Number(opts && opts.port)
      if (Number.isInteger(p) && p >= 1 && p <= 65535) port = p
    } catch {
      // 没设端口就用包里的默认值
    }

    const svc = String(magpie.service || "").trim()
    const root = svc ? (svc.endsWith("/") ? svc : svc + "/") : `http://127.0.0.1:${port}/`
    label.textContent = "正在打开小浣熊导入/导出…"
    location.replace(new URL("app.html", root).href)
  } catch (err) {
    label.textContent = "页面没能启动：" + String((err && err.message) || err)
  }
})()
