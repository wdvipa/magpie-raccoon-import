# 更新记录

## 0.5.0

### 新：签到（每日积分领取）能自动完成了

原社区插件的签到只会提示：

> 今日每日积分待领取：请在今天 24:00 前到小浣熊客户端或网页版
> 「资源用量 › 积分明细」点「每日积分领取」

因为小浣熊从 2026-12-09 起把每日积分改成了「手动领取 + 阿里云验证码」，
而社区插件不跑验证码。本插件把这条链路补上了。

#### 协议（实测确认）

```
POST /api/web/points/v2/daily-claim/prepare
     Authorization: Bearer <JWT>
  →  { claim_token, business_date, points }
     注意：prepare 本身不需要验证码

POST /api/web/points/v2/daily-claim
     { claim_token, captcha_param }
  →  { status: "claimed", granted_points, available_points }
```

`captcha_param` 的形态是个坑，试了很久：

| 写法 | 结果 |
|---|---|
| 对象 `{sceneId,certifyId,deviceToken,data}` | 400 request_body_error |
| 只给 `{certifyId}` | 400 request_body_error |
| `{x:1}` | 400 request_body_error |
| **JSON 字符串** `"{\"sceneId\":…}"` | 通过，进入业务校验 |

服务端对这个字符串做严格 schema（四字段齐全），并真验证 `certifyId`，
所以必须真跑一遍验证码。

#### 验证码怎么来

三级回退（`lib/captcha.mjs`）：

1. **solver** — 把求解器放到插件的 `solver/` 目录（或 `RACCOON_CAPTCHA_SOLVER`
   指定路径），纯协议生成，最快（约 4 秒）
2. **browser** — 装了 playwright 就用本机 Chrome/Edge 跑真页面，
   从网络层截 token
3. **都没有** — 明确告诉你「去网页版手动领」，不假装成功

第一步的 `certifyId` 插件自己就能拿（HMAC-SHA1 签名 + 144 字节 DeviceData，
且只有带 DeviceData 时服务端才下发 DeviceConfig），只有 `deviceToken` /
`data` 需要 JS 环境。

#### 怎么接的

包一层 `hooks.auth.checkin`：先走新链路，返回 `skip`（账号没有手动领取）
或中途出错时，**退回社区插件的原实现**。所以：

- 新账号：自动领到
- 老账号 / 其它套餐：行为和以前一样
- 求解器没装：提示去手动领，不影响其它功能

#### 实测

两个账号跑通，各 +300：

```
每日积分 +300（余额 8889），验证码来源：solver
每日积分 +300（余额 9298），验证码来源：solver
```

### 新增

- `lib/claim.mjs` — 领取协议 + 状态机
- `lib/captcha.mjs` — 验证码三级回退
- `solver/README.md` — 求解器放置说明
- `scripts/test-claim.mjs` — 24 项（离线用假 fetch，`--live` 打真接口）

## 0.4.1

### 文档：安装命令改用 GitHub 地址

README 里的安装、`plugin use`、排障示例原来都写的是**本机绝对路径**，
别人复制过去用不了。改成 GitHub 地址：

```bash
magpie plugin add github:wdvipa/magpie-raccoon-import
magpie plugin use github:wdvipa/magpie-raccoon-import raccoon
```

另附一段 `./magpie` 的本地安装写法（改代码时用）。

### 清理：示例里的真实数据

示例和注释里混进了真实测试账号、密码、token、uid：

- `README.md`、`accounts.template.json`、`lib/accounts.mjs`、
  `lib/export.mjs`、`lib/auth.mjs`、`host.mjs`、`ui/app.html`
  里的账号换成 `51234567` / `13800138000`，密码换成 `your-password`
- token 换成占位符，uid 换成假的 `pu-01a2bc34-...`

### 新：`scripts/test-hygiene.mjs`

防止以后再混进去。检查项：

- 本机绝对路径（Windows 盘符下的项目目录、用户目录）
- 真实测试账号（11 个手机号）
- 真实邮箱、真实 uid 前缀
- 真 JWT（`eyJ...` 三段）
- 短信 API 地址、代理凭据
- 模板里的 tk 必须是占位
- README 的安装命令必须是 GitHub 地址

规则本身用数组拼接，避免匹配到自己的规则定义（这个文件也在扫描
范围里）。反向测过：故意往 README 里写真实账号和本机路径，
两项都能抓到。

## 0.4.0

### 新：批量导入显示进度

一个账号要跑一次 `magpie plugin login`，几秒；批量几十个就是几分钟。
原来页面只有一个「导入中…」，看不出到哪一步、是不是卡住了。

现在导入时显示：

- 进度条 + `已完成 / 总数`
- 「正在导入第 3 / 12 个：172****9940」—— 实时更新到当前这个号
- 完整名单列表，每个号一行，标出「导入中…」「✓ 成功」「✗ 失败」，
  失败的那条鼠标悬停能看到原因
- 进度条在跑的时候有流动动画，即使卡在一个号上也知道没死

实现用 SSE（Server-Sent Events）：页面先用 `POST /api/import/stage`
把账号 JSON 暂存到服务端换个一次性 id（一整份 JSON 塞不进查询串，
也会进日志和浏览器历史），再用 `EventSource` 连
`GET /api/import/stream?stage=<id>&token=<token>`，服务边导边推。

为什么不用轮询：一个账号几秒、批量几分钟，轮询既慢又难对齐。
为什么不用 WebSocket：magpie 的 service 代理对普通 HTTP 流一路透传
（`internal/gui/pageservice.go: ResponseHeaderTimeout: 0, FlushInterval: -1`），
SSE 够用且简单。

事件：

| 事件 | 数据 |
|---|---|
| `start` | `{ total, already, totalParsed, names }` 开始，含完整名单 |
| `item` | `{ i, total, name, state:"start" }` 正在导第 i 个 |
| `item` | `{ i, total, name, ok, note }` 第 i 个的结果 |
| `end` | `{ imported, skipped, already, results, message }` 结束 |
| `error` | `{ message }` 没开始就失败（解析不出账号、找不到 CLI） |

同一份逻辑（`runImport`）同时服务 SSE 和原来的同步 `POST /api/import`，
所以命令行脚本和老页面不受影响。

注意：`/api/import/stream` 的 token 校验必须在通用的
`x-ab-token` 校验**之前**——`EventSource` 带不了自定义头，
放在后面会被挡成 403。

### 其他

- 新增 `scripts/test-progress.mjs`，26 项：事件序列、每个账号两条
  item（开始 + 结果）、一次性 stage、token 校验、全重复 / 部分重复的
  `already` 计数、解析失败走 error 事件、同步接口不回归

## 0.3.0

### 修：页面导入没真正写进 magpie

之前页面点「导入」只往本地的 `raccoon-import-state.json` 记了一条
「已导入」，既没碰 `plugin-auth.json`，也没跑 magpie 的 `settle()`
登记 `logins.json`。结果是页面提示成功但账号列表里看不到，再导一次
又提示「账号已存在」。

现在改走 `magpie plugin login raccoon`——和界面里点登录同一条路，
由 magpie 的 host 自己写文件、自己登记列表。

### 修：清空导入记录点了没反应

magpie 的页面跑在 `sandbox allow-scripts` 里，没有 `allow-modals`，
`confirm()` 被静默拦掉（不弹窗也不返回 `true`），按钮点下去什么都不会
发生。改成两次点击确认。

顺带把 `/api/reset` 从「写空对象」改成「直接删文件」——原来
`writeState` 内部吃掉了异常，写失败也照样报「已清空」。

### 修：远端导入被错误去重

去重原来只看本地记录，不看 magpie 里到底有没有这个账号。换机器、
重装 magpie、或某次导入中途失败，都会留下「记录里有、magpie 里没有」
的账号，从此永远导不进去。

现在同时核对 magpie 的真实账号列表：只有 uid（或 tk 尾段）确实
已经在 magpie 里才算重复。

### 修：`the plugin's service isn't answering`

magpie 的反向代理固定拨 package.json 里声明的
`magpie.page.service.port`（`ServicePort(options)` 在没有 `options[option]`
时直接返回 `Port`）。原实现的端口探测一遇到占用就顺延到相邻端口，
代理却还拨声明端口，于是 502。

现在死磕声明端口，5 秒内退避重试（小于 magpie 的 `pageHostWait` 7 秒），
一直被占就后台守候，旧实例一退立刻接管。

### 修：远程面板 401

接口路径原来以 `/` 开头，经 magpie 代理打开时会解析到 magpie 自己的
根（`<host>:3430/api/state`），预检被拒成 401。改成不带前导斜杠的
相对路径，两种打开方式都对。

### 修：`boot.js` 在桌面窗口下探测必然失败

magpie 页面的 CSP 是 `connect-src 'none'`，页面里发不出任何 fetch。
而且 `web=false` 时 `_magpie/service/` 直接 404（`servePluginPage` 里
的 `if !web ... http.NotFound`）。所以桌面和浏览器两条路必须分开：
不再是「探测端口」，而是直接导航。

### 新：跟随 magpie 的暗/亮色

页面跟随 magpie 的配色、主题色和字体。三条来源：

1. magpie 的 window 推的 `theme` 事件——实时生效，不用刷新
2. `boot.js` 导航前塞进 URL hash 的初始主题——避免打开时闪白
3. 直接在浏览器里打开时，跟系统的 `prefers-color-scheme`

### 新：导出补全

- `uid` 从 `accountId` 还原（老账号只有 `Raccoon-pu-…`，JWT 里没有手机号）
- 区号能识别掩码形态（`172****9940` → `+86`）
- 格式 A 带上 `_uid` 便于核对

### 其他

- `/api/state` 增加 `stateCount`、`magpieCli`、`port`，方便远端排障
- 版本号只有一个来源（`package.json`），不再两处硬编码
- 新增 `scripts/test-bind.mjs`（端口行为）、`scripts/test-import.mjs`
  （导入路径）、`scripts/test-theme.mjs`（主题逻辑），共 36 项

## 0.2.0

首个可用版本：两种账号格式的批量导入与导出、独立页面、登录菜单入口。
