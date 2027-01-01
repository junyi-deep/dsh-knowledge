import type { Retrieval } from '../shared/retrieval.ts'
import { createHash } from 'node:crypto'

export type Kind = 'doc'
export interface IndexItem {
  libraryId: string
  kind: Kind
  id: string
  revision: string
  sourceRevision?: string
  title: string
  text: string
  deleted?: boolean
  segments?: { location: string; text: string }[]
}

export type Backend = 'lexical' | 'neural' | 'proxy' | 'unknown'
export type Mode = 'keyword' | 'hybrid' | 'semantic'
export type Chunk = { text: string; location: string }

export class IndexError extends Error {
  terminal = false
  delay = 0
}
export class InvalidIndex extends IndexError {
  terminal = true
}
export function publicError(error: unknown) {
  if (error instanceof Error && error.name === 'TimeoutError')
    return 'XERJ 请求超时，请检查服务负载和网络连接'
  return error instanceof IndexError ? error.message : 'XERJ 请求失败，请检查服务、网络或凭据'
}

export function endpoint(input: unknown): string {
  let url: URL
  try {
    url = new URL(String(input))
  } catch {
    throw new IndexError('请填写 XERJ 服务地址')
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new IndexError('XERJ 地址只能包含协议、主机名和端口')
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw new IndexError('远程 XERJ 必须使用 HTTPS')
  return url.origin
}

// Each generation has its own document index.
// Only these generated names can reach the request path.
export function indexName(gen: string, kind: Kind) {
  return gen + '-' + kind
}
export function chunkId(id: string, part: number) {
  return createHash('sha256').update(id).digest('hex') + '-' + part
}

// Keep every upstream location. Split long segments with overlap, measuring
// Unicode code points rather than UTF-16 surrogates. Never synthesize page numbers.
export function chunks(item: IndexItem): Chunk[] {
  const segments = item.segments?.length ? item.segments : [{ location: '', text: item.text }]
  const result: Chunk[] = []
  for (const { text, location } of segments) {
    if (!text?.trim()) continue
    const chars = Array.from(text)
    for (let pos = 0; pos < chars.length; pos += 400) {
      result.push({ text: chars.slice(pos, pos + 448).join(''), location })
      if (pos + 448 >= chars.length) break
    }
  }
  return result.length ? result : [{ location: '', text: '' }]
}

export function document(item: IndexItem, part: number, chunk: Chunk) {
  return {
    key: item.id,
    revision: item.revision,
    part,
    body: item.title + '\n' + chunk.text,
  }
}

export type Operation = { index: string; id: string; data?: ReturnType<typeof document> }
function check(status: number, retry?: string | null) {
  if (status === 401 || status === 403) throw new IndexError('XERJ 鉴权失败，请检查凭据和索引权限')
  if (status === 429 || (status === 503 && retry)) {
    const error = new IndexError('XERJ 暂停写入或限流，请检查磁盘余量和服务负载')
    const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry || '') - Date.now()
    if (Number.isFinite(delay))
      error.delay = Math.min(Number.MAX_SAFE_INTEGER - Date.now() - 10000, Math.max(0, delay))
    throw error
  }
  if (status === 404) throw new InvalidIndex('找不到 XERJ 接口或索引，请核对版本并重建')
  throw new IndexError('XERJ 操作失败（HTTP ' + status + '）')
}

export function xerj(url: string, key: string, signal: AbortSignal, timeout = 30_000) {
  async function request(path: string, method = 'GET', body?: unknown, allowMissing = false) {
    signal.throwIfAborted()
    const bulk = typeof body === 'string'
    const response = await fetch(url + path, {
      method,
      headers: {
        Authorization: 'ApiKey ' + key,
        Accept: 'application/json',
        'Content-Type': bulk ? 'application/x-ndjson' : 'application/json',
      },
      body: bulk ? body : JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      redirect: 'error',
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      if (allowMissing && response.status === 404) return undefined
      check(response.status, response.headers.get('retry-after'))
    }
    // The vector path may include a full 384-dimensional array per hit, even
    // with _source filtering. Bound the decoded response before parsing.
    const reader = response.body!.getReader()
    const parts: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.length
      if (bytes > 8 * 1024 * 1024) {
        await reader.cancel()
        throw new IndexError('XERJ 响应过大')
      }
      parts.push(value)
    }
    signal.throwIfAborted()
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  }

  return {
    async version(): Promise<string> {
      const result = await request('/_nodes')
      const node: any = Object.values(result.nodes ?? {})[0]
      const version = node?.jvm?.vm_version
      if (node?.build_hash !== 'xerj' || typeof version !== 'string' || !/^[a-z0-9.+-]{1,64}$/i.test(version))
        throw new IndexError('服务未返回 XERJ 版本信息')
      return version
    },
    async remove(index: string) {
      if (!/^dshkb-[a-f0-9]{24}-doc$/.test(index)) throw new IndexError('无效的本机索引标识')
      const result = await request('/' + index, 'DELETE', undefined, true)
      if (result && !result.acknowledged) throw new IndexError('未能确认本机索引清理')
    },
    async create(index: string) {
      const response = await request('/' + index, 'PUT', {
        mappings: {
          properties: {
            key: { type: 'keyword' },
            revision: { type: 'keyword' },
            part: { type: 'integer' },
            body: { type: 'semantic_text' },
          },
        },
      })
      if (!response.acknowledged) throw new IndexError('XERJ 未确认创建索引')
    },
    async backend(index: string): Promise<Backend> {
      const result = await request('/v1/embedding/identity?index=' + index)
      const mode = result.data?.backend
      if (result.data?.scope?.index !== index || !['lexical', 'neural', 'proxy'].includes(mode))
        throw new IndexError('无法核实 XERJ 索引所用的向量后端')
      return mode
    },
    async write(ops: Operation[]) {
      const lines = []
      for (const { index, id, data } of ops) {
        lines.push(JSON.stringify({ [data ? 'index' : 'delete']: { _index: index, _id: id } }))
        if (data) lines.push(JSON.stringify(data))
      }
      const result = await request('/_bulk?refresh=true', 'POST', lines.join('\n') + '\n')
      if (result.items?.length !== ops.length) throw new IndexError('XERJ 批量回执不完整')
      for (const [i, op] of ops.entries()) {
        const row = result.items[i][op.data ? 'index' : 'delete']
        if (row?._id !== op.id || row?._index !== op.index) throw new IndexError('XERJ 索引回执不匹配')
        if (![200, 201].includes(row.status) && !(!op.data && row.status === 404)) check(row.status)
      }
    },
    async verify(index: string, count: number, sample: { id: string; revision: string }[]) {
      const observed = await request('/' + index + '/_count')
      if (observed.count !== count) throw new InvalidIndex('重建校验失败，分块数不一致')
      if (!sample.length) return
      const { docs } = await request('/' + index + '/_mget', 'POST', {
        ids: sample.map((s) => chunkId(s.id, 0)),
      })
      if (
        !sample.every((s, i) => docs?.[i]?._source?.key === s.id && docs[i]._source.revision === s.revision)
      )
        throw new InvalidIndex('重建校验失败，抽样版本不一致')
    },
    async find(
      index: string,
      text: string,
      size: number,
      mode: Mode,
      settings?: Retrieval,
      allowed?: ReadonlySet<string>,
    ) {
      // A bool wrapper around semantic would bypass XERJ's vector dispatcher.
      // Filter both legs before top-k and still validate hits at the host.
      const filter = allowed ? { terms: { key: [...allowed] } } : undefined
      const match = { match: { body: text } }
      const keyword = filter ? { bool: { must: [match], filter: [filter] } } : match
      const semantic = { semantic: { field: 'body', query: text, k: size, filter } }
      const hybrid = {
        hybrid: {
          queries: [
            { query: keyword, weight: settings?.keywordWeight ?? 2 },
            { query: semantic, weight: settings?.semanticWeight ?? 1 },
          ],
        },
      }
      const query = mode === 'keyword' ? keyword : mode === 'semantic' ? semantic : hybrid
      const minimum = settings?.[`${mode}Score`]
      const result = await request('/' + index + '/_search', 'POST', {
        size,
        ...(minimum == null ? {} : { min_score: minimum }),
        _source: ['key', 'revision', 'part'],
        query,
      })
      if (result.timed_out || result._shards?.failed || !Array.isArray(result.hits?.hits))
        throw new IndexError('XERJ 检索未完成')
      return result.hits.hits as Array<{
        _index: string
        _score?: number
        _id: string
        _source: { key: string; revision: string; part: number }
      }>
    },
  }
}
export type Client = ReturnType<typeof xerj>
