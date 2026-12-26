import { createHash } from 'node:crypto'

export type Kind = 'page' | 'doc'
export interface IndexItem {
  libraryId: string
  kind: Kind
  id: string
  revision: string
  title: string
  text: string
  deleted?: boolean
  segments?: { location: string; text: string }[]
  links?: { target: string; type: string }[]
}

export type Backend = 'lexical' | 'neural' | 'proxy' | 'unknown'
export type Mode = 'keyword' | 'hybrid' | 'semantic'
export type Chunk = { text: string; location: string }

export class IndexError extends Error {}
export function publicError(error: unknown) {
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

// Each generation has its own page index, optional document index and brain.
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
export type Edge = {
  src: string
  dst: string
  type: string
  edge_id: string
  evidence?: { revision?: string }
}

function check(status: number) {
  if (status === 401 || status === 403) throw new IndexError('XERJ 鉴权失败，请检查凭据和索引权限')
  if (status === 429) throw new IndexError('XERJ 暂停写入或限流，请检查磁盘余量和服务负载')
  if (status === 404) throw new IndexError('找不到 XERJ 接口或索引，请核对版本并重建')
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
      check(response.status)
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
      if (observed.count !== count) throw new IndexError('重建校验失败，分块数不一致')
      if (!sample.length) return
      const { docs } = await request('/' + index + '/_mget', 'POST', {
        ids: sample.map((s) => chunkId(s.id, 0)),
      })
      if (
        !sample.every((s, i) => docs?.[i]?._source?.key === s.id && docs[i]._source.revision === s.revision)
      )
        throw new IndexError('重建校验失败，抽样版本不一致')
    },
    async find(index: string, text: string, size: number, mode: Mode) {
      const keyword = { match: { body: text } }
      const semantic = { semantic: { field: 'body', query: text, k: size } }
      const hybrid = {
        hybrid: {
          queries: [
            { query: keyword, weight: 2 },
            { query: semantic, weight: 1 },
          ],
        },
      }
      const query = mode === 'keyword' ? keyword : mode === 'semantic' ? semantic : hybrid
      const result = await request('/' + index + '/_search', 'POST', {
        size,
        _source: ['key', 'revision', 'part'],
        query,
      })
      if (result.timed_out || result._shards?.failed || !Array.isArray(result.hits?.hits))
        throw new IndexError('XERJ 检索未完成')
      return result.hits.hits as Array<{
        _index: string
        _id: string
        _source: { key: string; revision: string; part: number }
      }>
    },
    async edges(brain: string, id: string, out = false): Promise<Edge[]> {
      const qs = new URLSearchParams({
        node: 'page:' + id,
        hops: '1',
        direction: out ? 'out' : 'both',
        limit: '1000',
      })
      const result = await request('/_graph/' + brain + '/ego?' + qs, 'GET', undefined, true)
      if (!result) return []
      if (result.brain !== brain || !Array.isArray(result.edges)) throw new IndexError('XERJ 图谱响应无效')
      if (out && result.not_shown?.edges_clipped) throw new IndexError('单页出边超过 XERJ 增量核对上限')
      return result.edges.filter(
        (e: any) =>
          e.invalid_at == null &&
          e.hop === 1 &&
          typeof e.src === 'string' &&
          typeof e.dst === 'string' &&
          typeof e.type === 'string' &&
          e.src.startsWith('page:') &&
          e.dst.startsWith('page:') &&
          /^[0-9a-f]{32}$/.test(e.edge_id),
      )
    },
    async retire(brain: string, edge: Edge) {
      await request('/_graph/' + brain + '/link/' + edge.edge_id, 'DELETE', undefined, true)
    },
    async link(brain: string, item: IndexItem, target: string, type: string) {
      const data = await request('/_graph/' + brain + '/link', 'POST', {
        src: 'page:' + item.id,
        dst: 'page:' + target,
        type,
        evidence: { source: item.id, revision: item.revision },
      })
      if (!data.edge_id) throw new IndexError('XERJ 未确认关系写入')
    },
  }
}
export type Client = ReturnType<typeof xerj>
