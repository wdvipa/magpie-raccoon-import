# 更新记录

## 0.7.1（2026-12-25）

- 修复 403 只换号不标记：`resets_at` 只对 quota/credit 类失败生效，
  裸 429 被 magpie 读成短时 rate limit。错误文案补上 magpie 自己的
  suspended-account hint 句，magpie 据此标记账号不可用
  （failRestricted，直到手动 Check again）。

## 0.7.0（2026-12-25）

### 同步社区插件 `@magpie-community/opencode-raccoon-auth` 0.1.46

- `vendor/opencode-raccoon-auth.mjs` 从社区版 0.1.34 更新到 0.1.46
  （上游 commit 6d778502），`vendor/README-upstream.md` 同步。
  vendor 此前为上游原样副本、无本地改动，本次整份替换。

### 403 自动标记账号不可用并换号

- 聊天请求返回账号级 403（JSON 业务 code/文案）时，改答 429 +
  `resets_at`/`Retry-After`（24 小时），magpie 据此标记该账号不可用
  并切换到其他账号，不再反复打同一个坏账号。
- WAF 403（空 body/非 JSON）与 200114 模型服务拒绝不标记——
  那是全账号问题，标记只会把账号池逐个杀光。
- 新增 `scripts/test-forbidden.mjs` 回归测试。

## 0.6.0（2026-12-18）

### 导入兼容「无账号/密码」格式（uid + token + credit）

- `lib/accounts.mjs`：`credit` 作为积分别名；`nickname` 作为号码兜底；
  区号缺失时从 JWT `nation_code` 推；显示名统一走掩码手机号。

### 设置页底部新增「手动签到」表格

- 列出 magpie 里的小浣熊账号（账号 / 启用状态 / 结果 / 操作），可逐个「领取」
  当天每日积分，也可「全部签到」；验证码走页面配置的 HTTP 解码器。
- 新增 `POST /api/checkin {slot}`：服务端按账号取 access token 调 `dailyClaim`，
  返回 `{outcome, credit, message}`。
- 同表格新增「手机奖励」：`POST /api/web/mobile/v1/login/points/grant`
  （`X-Client-Platform: app-android` + `X-Client-Version: v1.1.3`，实测 3000 积分）；
  新增 `lib/mobile.mjs`、`scripts/mobile.mjs`（`npm run mobile`）。

### 同步社区插件 `@magpie-community/opencode-raccoon-auth` 0.1.34

- `vendor/opencode-raccoon-auth.mjs` 更新到社区版 0.1.34（2050 → 2471 行），
  `vendor/README-upstream.md` 同步。
- 社区版新增：手机号+密码登录（`passwordSignIn` / `encryptCredential` / `splitPhone`）、
  领取等待记录（`claimWaitsToday` / `readClaimWaits` / `setClaimWait`）、
  桌面端会话头（`clientChatHeaders`）、版本探测（`systemVersion`）等。
- `host.mjs` 对 `hooks.auth.checkin` 的包装接口不变，仍可正常接管签到。

### 页面改名「小浣熊设置」，新增解码器配置

- 「小浣熊导入/导出」页面改名为「小浣熊设置」（`package.json` 页面标题、
  `ui/index.html`、`ui/app.html`、`boot.js` 文案同步）。
- 页面底部新增「验证码解码器」：HTTP 地址 + 鉴权 token，可保存、显示 token、
  测试连接；保存到 magpie 配置目录的 `raccoon-settings.json`，下次求解生效。
- 插件读取顺序：环境变量 `RACCOON_CAPTCHA_API` / `RACCOON_CAPTCHA_API_TOKEN`
  优先于设置文件；页面会提示被环境变量覆盖。
- 解码器服务默认开启鉴权：首次启动生成 `auth_token.txt`，
  `/health` 只返回 `{"ok":true,"status":"online"}`，`--no-auth` 可关闭鉴权。
- 「测试连接」只打 `/health`，不消耗求解资源；token 在真正求解时校验。

### 验证码：移除本机求解器与 vm 路径（临时）

- 删除本机求解器路径：`findSolver()` / `solveViaSolver()` / `RACCOON_CAPTCHA_SOLVER` /
  `solver/` 目录。验证码统一走 HTTP 解码器（`RACCOON_CAPTCHA_API`）。
- vm 路径（`lib/purevm.mjs`、`lib/captcha-sdk/`、`scripts/test-purevm.mjs`）暂时从仓库移除，
  相关 npm script / 文档 / 测试引用同步清理；备份在仓库外的
  `_removed_vm_20261216/`。
- 当前回退顺序：HTTP → 纯协议 → 飞林 → 浏览器。

### 验证码：新增 HTTP 解码器接口（插件优先走它）

- 新增 `RACCOON_CAPTCHA_API`（默认 `http://127.0.0.1:8787`）：插件先 `POST /solve`
  把 scene 交给独立解码器，服务端用 iv8oss 生成 `{certifyId, deviceToken, data}`。
  插件机器不再需要 Python / py312 / 本机求解器，只要能连到接口。
- 新增 `RACCOON_CAPTCHA_API_TOKEN`，对应服务端 `ALW_API_TOKEN`（`Authorization: Bearer`）。
- 接口连不上或求解失败时，自动回落纯协议 → 飞林 → 浏览器链路。
- 服务端代码：独立解码器服务（一键启动脚本随服务一起分发），
  接口契约见该目录 `README.md` 第二点五节。

### 验证码：纯 Node 能跑通阿里云 SDK，但**服务端大概率仍拒**

这轮的目标是「不依赖 iv8oss、不开浏览器，纯 Node 出验证码」。
**工程上跑通了，协议上没打通。**

产物格式完全正确（段长、MD5 自校验、四字段严格相等都过），但服务端
多数时候仍回 `captcha_invalid`。同账号、同时刻、与 iv8oss 交替对照：

| 实现 | 结果 |
|---|---|
| 纯 Node vm | 0/3、0/8、0/10 —— 多数轮次全拒 |
| iv8oss | 稳定通过（同样 112 帧） |

中间有两次看起来"修好了"（一次 `200 claimed`、一次 4/4），都无法复现。
**这是本版最重要的一条：不要相信"某个参数调对了就通了"，必须做 A/B 对照。**

已排除的假设（都做过对照实验）：

- ✗ `data` 帧数不够 —— 79 帧的历史样本能过，113 帧的新样本反而被拒
- ✗ `data` 头字节 `[11]` —— 原值就是真实值 `0x13` 时照样被拒
- ✗ `deviceToken` 段长 —— 补齐段[20]/[88] 到 1176 后仍被拒
- ✗ 账号/时段限流 —— 冷却 5 分钟后仍拒，同刻 iv8oss 能过

真实差距在**能力检测**：段[20]（canvas 哈希）、段[88]（能力位图）采不到，
因为沙箱没有真实像素渲染。要补需要接 `node-canvas` / `skia-canvas`。

因此 `solveCaptcha()` 把 vm 排最前面只是「便宜的先试一次」，
过不了自动落到 iv8oss —— **能稳定过验证的仍然是 iv8oss**。

#### 顺带纠正的三个错误结论

之前在 `.deobf/fl/DEOBF-RESULT.md` 里写成「不可能」的判断，这轮实测推翻：

| 原结论 | 实测 |
|---|---|
| `DeviceConfig = AES(ACCESS_SEC, ...)` | 是 **`AES(RES_KEY, ...)`**，key 用错导致前面所有解密失败 |
| `captcha_param.data` 只能靠运行时闭包、无法离线 | 不需要离线复现 —— 让 SDK 自己跑就有 |
| 纯 Node 必然 `captcha_invalid` | 16:14 实测成功领到 +300 |

#### 跑通它必须修的四处

1. **`querySelector` 要支持标签名** —— `sg.NNN` 往 `querySelector("head")`
   插样式，返回 null 就抛 `Couldn't find a style target`，整个模块中断。
2. **`getInstance` 是延迟的** —— SDK 用 `setTimeout(..., 5000)` 排在
   dynamicJS 加载之后；不等它就是 `no-inst`。
3. **Canvas 2D 不能因缺方法就抛** —— 否则采指纹链中断，
   `getToken()` 永远返回 `WEB_PREID` 占位（不是服务端要的 `WEB`）。
4. **事件系统必须是真的** —— `addEventListener` 若是 noop，
   轨迹全丢，`data` 只有 240B（真实 328B+）。

#### 与真实环境的差距（已定量）

| 项 | 纯 Node vm | 真实 / iv8oss |
|---|---|---|
| `deviceToken` 段长 | `3,81,1048,1,32` | `3,81,1176,1,32` |
| 指纹字符数 | 774 | 875 |
| 段[20] canvas 哈希 | 空 | `67` |
| 段[88] 能力位图 | 空 | `MCMwIzAj…` |
| `data` 帧数 | 78~80（settleMs=0）→ 111~113（settleMs=550） | 107~111（帧数可对齐，但仍被拒）|

手工把段[20]/段[88] 补进去后段长能对齐到 `3,81,1176,1,32`，
但单独对齐 `deviceToken` 不够 —— `data` 也必须一起对上。

#### 新增

- `lib/purevm.mjs` — 对外入口 `solveInVm()`
- `lib/captcha-sdk/runner.mjs` — vm 沙箱 + SDK 编排
- `lib/captcha-sdk/dom.mjs` — DOM/BOM 垫片（事件、canvas、WebGL）
- `lib/captcha.mjs` — `solveCaptcha()` 支持 `verify` 回调：
  每产一份 token 就真提交一次，`captcha_invalid` 才换下一个来源。
  这样**一次性 token 不会被浪费在注定失败的来源上**。

#### 修掉的真 bug

- `resolveResKey()` —— profile 里的 `secretRes` 是**密文**，
  之前误当 key 用，导致飞林版本解不出来、下了错误的版本。
- `solveInVm()` 会校验 `deviceToken` 必须是 `WEB` 开头、
  段[2] ≥ 1000 字符，占位 token 直接判失败而不是交上去。

详见 `.deobf/fl/DEOBF-RESULT.md` 第四十二章。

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
