import { addInput } from '../../bin/mcp-inputs.mjs'
import type { Catalog } from './catalog.ts'
import { eligible } from './grants.ts'
import { fail, hash, uid, type Row } from './store.ts'

// Management grants can append manual documents. A connector can never
// impersonate an upstream source or write labels outside its selection.
export function addDocument(c: Catalog, clientId: string, grant: Row, input: Row, signal?: AbortSignal) {
  const s = c.s
  const { libraryId, ...fields } = input
  if (grant.access !== 'manage' || grant.clientId !== clientId || grant.libraryId !== libraryId)
    fail('当前连接只允许读取资料', 'FORBIDDEN')
  signal?.throwIfAborted()
  const { requestId, ...data } = addInput.parse(fields)
  const digest = hash(JSON.stringify(data))
  const key = 'doc:' + (requestId ? 'key:' + requestId : 'auto:' + digest)
  s.paths.require('library', libraryId)
  return s.tx(() => {
    const previous = s.one(
      'SELECT digest,result FROM kb_mcp_requests WHERE clientId=? AND requestId=?',
      clientId,
      key,
    )
    if (previous) {
      if (previous.digest !== digest) fail('同一标识不能重复用于不同请求', 'MCP_REPLAY')
      const result = JSON.parse(previous.result)
      if (!eligible(s, grant, result.docId, result.revision))
        fail('该请求对应的资料已变化或超出授权范围', 'MCP_CHANGED')
      return { ...result, replayed: true }
    }
    let tags = [...new Set(data.tags || [])]
    if (!grant.raw.all) {
      const allowed = grant.allowedTags as string[]
      if (!tags.length && allowed.length === 1) tags = allowed
      if (!tags.length || tags.some((tag) => !allowed.includes(tag)))
        fail('请从已授权的标签中选择至少一个', 'MCP_TAG')
    }
    const id = uid(),
      revision = uid()
    c.ingest({
      id,
      libraryId,
      title: data.title,
      text: data.text,
      sourceId: 'manual',
      revision,
      location: 'MCP · ' + grant.name,
      segments: data.text
        .split(/\r?\n/)
        .map((text, n) => ({ location: '第 ' + (n + 1) + ' 段', text }))
        .filter((p) => p.text.trim()),
    })
    if (tags.length) s.setTags(libraryId, id, tags)
    if (!eligible(s, grant, id, revision)) fail('新增资料超出授权范围', 'MCP_TAG')
    signal?.throwIfAborted()
    const result = { state: 'added', docId: id, revision }
    s.run('INSERT INTO kb_mcp_requests VALUES(?,?,?,?)', clientId, key, digest, JSON.stringify(result))
    s.touch(libraryId, 'knowledge_add', clientId + '/' + id)
    return result
  })
}
