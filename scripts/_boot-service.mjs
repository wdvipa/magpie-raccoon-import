// 测试用：只启动页面服务，不加载 vendor 的社区插件。
import { startService } from "../lib/server.mjs"

const dir = process.env.RACCOON_TEST_DIR || process.cwd()
const s = await startService({ dir, options: {} })
if (!s) console.log("[test] 服务没起来（等待接管中或放弃）")
// 不退出：守候接管需要进程活着
setInterval(() => {}, 1 << 30)
