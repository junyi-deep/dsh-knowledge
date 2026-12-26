import type { DatabaseSync } from 'node:sqlite'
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
  db: DatabaseSync
  dir: string
  resolveCredential(name: string): Promise<string | undefined>
  getItem(libraryId: string, kind: Kind, id: string): IndexItem | undefined
  listIds(libraryId: string, kind: Kind, after: string, limit: number): string[]
}
export interface SearchArgs {
  libraryId: string
  query: string
  limit: number
  raw: boolean
  mode?: Mode
}
export interface Result {
  id: string
  kind: Kind
  revision: string
  excerpt?: string
  location?: string
}

async function reconcile(client: Client, gen: string, id: string, item?: IndexItem) {
  // A previous write might have reached XERJ just before a crash. Read the
  // actual live out-edges instead of assuming local delivery receipts survived.
  const current = await client.edges(gen, id, true)
  const wanted = new Map<string, { target: string; type: string }>()
  for (const edge of item?.links ?? []) {
    if (edge.target && edge.type && edge.target !== id)
      wanted.set(JSON.stringify([edge.target, edge.type]), edge)
  }
  if (wanted.size > 1000) throw new IndexError('单页关系超过 XERJ 一次可核对的上限')
  for (const edge of current) {
    if (edge.src !== 'page:' + id) continue
    const key = JSON.stringify([edge.dst.slice(5), edge.type])
    if (edge.evidence?.revision === item?.revision && wanted.delete(key)) continue
    await client.retire(gen, edge)
  }
  if (item) for (const { target, type } of wanted.values()) await client.link(gen, item, target, type)
}

function signalFor(life: AbortSignal, signal?: AbortSignal) {
  return signal ? AbortSignal.any([life, signal]) : life
}
function clamp(n: number) {
  return Math.max(1, Math.min(100, Math.trunc(n) || 10))
}

// MiniLM treats many Chinese characters as unknown tokens. Promote adjacent
// matches over isolated characters, while retaining fragmented paraphrases.
function support(query: string, mode: Mode, backend: string) {
  const q = query.normalize('NFKC').toLowerCase()
  if (mode === 'semantic' || backend === 'proxy') return () => 0
  if (/^[a-z0-9_.:-]*\d[a-z0-9_.:-]*$/.test(q) && /[-_:]/.test(q))
    return (body: string) => (body.toLowerCase().includes(q) ? 1 : -1)
  const pairs = new Set([...q.matchAll(/(?=(\p{Script=Han}{2}))/gu)].map((m) => m[1]))
  if (pairs.size < 2) return () => 0
  const han = new Set(q.match(/\p{Script=Han}/gu))
  const tokens = q.match(/[a-z0-9]{2,}/g) ?? []
  return (body: string) => {
    const content = body.normalize('NFKC').toLowerCase()
    const count = [...pairs, ...tokens].filter((t) => content.includes(t)).length
    if (count) return count
    return [...han].filter((t) => content.includes(t)).length >= Math.min(4, han.size) ? 0 : -1
  }
}

export function createSearch(env: SearchEnvironment) {
  const s = state(env.db)
  const scopes = new Map<string, AbortController>()
  const tasks = new Map<string, Promise<void>>()
  const building = new Set<string>()
  let timer: ReturnType<typeof setInterval> | undefined

  function scope(id: string, signal?: AbortSignal) {
    if (!timer) throw new IndexError('XERJ 同步已停止')
    if (!scopes.has(id)) scopes.set(id, new AbortController())
    return signalFor(scopes.get(id)!.signal, signal)
  }
  async function connect(cfg: Config, signal: AbortSignal, read = false) {
    signal.throwIfAborted()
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
  function live(libraryId: string, kind: Kind, id: string) {
    const item = env.getItem(libraryId, kind, id)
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
    const updates: { id: string; kind: Kind; item?: IndexItem; graph: boolean; progress: Progress }[] = []
    const { libraryId } = cfg
    const flush = async () => {
      if (ops.length) await client.write(ops.splice(0))
    }
    for (const { kind, id } of rows) {
      signal.throwIfAborted()
      if (kind === 'doc' && !cfg.includeRaw) continue
      const item = live(libraryId, kind, id)
      const old = s.progress(gen, kind, id)
      const pieces = item ? chunks(item) : []
      const parts = pieces.length
      const width = Math.max(parts, old?.parts ?? 0)
      const graph = kind === 'page' && !!(old?.links || item?.links?.length)
      // Keep the largest attempted width even if a bulk only partially commits.
      // A subsequent shorter revision must delete every possible trailing part.
      s.record(libraryId, gen, kind, id, { revision: '', parts: width, links: +graph })
      for (let i = 0; i < width; i++) {
        const data = item && i < parts ? document(item, i, pieces[i]) : undefined
        ops.push({ index: indexName(gen, kind), id: chunkId(id, i), data })
        if (ops.length === 32) await flush()
      }
      updates.push({
        kind,
        id,
        item,
        graph,
        progress: { revision: item?.revision ?? '', parts, links: item?.links?.length ?? 0 },
      })
    }
    await flush()
    for (const { id, kind, item, graph, progress } of updates) {
      if (graph) await reconcile(client, gen, id, item)
      signal.throwIfAborted()
      s.record(libraryId, gen, kind, id, progress)
    }
  }

  async function synchronize(cfg: Config, rebuild: boolean, background: boolean, signal: AbortSignal) {
    const { libraryId } = cfg
    const gen = rebuild ? generation() : cfg.active
    const kinds: Kind[] = cfg.includeRaw ? ['page', 'doc'] : ['page']
    const client = await connect(cfg, signal)
    const version = await client.version()
    let through = rebuild ? s.high(libraryId) : 0
    try {
      if (rebuild) for (const kind of kinds) await client.create(indexName(gen, kind))
      const backend = await client.backend(indexName(gen, 'page'))
      if (cfg.includeRaw && (await client.backend(indexName(gen, 'doc'))) !== backend)
        throw new IndexError('原文和发布页使用了不同的向量后端，请重建索引')
      if (rebuild)
        for (const kind of kinds) {
          let cursor = ''
          for (;;) {
            signal.throwIfAborted()
            const ids = env.listIds(libraryId, kind, cursor, 24)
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
      if (rebuild)
        for (const kind of kinds) {
          const { count, sample } = s.inventory(gen, kind)
          await client.verify(indexName(gen, kind), count, sample)
        }
      signal.throwIfAborted()
      s.finish(libraryId, gen, through, backend, version)
    } catch (error) {
      if (rebuild) s.discard(gen)
      throw error
    }
  }

  function status(id: string) {
    return s.status(id, !!timer, building.has(id))
  }
  async function run(id: string, force = false, background = false, signal?: AbortSignal) {
    const life = scope(id, signal)
    while (tasks.has(id)) {
      if (background) return
      await tasks.get(id)
      life.throwIfAborted()
    }
    const cfg = s.get(id)
    if (!cfg.enabled) throw new IndexError('此库尚未启用 XERJ')
    const full = force || !cfg.active
    if (full) building.add(id)
    const task = synchronize(cfg, full, background, life)
      .catch((error) => {
        if (!life.aborted) s.fail(id, publicError(error))
      })
      .finally(() => {
        building.delete(id)
        tasks.delete(id)
      })
    tasks.set(id, task)
    await task
    life.throwIfAborted()
  }

  function start() {
    if (timer) return
    timer = setInterval(() => {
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
    await Promise.allSettled([...tasks.values()])
  }
  async function call(op: string, input: any, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const id = input?.libraryId
    if (typeof id !== 'string' || !id) throw new IndexError('请选择知识库')
    if (op === 'index.status') return status(id)
    if (op === 'index.config') {
      const changed = s.configure(s.get(id), input)
      if (changed) {
        scopes.get(id)?.abort()
        scopes.delete(id)
        await tasks.get(id)
      }
      if (!timer || !s.get(id).enabled) return status(id)
    } else if (op !== 'index.rebuild' && op !== 'index.sync') {
      throw new IndexError('不支持的索引操作')
    }
    await run(id, op === 'index.rebuild', false, signal)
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
    }
  }

  async function search(args: SearchArgs, signal?: AbortSignal): Promise<Result[]> {
    const { libraryId, raw } = args
    const limit = clamp(args.limit)
    const text = args.query.trim().slice(0, 1000)
    if (!text) return []
    const kind: Kind = raw ? 'doc' : 'page'
    if (raw && !s.get(libraryId).includeRaw) throw new IndexError('此库未启用 XERJ 原文检索')
    return read(libraryId, signal, async (client, cfg) => {
      const mode = cfg.backend === 'lexical' ? 'keyword' : (args.mode ?? 'hybrid')
      const index = indexName(cfg.active, kind)
      const hits = await client.find(index, text, Math.min(200, Math.max(20, limit * 3)), mode)
      const score = support(text, mode, cfg.backend)
      const results = new Map<string, { hit: Result; rank: number }>()
      for (const [position, hit] of hits.entries()) {
        if (hit?._index !== index || !hit._source) continue
        const { key: id, revision, part } = hit._source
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
        const item = live(libraryId, kind, id)
        if (!item || item.revision !== revision) {
          s.enqueue(item ?? { libraryId, kind, id, revision, title: '', text: '', deleted: true })
          continue
        }
        const chunk = chunks(item)[part]
        if (!chunk) continue
        const matches = score(item.title + '\n' + chunk.text)
        if (matches < 0) continue
        const rank = position - Math.min(3, matches) * 3
        const old = results.get(id)
        if (!old || rank < old.rank)
          results.set(id, {
            rank,
            hit: { id, kind, revision, excerpt: chunk.text, location: chunk.location || undefined },
          })
        if (results.size >= limit && position >= limit + 9) break
      }
      return [...results.values()]
        .sort((a, b) => a.rank - b.rank)
        .slice(0, limit)
        .map((r) => r.hit)
    })
  }

  async function neighbors(
    args: { libraryId: string; pageId: string; limit: number },
    signal?: AbortSignal,
  ): Promise<string[]> {
    const { libraryId, pageId } = args
    return read(libraryId, signal, async (client, cfg) => {
      const edges = await client.edges(cfg.active, pageId)
      const root = live(libraryId, 'page', pageId)
      if (!root) return []
      const result = new Set<string>()
      for (const edge of edges) {
        const src = edge.src.slice(5),
          dst = edge.dst.slice(5)
        if (src === dst || !(src === pageId || dst === pageId)) continue
        const id = src === pageId ? dst : src
        const other = live(libraryId, 'page', id)
        if (!other) continue
        const source = src === pageId ? root : other
        if (source.revision !== edge.evidence?.revision) continue
        if (source.links?.some((l) => l.target === dst && l.type === edge.type)) result.add(id)
        if (result.size >= clamp(args.limit)) break
      }
      return [...result]
    })
  }
  return { start, close, enqueue: s.enqueue, call, search, neighbors }
}
