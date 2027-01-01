import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import { version } from '../../package.json'
import { bundleName } from '../shared/remote'

// The build embeds the running version. The host can report a different
// installed version until the next reload. Never return the bundle source,
// manager diagnostics or registry configuration to the clipboard.
function release(input?: string) {
  return typeof input === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(input) ? input : null
}
// DSH 0.3 publishes the host release in its web boot graph.
function webRelease(ctx: Context) {
  try {
    return release(ctx.get('clientModules')?.graph().release?.version)
  } catch {
    return null
  }
}
export async function versions(ctx: Context) {
  const manager = ctx.get('pluginManager')
  const installed = await manager?.listBundles?.({ names: [bundleName] }).catch(() => [])
  return {
    version: release(version),
    host: release(ctx.profileContext.runtimeVersion) ?? webRelease(ctx),
    installed: release(installed?.find((row) => row.name === bundleName)?.version),
  }
}

export async function updates(ctx: Context, signal: AbortSignal) {
  const manager = ctx.get('pluginManager')
  const unsupported = '请在 DSH 插件管理中核对安装来源和可用更新。'
  if (!manager?.listVersions) return { message: unsupported }
  const reply = await manager.listVersions(bundleName, undefined, signal).catch(() => undefined)
  if (reply?.status === 'refused' && reply.problem === 'not-updatable') return { message: unsupported }
  if (reply?.status !== 'listed') throw Error('无法检查更新，请检查网络后重试。')
  const latest = reply.versions.find(
    (v) => v.bundle && !v.incompatible && !v.deprecated && !v.prerelease && release(v.version),
  )
  return {
    message: latest
      ? '可更新至 ' + latest.version + '，请在 DSH 插件管理中更新。'
      : '未发现兼容的新版正式包。',
  }
}
