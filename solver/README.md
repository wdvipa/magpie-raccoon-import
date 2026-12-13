# 验证码求解器放这里（可选）

## 为什么需要

小浣熊从 2026-12-09 起把每日积分改成了「手动领取 + 阿里云验证码」。
领取要提交一个 `captcha_param`，服务端会真验证 —— 伪造的一律被拒。

这个 token 的四段里：

- `certifyId`：纯协议就能拿（插件自己会做，见 `lib/captcha.mjs` 的 `fetchCertifyId`）
- `deviceToken` / `data`：要走阿里云 SDK 在**有 DOM、有 Canvas、有完整事件循环**
  的环境里跑出来，纯 Node 做不到

所以要么放一个求解器进来，要么让插件用本机浏览器跑。

## 怎么放

把整个求解器目录放到这里，要求：

```
solver/
├── captcha_solver.py      提供 solve(scene_id) -> JSON 字符串
└── py312/                 自带的 Python 运行时（没有就用系统 python）
    └── python.exe
```

`captcha_solver.py` 的契约：

```python
def solve(scene_id: str = "1pkmy0x3", *, retries: int = 2) -> str:
    """返回 '{"sceneId":…,"certifyId":…,"deviceToken":…,"data":…}'"""
```

三段必须来自**同一次** InitCaptcha 会话，这是服务端的硬约束。

## 其它方式

- `RACCOON_CAPTCHA_SOLVER=/path/to/solver` 环境变量指定路径
- 什么都不放：插件会试本机 Chrome/Edge（需要装 playwright），
  再不行就明确告诉你「去网页版手动领」，不会假装成功

## 没有求解器会怎样

签到会返回：

```
今日 300 积分待领取，但本机没能自动完成验证码：…
可以在小浣熊网页版「资源用量 › 积分明细 › 每日积分领取」手动领。
```

其它功能（导入、导出、聊天转发）完全不受影响。
