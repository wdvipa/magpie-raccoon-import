// 已导入账号的记录，避免同一份 JSON 反复粘贴时重复添加。
//
// 位置：与 magpie 配置同级的 `raccoon-import-state.json`
// （默认 %USERPROFILE%\.config\magpie\，可用 RACCOON_IMPORT_STATE 覆盖）。
// 删掉它就可以从头再导一次。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homedir } from "node:os"

export const STATE_FILE = "raccoon-import-state.json"

/** magpie 的配置目录。 */
export function magpieHome() {
  const env = process.env.MAGPIE_HOME
  if (env) return env
  if (process.platform === "win32") {
    const appdata = process.env.APPDATA || join(homedir(), "AppData", "Roaming")
    return join(appdata, "..", "..", ".config", "magpie")
  }
  return join(homedir(), ".config", "magpie")
}

export function statePath(dir) {
  const explicit = process.env.RACCOON_IMPORT_STATE
  if (explicit) return explicit
  return join(dir || magpieHome(), STATE_FILE)
}

/** 读状态：{ [key]: { at, name, phone } } */
export function readState(dir) {
  const p = statePath(dir)
  try {
    const raw = JSON.parse(readFileSync(p, "utf8"))
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw
  } catch {}
  return {}
}

/** 原子写状态。 */
export function writeState(state, dir) {
  const p = statePath(dir)
  try {
    mkdirSync(dirname(p), { recursive: true })
    const tmp = `${p}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 1), "utf8")
    renameSync(tmp, p)
    return true
  } catch {
    return false
  }
}

/** 记录一批已导入的账号。 */
export function markImported(state, accounts, list) {
  const at = new Date().toISOString()
  for (const a of list) {
    const prev = state[a.key] || {}
    state[a.key] = {
      ...prev,
      at,
      name: a.name || prev.name || "",
      // magpie 只存掩码，完整号码与区号在这里留一份，导出时才能还原
      phone: a.phone || prev.phone || "",
      phoneRaw: a.phoneRaw || prev.phoneRaw || "",
      area: a.area || prev.area || "",
      password: a.password || prev.password || "",
      points: Number.isFinite(a.points) ? a.points : prev.points,
      uid: a.uid || prev.uid || "",
      accountId: a.accountId || prev.accountId || "",
    }
  }
  return state
}

/** 所有已知账号的明细（导出时用来补全号码/密码/区号）。 */
export function importDetails(dir) {
  const state = readState(dir)
  const out = new Map()
  for (const [key, v] of Object.entries(state)) {
    if (!v || typeof v !== "object") continue
    if (v.uid) out.set("uid:" + v.uid, v)
    if (v.accountId) out.set("acc:" + v.accountId, v)
    out.set(key, v)
  }
  return out
}

/** 清空状态（相当于「允许重新导入」）。 */
export function resetState(dir) {
  const p = statePath(dir)
  try {
    if (existsSync(p)) writeFileSync(p, "{}", "utf8")
    return true
  } catch {
    return false
  }
}
