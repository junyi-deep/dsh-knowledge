import { Generations } from './generations.ts'
import type { Retrieval } from '../shared/retrieval.ts'
import { localRef, type ManagedXerj } from './managed.ts'
import type { DatabaseSync } from 'node:sqlite'
import { evidenceSupport, queryTerms } from '../core/retrieval.ts'
import { generation, state, type Config, type Progress } from './state.ts'
import {
  chunkId,
  chunks,
  document,
  endpoint,
  indexName,
  IndexError,
  publicError,
  xerj,
  type Client,
  type IndexItem,
  type Kind,
  type Mode,
  type Operation,
} from './xerj.ts'

export type { IndexItem } from './xerj.ts'
export interface SearchEnvironment {
  managed?: ManagedXerj
  db: DatabaseSync
  dir: string
  resolveCredential(name: string): Promise<string | undefined>
  getItem(libraryId: string, kind: Kind, id: string, managed: boolean): IndexItem | undefined
  listIds(libraryId: string, kind: Kind, after: string, limit: number, managed: boolean): string[]
}
export interface SearchArgs {
  libraryId: string
  query: string
  limit: number
  raw: boolean
  beforeQuery?: () => void
  allowed?: ReadonlySet<string>
  settings?: Retrieval
  mode?: Mode
}
export interface Result {
  id: string
  kind: Kind
  revision: string
  similarity?: number
  excerpt?: string
  location?: string
}

function signalFor(life: AbortSignal, signal?: AbortSignal) {
  return signal ? AbortSignal.any([life, signal]) : life
}
function clamp(n: number) {
  return Math.max(1, Math.min(100, Math.trunc(n) || 10))
}

export function createSearch(env: SearchEnvironment) {
  const s = state(env.db)
  const owned = new Generations(env.db, env.managed)
  const scopes = new Map<string, AbortController>()
  const tasks = new Map<string, Promise<void>>()
  type Activity = {
    rebuilding: boolean
    phase: string
    started: number
    updated: number
    documents: number
    blocks: number
  }
  const activity = new Map<string, Activity>()
  const logs = new Map<string, { time: number; message: string }[]>()
  function log(id: string, message: string) {
    const entries = logs.get(id) || []
    entries.push({ time: Date.now(), message })
    if (entries.length > 20) entries.shift()
    logs.set(id, entries)
  }
  let timer: ReturnType<typeof setInterval> | undefined

  function scope(id: string, signal?: AbortSignal) {
    if (!timer) throw new IndexError('XERJ 同步已停止')
    if (!scopes.has(id)) scopes.set(id, new AbortController())
    return signalFor(scopes.get(id)!.signal, signal)
  }
  async function connect(cfg: Config, signal: AbortSignal, read = false) {
    signal.throwIfAborted()
    if (cfg.credentialRef === localRef) {
      if (!env.managed) throw new IndexError('请在库设置中启用本机 XERJ')
      const { url, key } = await env.managed.connect(signal)
      signal.throwIfAborted()
      return xerj(url, key, signal, read ? 5000 : 30000)
    }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
    const key = await new Promise<string | undefined>((resolve) => {
      const abort = () => resolve(undefined)
      deadline.addEventListener('abort', abort, { once: true })
      env
        .resolveCredential(cfg.credentialRef)
        .then(resolve, abort)
        .finally(() => deadline.removeEventListener('abort', abort))
    })
    signal.throwIfAborted()
    if (!key?.trim()) throw new IndexError('未找到 XERJ 凭据，请检查宿主凭据名称')
    return xerj(endpoint(cfg.url), key.trim(), signal, read ? 5000 : 30000)
  }
  function live(libraryId: string, kind: Kind, id: string, cfg: Config) {
    const item = env.getItem(libraryId, kind, id, cfg.credentialRef === localRef)
    if (item && !item.deleted && item.libraryId === libraryId && item.kind === kind && item.id === id)
      return item
  }
  async function project(
    client: Client,
    cfg: Config,
    gen: string,
    rows: { kind: Kind; id: string }[],
    signal: AbortSignal,
  ) {
    const ops: Operation[] = []
    const updates: { id: string; kind: Kind; progress: Progress }[] = []
    const { libraryId } = cfg
    const current = activity.get(libraryId)!
    const flush = async () => {
      if (!ops.length) return
      const batch = ops.splice(0)
      await client.write(batch)
      current.blocks += batch.length
      current.updated = Date.now()
    }
    for (const { kind, id } of rows) {
      signal.throwIfAborted()
      if (kind !== 'doc' || !cfg.includeRaw) continue
      const item = live(libraryId, kind, id, cfg)
      const old = s.progress(gen, kind, id)
      const pieces = item ? chunks(item) : []
      const parts = pieces.length
      if (current.rebuilding && item && old?.revision === item.revision && old.parts === parts) continue
      const width = Math.max(parts, old?.parts ?? 0)
      // Only the private generation may contain partial progress. Include both
      // widths to account for trailing deletes after a revision shrinks.
      const pending = current.rebuilding ? JSON.stringify([item?.revision, parts, width]) : ''
      const start = pending && old?.revision === pending ? old.links : 0
      // Keep the largest attempted width even if a bulk only partially commits.
      // A subsequent shorter revision must delete every possible trailing part.
      s.record(libraryId, gen, kind, id, { revision: pending, parts: width, links: start })
      for (let i = start; i < width; i++) {
        const data = item && i < parts ? document(item, i, pieces[i]) : undefined
        ops.push({ index: indexName(gen, kind), id: chunkId(id, i), data })
        if (ops.length === 32) {
          await flush()
          signal.throwIfAborted()
          if (current.rebuilding)
            s.record(libraryId, gen, kind, id, { revision: pending, parts: width, links: i + 1 })
        }
      }
      updates.push({
        kind,
        id,
        progress: { revision: item?.revision ?? '', parts, links: 0 },
      })
    }
    await flush()
    for (const { id, kind, progress } of updates) {
      signal.throwIfAborted()
      s.record(libraryId, gen, kind, id, progress)
      current.documents++
    }
    log(libraryId, '已处理 ' + current.documents + ' 条记录，已提交 ' + current.blocks + ' 个分块操作')
  }

  async function synchronize(cfg: Config, rebuild: boolean, background: boolean, signal: AbortSignal) {
    const { libraryId } = cfg
    const resumed = rebuild && s.begin(cfg)
    const gen = rebuild ? resumed || generation() : cfg.active
    const current = activity.get(libraryId)!
    const phase = (message: string) => {
      current.phase = message
      current.updated = Date.now()
      log(libraryId, message)
    }
    const kinds: Kind[] = ['doc']
    phase(cfg.credentialRef === localRef ? '校验并连接本机 XERJ' : '连接 XERJ 服务')
    const client = await connect(cfg, signal)
    phase('检查服务版本和索引后端')
    const version = await client.version()
    let through = rebuild ? s.high(libraryId) : 0
    signal.throwIfAborted()
    if (rebuild && !resumed) {
      if (cfg.credentialRef === localRef) owned.remember(libraryId, gen)
      for (const kind of kinds) await client.create(indexName(gen, kind))
      signal.throwIfAborted()
      s.created(libraryId, gen)
    }
    const backend = await client.backend(indexName(gen, 'doc'))
    phase(rebuild ? '分批写入新索引' : '同步变更')
    if (resumed) {
      // Incremental work on the old active index may already have consumed
      // deletion events during the outage. Revalidate every checkpoint.
      let cursor = ''
      for (;;) {
        signal.throwIfAborted()
        const previous = s.previous(gen, cursor)
        if (!previous.length) break
        await project(client, cfg, gen, previous, signal)
        cursor = previous.at(-1)!.id
      }
    }
    if (rebuild)
      for (const kind of kinds) {
        let cursor = ''
        for (;;) {
          signal.throwIfAborted()
          const ids = env.listIds(libraryId, kind, cursor, 24, cfg.credentialRef === localRef)
          if (!ids.length) break
          if (ids.at(-1) === cursor) throw new IndexError('正文清单未向前翻页')
          await project(
            client,
            cfg,
            gen,
            ids.map((id) => ({ kind, id })),
            signal,
          )
          cursor = ids.at(-1)!
        }
      }
    // Mutations committed during the full scan have a higher sequence. Replay
    // up to a fixed fence, leaving any concurrent changes for the next tick.
    const fence = s.high(libraryId)
    while (through < fence) {
      const batch = s.batch(libraryId, through, fence)
      if (!batch.length) break
      await project(client, cfg, gen, batch, signal)
      through = batch.at(-1)!.seq
      signal.throwIfAborted()
      if (!rebuild && background) break
    }
    if (rebuild) {
      phase('核对分块数和抽样版本')
      for (const kind of kinds) {
        const { count, sample } = s.inventory(gen, kind)
        await client.verify(indexName(gen, kind), count, sample)
      }
    }
    signal.throwIfAborted()
    s.finish(libraryId, gen, through, backend, version, rebuild)
    log(libraryId, rebuild ? '重建完成，已切换到新索引' : '同步完成')
  }

  function status(id: string) {
    const current = activity.get(id)
    return {
      ...s.status(id, !!timer, !!current?.rebuilding),
      activity: current && { ...current },
      logs: logs.get(id)?.slice() || [],
    }
  }
  async function run(id: string, force = false, background = false, signal?: AbortSignal) {
    const life = scope(id, signal)
    while (tasks.has(id)) {
      if (background) return
      await tasks.get(id)
      life.throwIfAborted()
    }
    const cfg = s.get(id)
    if (!cfg.enabled || !cfg.includeRaw) throw new IndexError('请在设置中确认允许向 XERJ 发送原文')
    if (
      background &&
      !cfg.active &&
      cfg.credentialRef === localRef &&
      !env.listIds(id, 'doc', '', 1, true).length
    )
      return
    const job = s.rebuild(id)
    const full =
      force ||
      !cfg.active ||
      job?.state === 'queued' ||
      (job?.state === 'waiting' && job.retryAt <= Date.now())
    activity.set(id, {
      rebuilding: full,
      phase: '',
      started: Date.now(),
      updated: Date.now(),
      documents: 0,
      blocks: 0,
    })
    const task = synchronize(cfg, full, background, life)
      .catch((error) => {
        if (!life.aborted) {
          const message = publicError(error)
          log(id, activity.get(id)!.phase + '失败 · ' + message)
          const delay = error instanceof IndexError ? error.delay : 0
          if (full) s.rebuildFailed(id, message, error instanceof IndexError && error.terminal, delay)
          else s.fail(id, message, delay)
        } else if (full) s.interrupted(id)
      })
      .finally(() => {
        activity.delete(id)
        tasks.delete(id)
      })
    tasks.set(id, task)
    await task
    life.throwIfAborted()
  }

  function start() {
    if (timer) return
    timer = setInterval(() => {
      owned.sweep(tasks)
      for (const id of s.due()) {
        if (tasks.size >= 2) break
        if (!tasks.has(id)) void run(id, false, true).catch(() => {})
      }
    }, 1500)
    timer.unref()
  }
  async function close() {
    clearInterval(timer)
    timer = undefined
    for (const controller of scopes.values()) controller.abort()
    scopes.clear()
    await Promise.allSettled([...tasks.values(), owned.close(), env.managed?.close()])
  }
  async function call(op: string, input: any, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const id = input?.libraryId
    if (typeof id !== 'string' || !id) throw new IndexError('请选择知识库')
    if (op === 'index.status') return { ...status(id), managed: s.get(id).credentialRef === localRef }
    if (env.managed) {
      if (op === 'network.get') return env.managed.network.detail()
      if (op === 'network.set') {
        if (env.managed.status().phase)
          throw new IndexError('正在下载组件，请等待安装完成或取消下载后再修改网络设置。')
        return env.managed.network.save(input)
      }
      if (op === 'index.local') return env.managed.status()
    }
    if (op === 'index.config') {
      if (input.managed === true) {
        if (input.enabled === true && !env.managed?.status().installed)
          throw new IndexError('请先安装本机组件')
        input = { ...input, url: 'http://127.0.0.1:9200', credentialRef: localRef }
      } else if (input.enabled && String(input.credentialRef || '').trim() === localRef)
        throw new IndexError('此凭据名仅用于本机托管组件')
      const previous = s.get(id)
      const changed = s.configure(previous, input)
      if (changed) {
        scopes.get(id)?.abort()
        scopes.delete(id)
        await tasks.get(id)
        logs.delete(id)
        if (previous.credentialRef === localRef) owned.sweep(tasks)
      }
      if (!timer || !s.get(id).enabled) return status(id)
    } else if (op !== 'index.rebuild' && op !== 'index.sync') {
      throw new IndexError('不支持的索引操作')
    }
    // The settings panel can unmount while indexing. Keep its work attached
    // to the library's lifetime, with the usual synchronous API for other callers.
    if (op === 'index.rebuild' && s.get(id).enabled && !activity.get(id)?.rebuilding) s.request(s.get(id))
    if (input.background === true) {
      if (!s.get(id).enabled) throw new IndexError('请先启用 XERJ')
      if (!tasks.has(id)) void run(id, op === 'index.rebuild').catch(() => {})
    } else await run(id, op === 'index.rebuild', false, signal)
    return status(id)
  }

  async function read<T>(
    id: string,
    signal: AbortSignal | undefined,
    query: (client: Client, cfg: Config) => Promise<T>,
  ) {
    const cfg = s.get(id)
    if (!cfg.enabled || !cfg.active) throw new IndexError('XERJ 索引尚未就绪')
    const life = scope(id, signal)
    const release = owned.lease(cfg.active)
    try {
      const client = await connect(cfg, life, true)
      const result = await query(client, cfg)
      life.throwIfAborted()
      if (s.get(id).active !== cfg.active) throw new IndexError('索引已切换，请重试')
      return result
    } catch (error) {
      life.throwIfAborted()
      const message = publicError(error)
      if (s.get(id).active === cfg.active) s.fail(id, message)
      throw new IndexError(message)
    } finally {
      release()
    }
  }

  async function search(args: SearchArgs, signal?: AbortSignal): Promise<Result[]> {
    const { libraryId } = args
    const limit = clamp(args.limit)
    const text = args.query.trim().slice(0, 1000)
    if (!text) return []
    const kind: Kind = 'doc'
    if (!s.get(libraryId).includeRaw) throw new IndexError('此库未启用 XERJ 原文检索')
    return read(libraryId, signal, async (client, cfg) => {
      const mode = cfg.backend === 'lexical' ? 'keyword' : (args.mode ?? 'hybrid')
      const index = indexName(cfg.active, kind)
      const size = args.allowed ? 200 : (args.settings?.candidates ?? Math.min(200, Math.max(20, limit * 3)))
      args.beforeQuery?.()
      const hits = await client.find(index, text, size, mode, args.settings, args.allowed)
      const score = evidenceSupport(text, cfg.backend === 'proxy' ? 'proxy' : 'builtin')
      const results = new Map<string, { hit: Result; rank: number; key: string; revision: string }>()
      for (const [position, hit] of hits.entries()) {
        if (hit?._index !== index || !hit._source) continue
        const { key: id, revision, part } = hit._source
        if (args.allowed && !args.allowed.has(id)) continue
        if (
          typeof id !== 'string' ||
          !Number.isSafeInteger(part) ||
          part < 0 ||
          hit._id !== chunkId(id, part)
        )
          continue
        const progress = s.progress(cfg.active, kind, id)
        if (!progress?.revision || progress.revision !== revision || part >= progress.parts) continue
        // Fetch the authorized revision again. The remote engine controls rank
        // but never supplies an excerpt or a source locator to the caller.
        const item = live(libraryId, kind, id, cfg)
        if (!item || item.revision !== revision) {
          s.enqueue(item ?? { libraryId, kind, id, revision, title: '', text: '', deleted: true })
          continue
        }
        const chunk = chunks(item)[part]
        if (!chunk) continue
        const matches = score?.(item.title + '\n' + chunk.text) ?? 0
        if (matches < 0) continue
        const rank = mode === 'semantic' ? position : position - Math.min(3, matches) * 3
        const old = results.get(id)
        if (!old || rank < old.rank)
          results.set(id, {
            rank,
            key: hit._id,
            revision,
            hit: {
              ...(mode === 'semantic' && cfg.backend === 'neural' && Number.isFinite(hit._score)
                ? { similarity: hit._score }
                : {}),
              id,
              kind,
              revision: item.sourceRevision || revision,
              excerpt: chunk.text,
              location: chunk.location || undefined,
            },
          })
        if (results.size >= limit && position >= limit + 9) break
      }
      const selected = [...results.values()].sort((a, b) => a.rank - b.rank).slice(0, limit)
      // RRF always has a first place, even for an unrelated question. Only
      // check the same query again for unsupported English paraphrases on
      // neural indexes. Never add new candidates from this second lookup.
      if (
        mode === 'hybrid' &&
        args.settings?.filter &&
        cfg.backend === 'neural' &&
        selected.length &&
        /^[\x20-\x7e]+$/.test(text)
      ) {
        const terms = queryTerms(text.toLowerCase())
        const first = selected[0].hit.excerpt?.toLowerCase() || ''
        if (terms.length >= 2 && !terms.some((t) => first.includes(t))) {
          args.beforeQuery?.()
          try {
            const check = await client.find(
              index,
              text,
              Math.min(10, size),
              'semantic',
              undefined,
              args.allowed,
            )
            for (const ref of check) {
              if (ref?._index !== index || !Number.isFinite(ref._score)) continue
              const r = results.get(ref._source?.key)
              if (r && ref._id === r.key && ref._source.revision === r.revision) r.hit.similarity = ref._score
            }
          } catch {
            signal?.throwIfAborted()
            // A failed cross-check supplies no additional relevance signal.
          }
        }
      }
      return selected.map((r) => r.hit)
    })
  }

  // Only new libraries inherit on-device indexing. Never infer permission
  // for a remote URL, legacy data, or source code from component readiness.
  function initialize(id: string) {
    s.configure(s.get(id), { enabled: true, includeRaw: true, credentialRef: localRef })
  }
  return {
    start,
    close,
    initialize,
    enqueue: s.enqueue,
    call,
    search,
    installing: () => !!env.managed?.status().phase,
  }
}
