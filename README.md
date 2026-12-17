# 小浣熊导入/导出插件

magpie 的 **商汤小浣熊（`xiaohuanxiong.com`）** 插件，在社区插件
[`@magpie-community/opencode-raccoon-auth`](https://github.com/magpie-community/plugins/tree/main/packages/raccoon)
之上加两样东西：

1. **独立页面**「小浣熊设置」——批量导入、导出（两种格式），以及验证码解码器配置
2. **登录菜单多一项**「批量导入：粘贴账号 JSON」

两种账号格式都支持，导入/导出互通。

---

## 装

```bash
magpie plugin add github:wdvipa/magpie-raccoon-import
magpie plugin use github:wdvipa/magpie-raccoon-import raccoon
```

从本地目录装也行（改代码时方便）：

```bash
magpie plugin add ./magpie
magpie plugin use ./magpie raccoon
```

装完 `magpie plugin list` 应该看到：

```
github:wdvipa/magpie-raccoon-import (magpie-raccoon-import 0.4.0)  on
  page  小浣熊设置 (runs a local service ...)
  raccoon (商汤小浣熊, 15 models)  signed in as ...
```

### 为什么要 `plugin use`

magpie 对同一个 provider **只采用 serve 它的那个插件的 `auth.methods`**。
本插件包装了社区插件的整份代码，所以由它 serve 时四种登录方式都在；
反过来（社区插件 serve）会只剩 3 个，批量导入就不见了。

---

## 页面：小浣熊设置

装好后在 magpie 的插件页面列表里点「小浣熊设置」。

页面在回环地址上跑（默认 `http://127.0.0.1:39873/`），分三块：

### 导入

| 按钮 | 作用 |
|---|---|
| **解析预览** | 只看解析结果：几个账号、手机号、积分、有效期、有没有 refresh |
| **导入** | 逐个交给 `magpie plugin login`，真正写进 magpie 的账号列表 |
| **清空导入记录** | 删掉本地明细记录（点两次确认） |

输入支持：两种格式、数组、单对象、JSONL、`file:路径`。

> 每个账号会跑一次 `magpie plugin login raccoon`，一个账号几秒。
> 导入时有进度：进度条、`已完成 / 总数`、以及
> 「正在导入第 3 / 12 个：172\*\*\*\*9940」这样的实时提示，
> 下面还有完整名单，每行标出「导入中…」「✓ 成功」「✗ 失败」。
> 走的是 SSE 流（`GET /api/import/stream`），所以不用等全部跑完才看到。
>
> 「清空导入记录」用两次点击确认，不是弹窗确认——magpie 的页面跑在
> `sandbox allow-scripts` 里，没有 `allow-modals`，`confirm()` 会被
> 静默拦掉，点了会像没反应。

### 导出

- 选格式 A / B
- 可勾「含已失效账号」
- 列表显示账号 / 状态 / 套餐 / 到期
- **复制** 到剪贴板，或 **下载** 成文件

### 验证码解码器

页面底部可以配置 HTTP 解码器：

| 字段 | 说明 |
|---|---|
| 地址 | 默认 `http://127.0.0.1:8787`；留空或填 `off` 关闭 |
| Token | 解码器接口的鉴权 token（与解码器配置一致） |

- 保存后写进 magpie 配置目录的 `raccoon-settings.json`，下一次求解生效，不用重启。
- **测试连接** 只请求解码器的 `/health`（只返回在线状态），不消耗求解资源；
  token 在真正求解时校验。
- 环境变量 `RACCOON_CAPTCHA_API` / `RACCOON_CAPTCHA_API_TOKEN` 优先级更高，
  页面会提示「环境变量已覆盖」。

### 配色

页面跟随 magpie 的暗/亮色，也会跟随 magpie 的主题色（accent）和字体。
三条来源，优先级从高到低：

1. magpie 的 window 在主题变化时推的 `theme` 事件——实时生效，不用刷新
2. `boot.js` 导航前塞进 URL 的初始主题——避免打开瞬间闪一下浅色
3. 直接在浏览器里打开页面时，跟系统的 `prefers-color-scheme`

实现上，页面把 magpie 的 tokens 映射成自己的 CSS 变量
（`bg`→`--bg`、`fg`→`--text`、`accent`→`--brand`、`code`→`--code-bg`…），
所以换主题只改变量值，样式表本身不用动。

---

## 命令行

### 批量导入（真正写进 magpie）

```bash
node scripts\import.mjs 账号.json
node scripts\import.mjs 账号.json --dry-run    # 只看不写
node scripts\import.mjs --reset                # 清空导入记录
node scripts\import.mjs -                      # 从 stdin 读
```

也可以把文件拖到 **导入账号.cmd** 上。

### 导出

```bash
node scripts\export.mjs                        # 格式 A 到屏幕
node scripts\export.mjs -o 账号.json            # 格式 A 到文件
node scripts\export.mjs --format b -o 完整.json  # 格式 B
node scripts\export.mjs --all -o 全部.json      # 含失效
```

或拖到 **导出账号.cmd**。

### 界面里导入（单个）

```bash
magpie plugin login raccoon
```

菜单：

```
  1. 商汤小浣熊账号 (浏览器登录 / 自动返回)
  2. 商汤小浣熊桌面端登录态（读取本机客户端）
  3. 手动粘贴回调链接或 Token（非短信验证码）
  4. 批量导入：粘贴账号 JSON（区号/账号/tk 或完整账号包）   ← 本插件加的
```

选 4 后粘贴整份 JSON。magpie 一次登录只收一个账号，这里导入的是**第一个新账号**；
批量请用 `scripts/import.mjs`。

---

## 签到（每日积分领取）

magpie 的账号列表里点签到时，本插件会把当天的每日积分领掉。

原社区插件只能提示「请到客户端手动领」，因为小浣熊从 2026-12-09 起把
每日积分改成了**手动领取 + 阿里云验证码**，而它不跑验证码。

### 需要什么

验证码只走 **HTTP 解码器**（唯一来源）：

插件把 scene 转发给独立的「阿里无感」Node 服务（默认 `http://127.0.0.1:8787`，
`RACCOON_CAPTCHA_API` 可改，设 `off` 关闭），由它生成四元组
`{sceneId, certifyId, deviceToken, data}`；插件只负责转发与提交。

- 地址与鉴权 token 在「小浣熊设置」页面底部配置，存在 `raccoon-settings.json`
- 插件机器**不需要** Python / 本机求解器，只要能连到接口
- 解码器没起 / 连不上 → 不会假装成功，而是提示：

  > 今日 300 积分待领取，但本机没能自动完成验证码：…
  > 可以在小浣熊网页版「资源用量 › 积分明细 › 每日积分领取」手动领。

（原来的 纯协议 / 飞林 / 浏览器 本地求解路径已移除；`lib/captcha.mjs` 里只保留
InitCaptcha 签名与 deviceToken 结构工具给脚本用。）

### 兼容性

新链路只接管「有手动领取」的账号。遇到这些情况会**退回社区插件的原实现**，
所以原本能用的账号不会因为装了本插件而变差：

- 账号没有 `daily_point_claim`（老账号 / 其它套餐）
- 新链路中途出错

### 环境变量

| 变量 | 说明 |
|---|---|
| `RACCOON_CAPTCHA_API` | HTTP 解码器地址（默认 `http://127.0.0.1:8787`，设 `off` 关闭） |
| `RACCOON_CAPTCHA_API_TOKEN` | 解码器鉴权 token（对应服务端 `ALW_API_TOKEN`） |
| `RACCOON_PROXY` | 走代理（`http://` 或 `socks5://`） |
| `RACCOON_DEVICE_DATA` | 覆盖 144 字节 DeviceData（万一以后值变了） |

---

## 移动端登录奖励（「手机奖励」）

App 端登录会发一笔一次性奖励（实测 3000 积分，约一年有效）。网页端 bundle 里的
`grantLoginPoints()` 就是这个接口：

```
POST /api/web/mobile/v1/login/points/grant
     headers: X-Client-Platform: app-android, X-Client-Version: v1.1.3
     -> {data:{granted:true, popup:{display_name:"移动端登录奖励", points:3000, expire_at}}}
```

- 设置页「手动签到」表格里每行多了「手机奖励」按钮，另有「全部领手机奖励」。
- 命令行：`node scripts/mobile.mjs --file 账号.json`（或 `--token <access>`）
- 每个账号每周期只有第一次 `granted=true`，之后返回 `granted=false`（表示已领过）。
  平台/版本要匹配：`app-ios` 或其它版本号实测都拿不到。

---

## 注册（手机号 + 短信）

插件能直接建号，验证码同样走上面的 HTTP 解码器（不启浏览器）：

- 设置页底部「注册」卡片：填区号 + 手机号 → 发送验证码 → 填 6 位短信码
  （可选设置密码、邀请码）→ 完成注册。
- 命令行（同一条链路）：

```bash
node scripts/register.mjs send --phone 13800138000 --area +86
node scripts/register.mjs complete --phone 13800138000 --vid ver-xxx --code 123456 --password auto --out 账号.json
node scripts/register.mjs run --phone 13800138000 --code-file ./_sms_code.txt --password auto
# 已有账号补设密码（会吸收 set_password 轮换的新 token，并用密码登录反证）
node scripts/register.mjs setpass --token <access_token> --password auto --phone 13700334357 --out 账号.json
```

注意：`set_password` 成功后会话会轮换（响应里带新的 `access_token`，旧 token 立即失效），
脚本会自动改用新 token；`login_with_password` 的 `nation_code` 只认纯数字（`86`），
带 `+` 会返回 `params_unsupport_error`。

对应的页面服务接口：

```
POST /api/register/send      {phone, nationCode, scene?}  -> {verificationId, expiresIn, retryAfter}
POST /api/register/complete  {phone, nationCode, verificationId, code, password?, inviteCode?}
                             -> {uid, accountId, claims, hasRefresh, password:{set,loginOk}}
```

注意两个 `scene`：阿里云验证码的 SceneId 固定 `1pkmy0x3`（插件内部用），
业务场景 `scene` 注册/登录都是 `login`。

---

## 两种格式

### 格式 A：精简列表

```json
[
  {
    "区号": "+852",
    "账号": "51234567",
    "密码": "your-password",
    "积分": 6000,
    "有效期": "2027-01-01T00:00:00Z",
    "tk": "eyJhbGciOiJIUzI1NiIs..."
  }
]
```

- **只有 `tk` 是必需的**
- `区号` 省略时：11 位 `1` 开头按 `+86`，8 位按 `+852`
- `账号` 可写 `+852 51234567`、`51234567` 或纯号码
- `密码` / `积分` / `有效期` 可选；`有效期` 留空则取 JWT 的 `exp`

### 格式 B：完整账号包

协议端导出的全字段对象：

```json
{
  "phone": "13800138000",
  "login_account": "13800138000",
  "password": "your-password",
  "uid": "pu-01a2bc34-5678-90de-f012-3456789abcde",
  "nickname": "13800138000",
  "at": "<access_token>",
  "rt": "<refresh_token>",
  "ck": "INGRESSCOOKIE=...; xhx_token=...",
  "token": "<access_token>",
  "access_token": "<access_token>",
  "refresh_token": "<refresh_token>",
  "xhx_token": "<access_token>",
  "session_id": "ses-...",
  "device_id": "dev...",
  "expires_at": 1800000000,
  "points": { "available_points": 9000 },
  "account": { "...": "同一份字段的子集" }
}
```

认的字段别名（大小写不敏感）：

| 语义 | 字段名 |
|---|---|
| access token | `tk` `at` `access_token` `accessToken` `token` `access` `xhx_token` `jwt` |
| refresh token | `rt` `refresh_token` `refreshToken` `refresh` |
| 密码 | `密码` `password` `passwd` `pwd` |
| 账号 | `账号` `account` `phone` `login_account` `username` `user` `mobile` `email` |
| 区号 | `区号` `area` `area_code` `nation_code` `country_code` `prefix` `cc` |
| 积分 | `积分` `points` `credits` `balance` `available_points` |
| 有效期 | `有效期` `expires_at` `expiresAt` `expires` `expire_at` `expiry` |

### 其他输入形态

- 单条对象 `{...}`
- 数组 `[{...}, {...}]`
- 包裹 `{"accounts":[...]}` / `{"data":[...]}` / `{"items":[...]}`
- JSONL（一行一条）
- Markdown 代码块里的 JSON
- `file:路径`（界面输入框里用）

---

## 导入时做了什么

1. 解析 → 归一化（区号、号码、token、有效期、密码、积分）
2. 按 `uid`（没有则按 token 指纹）去重
3. 有 token 就读一次 `GET /api/web/auth/v1/user_info` 拿真实手机号做卡片名
4. 转成 magpie 的 oauth 记录，交给 `magpie plugin login` 写入
5. 完整明细（真实号码、区号、密码、积分）记进
   `%USERPROFILE%\.config\magpie\raccoon-import-state.json`，导出时用它把掩码还原

> magpie 的 `plugin-auth.json` 只保留白名单字段
> （`access` / `refresh` / `expires` / `accountId` / `phone` / `cardName` / `uid`），
> `phoneRaw`、`area`、`password` 这类自定义字段**会被丢弃**。
> 所以真实号码等信息存在上面那个状态文件里。

---

## 多账号是怎么存的

magpie 的多账号是**同前缀多键**：

```json
{
  "raccoon":        { "accountId": "...", "access": "..." },
  "raccoon#bj468q": { "accountId": "...", "access": "..." },
  "raccoon#jkrre1": { "accountId": "...", "access": "..." }
}
```

第一个用裸 id，其余带 `#` + 6 位随机后缀。账号列表在 `logins.json` 里
（`agent: "plugin:raccoon"`、`home: "raccoon"`）。

导出按前缀遍历全部 `raccoon*` 键，所以能完整导出。

---

## 文件

```
magpie/
├─ package.json              插件清单（含 magpie.page 页面声明）
├─ host.mjs                  入口：启动页面服务 + 包装社区插件 + 追加导入方法
├─ lib/
│  ├─ accounts.mjs           双格式解析、归一化、去重键
│  ├─ auth.mjs               归一化账号 ↔ magpie auth 记录、读真实手机号
│  ├─ export.mjs             两种格式导出（遍历所有 raccoon#* 槽）
│  ├─ server.mjs             页面背后的本地服务（127.0.0.1 + token 校验）
│  └─ state.mjs              已导入记录 + 明细
├─ ui/
│  ├─ index.html             门面页（把 frame 导航到本地服务）
│  ├─ boot.js                门面页脚本
│  ├─ app.html               真正的界面
│  └─ raccoon.ico            图标（从小浣熊官网取的 favicon）
├─ scripts/
│  ├─ import.mjs             CLI 批量导入（走 magpie plugin login）
│  └─ export.mjs             CLI 导出
├─ vendor/
│  └─ opencode-raccoon-auth.mjs   社区插件 0.1.25（MIT，未改动）
├─ accounts.template.json    格式示例
├─ 导入账号.cmd              把 JSON 拖进来即可
└─ 导出账号.cmd
```

`vendor/` 里是 `@magpie-community/opencode-raccoon-auth@0.1.25` 的原样副本（MIT）。

---

## 环境变量

| 变量 | 作用 |
|---|---|
| `MAGPIE_CLI` | magpie 可执行文件路径（默认自动探测 `D:\magpie\magpie.exe` 等） |
| `RACCOON_IMPORT_STATE` | 自定义「已导入」状态文件路径 |
| `MAGPIE_HOME` | 自定义 magpie 配置目录（默认 `%USERPROFILE%\.config\magpie`） |
| `RACCOON_MAIN_SITE_URL` | 自定义站点（默认 `https://xiaohuanxiong.com`） |
| `RACCOON_IMPORT_PORT` | 强制服务端口（默认 `39873`；改了要把 `package.json` 的 `service.port` 一起改） |
| `RACCOON_IMPORT_HOST` | 绑定地址（默认 `127.0.0.1`）。**远程面板必须设 `0.0.0.0`** |

页面服务端口可在 magpie 的插件选项里改（默认 `39873`）。

---

## 页面服务的接口

页面自己用的，也可以拿脚本调。所有接口都在服务根下（默认
`http://127.0.0.1:39873`），除了 `api/ping` 都要带
`x-ab-token: <32 位随机>`（token 在 `app.html` 里，每次启动新生成）。

| 接口 | 说明 |
|---|---|
| `GET api/ping` | 存活探测，不需要 token。返回 `{ ok, app, version, port }` |
| `GET api/state` | 版本 / 配置目录 / 账号数 / 记录条数 / 用的哪个 magpie |
| `GET api/accounts` | magpie 里的小浣熊账号列表 |
| `POST api/parse` | 只解析不写入：`{ text }` |
| `POST api/import` | 同步导入，跑完才返回 |
| `POST api/import/stage` | 暂存待导入文本，返回一次性 `stage` id |
| `GET api/import/stream` | 带进度的导入（SSE），`?stage=<id>&token=<token>` |
| `POST api/export` | `{ format: "a" 或 "b", all?: boolean, ids?: [] }` |
| `POST api/reset` | 清空导入记录 |

`api/import/stream` 是流式的，`curl -N` 能直接看：

```bash
curl -N "http://127.0.0.1:39873/api/import/stream?stage=<id>&token=<token>"
```

事件见 [CHANGELOG](CHANGELOG.md#040) 的 0.4.0 一节。

> 注意：这个流用的是查询串 token，因为 `EventSource` 带不了自定义头。
> 服务只监听回环（除非显式设 `RACCOON_IMPORT_HOST`），token 也是每次
> 启动新生成的，所以别把带 token 的 URL 贴到公共地方。

---


## 远程面板 / 从别的机器打开

magpie 的面板可以开在别的机器上（例如 `http://10.126.126.5:3430`）。
这时浏览器里的 `127.0.0.1` 指的是**浏览器那台机器**，不是跑 magpie 的那台，
页面会报「连不上本地服务：Failed to fetch」。

两处都要对上：

1. **服务要绑到能被子网访问的地址**

   

2. **浏览器要能直连到 magpie 那台的 39873**

   

   返回 `{ok:true,...}` 就通了。不通就查防火墙。

插件已自动处理：

- `boot.js` 会先试页面所在主机（`10.126.126.5`），再退回 `127.0.0.1`
- 服务端会回 `Access-Control-Allow-Private-Network: true`，
  Chrome 的 Private Network Access 预检才过得去

> 绑 `0.0.0.0` 等于把导入/导出接口暴露到局域网。
> `x-ab-token` 仍然校验（32 位随机，只随页面下发），
> 但请只在自己可信的网络里这么用。

---

## 常见问题

**页面打不开 / 一直转圈**
看 magpie 日志里有没有 `[raccoon-import] 设置页面: http://127.0.0.1:39873/`。
端口被占的话在插件选项里换一个。

**导入后界面看不到新账号**
magpie 在运行的话重启一次，它启动时才读账号库。

**`the sign-in failed`**
token 过期了。先 `--dry-run` 看能不能解析；能解析但导入失败多半是 token 失效。
格式 A 只给 `tk`、没给 `refresh` 时，到期后要重新导入。

**重复导入**
默认按 `uid` 跳过。要重导先 `--reset`，或在页面上点「清空导入记录」。

**批量导入不见了**
本插件没有在 serve `raccoon`：

```bash
magpie plugin use github:wdvipa/magpie-raccoon-import raccoon
```

---

## 许可

MIT。`vendor/opencode-raccoon-auth.mjs` 来自
[magpie-community/plugins](https://github.com/magpie-community/plugins)，同样是 MIT。
图标来自小浣熊官网 favicon。
