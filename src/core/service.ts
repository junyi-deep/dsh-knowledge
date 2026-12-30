import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import type { Actor, Row } from './store.ts'
export type VisionInput = { provider: string; model: string; data: string }
type Environment = {
  askVision?: (input: VisionInput, signal: AbortSignal) => Promise<string>
  dir: string
  profile: string
  resolveCredential: (name: string) => Promise<string | undefined>
  askModel?: (prompt: string, signal?: AbortSignal) => Promise<string>
}
export async function createKnowledge(env: Environment) {
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    workerData: { dir: env.dir, profile: env.profile },
    execArgv: [],
  })
  const pending = new Map<
    string,
    { ok: (value: any) => void; fail: (err: Error) => void; signal?: AbortSignal }
  >()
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
    if (kind === 'abortModel') {
      modelCalls.get(id)?.abort()
      return
    }
    if (kind === 'vision' || kind === 'rerank') {
      const ctrl = new AbortController()
      modelCalls.set(id, ctrl)
      try {
        const signal = AbortSignal.any([ctrl.signal, lifetime.signal])
        const text =
          kind === 'vision' ? await env.askVision?.(value, signal) : await env.askModel?.(value, signal)
        if (!text) throw Error()
        if (!stopped) worker.postMessage({ kind: 'answer', id, value: text })
      } catch {
        if (!stopped)
          worker.postMessage({
            kind: 'answer',
            id,
            error:
              kind === 'vision' ? '图片解析失败，请检查所选模型的图片输入能力、凭据和网络' : '模型重排失败',
          })
      } finally {
        modelCalls.delete(id)
      }
      return
    }
    if (kind === 'credential' || kind === 'model') {
      try {
        const signal = pending.get(message.parent)?.signal
        const response =
          kind === 'credential'
            ? await env.resolveCredential(value)
            : await env.askModel?.(
                value,
                signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
              )
        if (!stopped) worker.postMessage({ kind: 'answer', id, value: response })
      } catch {
        if (!stopped)
          worker.postMessage({
            kind: 'answer',
            id,
            error: kind === 'model' ? '模型调用失败，请检查 DSH 当前模型与凭据' : '凭据不可用',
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
        signal,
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
