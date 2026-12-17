// 插件设置：小浣熊设置页保存的配置（解码器地址 / 鉴权 token）。
//
// 文件：magpie 配置目录下的 raccoon-settings.json
// （默认 %USERPROFILE%\.config\magpie\，可用 RACCOON_SETTINGS 覆盖）。
// 环境变量优先级高于文件：RACCOON_CAPTCHA_API / RACCOON_CAPTCHA_API_TOKEN。
//
// 页面服务和验证码求解都读这一份，改完不用重启 magpie。

import { dirname, join } from "node:path"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"

import { magpieHome } from "./state.mjs"

export const SETTINGS_FILE = "raccoon-settings.json"
export const DEFAULT_CAPTCHA_API = "http://127.0.0.1:8787"

const DISABLED = /^(off|none|0|false)$/i

/**
 * 页面服务启动时记住 magpie 的配置目录。
 *
 * captcha.mjs 在求解时没有 input.directory，靠这个值找到页面写入的
 * raccoon-settings.json（通常也和 magpieHome() 一致，但不假设）。
 */
let activeDir = ""

export function setSettingsDir(dir) {
  if (dir && typeof dir === "string") activeDir = dir
}

function resolveDir(dir) {
  return dir || activeDir || magpieHome()
}

/** 设置文件路径。 */
export function settingsPath(dir) {
  const explicit = process.env.RACCOON_SETTINGS
  if (explicit) return explicit
  return join(resolveDir(dir), SETTINGS_FILE)
}

/** 读设置：{ captchaApi, captchaApiToken }，坏文件按空处理。 */
export function readSettings(dir) {
  try {
    const raw = JSON.parse(readFileSync(settingsPath(dir), "utf8"))
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw
  } catch {}
  return {}
}

/** 原子写设置；只保留认识的字段。返回写入的值，失败返回 null。 */
export function writeSettings(patch, dir) {
  const p = settingsPath(dir)
  const merged = { ...readSettings(dir), ...(patch || {}) }
  const out = {
    captchaApi: String(merged.captchaApi ?? "").trim(),
    captchaApiToken: String(merged.captchaApiToken ?? "").trim(),
  }
  try {
    mkdirSync(dirname(p), { recursive: true })
    const tmp = `${p}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(out, null, 1), "utf8")
    renameSync(tmp, p)
    return out
  } catch {
    return null
  }
}

/**
 * 当前生效的解码器配置。
 *
 * 优先级：环境变量 > 设置文件 > 默认值（http://127.0.0.1:8787）。
 * `api` 为空表示关闭 HTTP 解码器（页面里填 off 也可以）。
 */
export function captchaApiConfig(dir) {
  const s = readSettings(dir)
  const envApi = process.env.RACCOON_CAPTCHA_API
  const envToken = process.env.RACCOON_CAPTCHA_API_TOKEN

  const rawApi = String(
    envApi !== undefined ? envApi : (s.captchaApi || DEFAULT_CAPTCHA_API),
  ).trim()
  const token = String(
    envToken !== undefined ? envToken : (s.captchaApiToken || ""),
  ).trim()
  const disabled = !rawApi || DISABLED.test(rawApi)

  return {
    api: disabled ? "" : rawApi.replace(/\/+$/, ""),
    token,
    disabled,
    defaultApi: DEFAULT_CAPTCHA_API,
    source: {
      api: envApi !== undefined ? "env" : (s.captchaApi ? "file" : "default"),
      token: envToken !== undefined ? "env" : (s.captchaApiToken ? "file" : "default"),
    },
  }
}
