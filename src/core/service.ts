import type { ModelCheck, ModelRequest } from './model-access.ts'
import { mkdirSync, realpathSync } from 'node:fs'
import {
  platform,
  assets,
  xerjRelease,
  graphRelease,
  modelRevision,
  distribution,
} from '../search/manifest.ts'
import { IndexError } from '../search/xerj.ts'
import { Components } from '../search/components.ts'
import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import type { Actor, Row } from './store.ts'
export type VisionInput = { provider: string; model: string; data: string }
type Environment = {
  askVision?: (input: VisionInput, signal: AbortSignal) => Promise<string>
  dir: string
  profile: string
  resolveCredential: (name: string) => Promise<string | undefined>
  askModel?: (input: ModelRequest, verify: () => Promise<ModelCheck>, signal: AbortSignal) => Promise<string>
}
// Keep storage recovery, migrations, IPC and background work behind the same
// boundary. Preparing a profile never opens the knowledge database.
export async function createKnowledge(env: Environment) {
  mkdirSync(env.dir, { recursive: true, mode: 0o700 })
  const home = realpathSync(env.dir)
  const components = new Components(home)
  const versions = { xerj: xerjRelease, model: modelRevision, codegraph: graphRelease, distribution }
  let control = new AbortController()
  let verifying: Promise<void> | undefined
  let service: Awaited<ReturnType<typeof openKnowledge>> | undefined
  let error = ''
  let closed = false
  let onChange: (() => void) | undefined
  const begin = async () => {
    if (!(await components.prepare(control.signal))) return
    control.signal.throwIfAborted()
    if (!closed) {
      components.phase = '打开知识库'
      components.observe(invalidate)
      const next = await openKnowledge(env, () => !closed && components.valid())
      if (closed || !components.valid()) {
        await next.close()
        return
      }
      components.failures = 0
      service = next
      error = ''
      onChange?.()
    }
  }
  let stopping: Promise<void> | undefined
  function invalidate() {
    components.unwatch()
    control.abort()
    const previous = service
    if (!previous) return
    service = undefined
    onChange?.()
    stopping = Promise.allSettled([previous.close(), verifying]).then(() => {
      stopping = undefined
      check()
    })
  }
  let job: Promise<void> | undefined
  function check() {
    if (service && !components.valid()) invalidate()
    if (closed || service || job || stopping || components.offline.progress) return
    control = new AbortController()
    job = begin()
      .catch((e) => {
        if (control.signal.aborted) return
        components.failures++
        error = ['ENOSPC', 'EDQUOT'].includes(e.code)
          ? '磁盘空间不足，请清理空间后重试'
          : ['EACCES', 'EPERM', 'EROFS'].includes(e.code)
            ? components.phase + '失败（' + e.code + '），请检查目录权限或文件占用'
            : ['EBUSY', 'ENOTEMPTY', 'ETXTBSY'].includes(e.code)
              ? components.phase + '失败（' + e.code + '），请解除文件占用后重试'
              : e instanceof IndexError
                ? e.message
                : components.phase.startsWith('下载')
                  ? '传输中断，请检查网络后重试'
                  : components.phase === '打开知识库' && e.message
                    ? e.message
                    : components.phase + '失败，请重试'
      })
      .finally(() => {
        job = undefined
        components.phase = ''
      })
  }
  check()
  const timer = setInterval(check, 12000)
  timer.unref()
  function requireReady() {
    if (service && !components.valid()) invalidate()
    if (!service || closed)
      throw Object.assign(new Error('知识库组件尚未就绪，请打开 DSH「知识库」查看组件准备进度。'), {
        code: 'COMPONENTS',
      })
    return service
  }
  return {
    requireReady,
    whenChanged(fn: () => void) {
      onChange = fn
    },
    async call(op: string, input: Row = {}, actor?: Actor, signal?: AbortSignal): Promise<any> {
      signal?.throwIfAborted()
      if (service && !components.valid()) invalidate()
      if (!actor && op === 'network.get') return components.network.detail()
      if (!actor && op === 'network.set') {
        // Validate and persist before interrupting an existing transfer. Saving
        // the route never grants permission or interrupts offline installation.
        const result = components.network.save(input)
        if (
          components.authorized &&
          !service &&
          !components.offline.progress &&
          !components.offline.pending
        ) {
          if (components.downloading) {
            control.abort()
            await job
          }
          if (components.authorized) {
            components.failures = 0
            error = ''
            check()
          }
        }
        return result
      }
      if (!actor && !service && op === 'components.cancel') {
        components.authorize(components.offlineOnly ? 'offline' : 'paused')
        control.abort()
        components.offline.cancel()
        error = ''
        return { cancelled: true }
      }
      if (!actor && !service && op === 'components.offline') {
        if (job || stopping) throw Error('正在准备组件，请稍后再试')
        // Selecting an offline package suspends any earlier consent before
        // reading bytes. A bad package or a restart must never go online.
        components.authorize('offline')
        error = ''
        return components.offline.begin(input.size)
      }
      if (!actor && !service && op === 'components.chunk') {
        if (components.offline.append({ token: input.token, offset: input.offset, data: input.data })) check()
        return { accepted: true }
      }
      if (!actor && !service && op === 'components.install') {
        if (input.confirmed !== true) throw Error('请确认下载并安装组件')
        components.authorize('online')
        error = ''
        check()
        return { started: true }
      }
      if (!actor && op === 'components.recheck') {
        if (service) {
          const current = service
          verifying ??= components.recheck(control.signal).finally(() => {
            verifying = undefined
          })
          try {
            await verifying
          } catch (e) {
            if (current === service) invalidate()
            throw e instanceof IndexError ? e : Error('本机组件检查失败，请重新检测。')
          }
        } else {
          components.failures = 0
          check()
        }
        return { ready: !!service, versions: service && versions }
      }
      if (!actor && op === 'components.status') {
        const transfer = components.offline.progress
        return {
          ready: !!service,
          versions: service && versions,
          required: components.required,
          remaining: Math.max(0, components.total - components.bytes),
          error:
            job || transfer || service
              ? ''
              : error || (components.offlineOnly ? '请重新选择本平台的离线包。' : ''),
          offline: components.offlineOnly,
          phase: transfer ? '接收离线包' : components.phase,
          platform,
          supported: !!assets,
          busy: !!job || !!transfer,
          bytes: transfer?.bytes ?? components.bytes,
          total: transfer?.total ?? components.total,
          retrying: components.authorized && components.failures > 0 && components.failures < 3,
          paused: components.paused,
          downloading: components.downloading,
          network: components.network.current(),
        }
      }
      const current = requireReady()
      const result = await current.call(op, input, actor, signal)
      if (current !== requireReady()) throw new Error('知识库组件已变化，请重试')
      return result
    },
    async close() {
      closed = true
      clearInterval(timer)
      control.abort()
      await job
      await verifying?.catch(() => {})
      await stopping
      await Promise.allSettled([components.close(), service?.close()])
    },
  }
}
async function openKnowledge(env: Environment, ready: () => boolean) {
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    workerData: { dir: env.dir, profile: env.profile },
    execArgv: [],
  })
  const pending = new Map<string, { ok: (value: any) => void; fail: (err: Error) => void }>()
  const modelCalls = new Map<string, AbortController>()
  const lifetime = new AbortController()
  let stopped = false
  const stop = (err: Error) => {
    stopped = true
    lifetime.abort()
    for (const p of pending.values()) p.fail(err)
    pending.clear()
  }
  worker.on('error', stop)
  worker.on('exit', () => stop(new Error('知识库工作线程已停止')))
  worker.on('message', async (message) => {
    const { id, kind, value, error, code } = message
    if (kind === 'componentsReady') {
      worker.postMessage({ kind: 'answer', id, value: ready() ? 'ready' : 'changed' })
      return
    }
    if (kind === 'abortModel') {
      modelCalls.get(id)?.abort()
      return
    }
    if (kind === 'vision' || kind === 'model') {
      const ctrl = new AbortController()
      modelCalls.set(id, ctrl)
      try {
        const signal = AbortSignal.any([ctrl.signal, lifetime.signal])
        const text =
          kind === 'vision'
            ? await env.askVision?.(value, signal)
            : await env.askModel?.(
                value,
                () => {
                  const { libraryId, purpose, seq, target } = value
                  return call('system.modelCheck', { libraryId, purpose, seq, target }, undefined, signal)
                },
                signal,
              )
        if (!text) throw Error()
        if (!stopped) worker.postMessage({ kind: 'answer', id, value: text })
      } catch (e) {
        const unavailable =
          kind === 'vision' && e instanceof Error && 'code' in e && e.code === 'VISION_UNAVAILABLE'
        if (!stopped)
          worker.postMessage({
            kind: 'answer',
            id,
            error: unavailable
              ? 'VISION_UNAVAILABLE'
              : kind === 'vision'
                ? '图片解析失败，请检查所选模型的图片输入能力、凭据和网络'
                : e instanceof Error && (e.message === 'MODEL_ACCESS' || e.message === 'MODEL_CHANGED')
                  ? e.message
                  : '模型调用失败',
          })
      } finally {
        modelCalls.delete(id)
      }
      return
    }
    if (kind === 'credential') {
      try {
        const response = await env.resolveCredential(value)
        if (!stopped) worker.postMessage({ kind: 'answer', id, value: response })
      } catch {
        if (!stopped)
          worker.postMessage({
            kind: 'answer',
            id,
            error: '凭据不可用',
          })
      }
      return
    }
    const p = pending.get(id)
    pending.delete(id)
    if (error) p?.fail(Object.assign(new Error(error), { code }))
    else p?.ok(value)
  })
  function call(op: string, input: Row = {}, actor?: Actor, signal?: AbortSignal): Promise<any> {
    if (stopped) return Promise.reject(new Error('知识库已关闭'))
    const id = randomUUID()
    return new Promise((ok, fail) => {
      const abort = () => {
        pending.delete(id)
        worker.postMessage({ kind: 'cancel', id })
        fail(new Error('操作取消'))
      }
      if (signal?.aborted) return abort()
      const done = () => signal?.removeEventListener('abort', abort)
      pending.set(id, {
        ok: (v) => {
          done()
          ok(v)
        },
        fail: (e) => {
          done()
          fail(e)
        },
      })
      signal?.addEventListener('abort', abort, { once: true })
      worker.postMessage({ kind: 'call', op, input, actor, id })
    })
  }
  try {
    await call('system.ready')
  } catch (e) {
    await worker.terminate()
    throw e
  }
  return {
    call,
    async close() {
      if (stopped) return
      try {
        await call('system.close', {}, undefined, AbortSignal.timeout(10000))
      } finally {
        stop(new Error('知识库已关闭'))
        await worker.terminate()
      }
    },
  }
}
