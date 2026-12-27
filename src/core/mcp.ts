import type { z } from 'zod'
import { managementInputs } from '../../bin/mcp-inputs.mjs'
import type { Catalog } from './catalog.ts'
import { fail, hash, uid, type Row } from './store.ts'

type Addition = z.infer<typeof managementInputs.add>
type Proposal = z.infer<typeof managementInputs.propose>

function publish(c: Catalog, libraryId: string, origin: string, input: Addition) {
  const { title, body, folderId, tags, source, links } = input
  const s = c.s
  s.folder(libraryId, folderId || '')
  const targets = new Set<string>()
  for (const { target } of links || []) {
    const page = s.row(libraryId, target)
    if (page.kind !== 'page' || page.status !== 'available' || page.review || targets.has(target))
      fail('请使用不同的本库知识页', 'MCP_LINK')
    targets.add(target)
  }
  const refs = []
  if (source) {
    const quote = source.quote || Array.from(source.text).slice(0, 300).join('').trim()
    if (!source.text.includes(quote)) fail('引文与资料不匹配', 'MCP_QUOTE')
    const doc = uid(),
      sourceRev = uid()
    c.ingest({
      id: doc,
      libraryId,
      folderId,
      sourceId: 'manual',
      revision: sourceRev,
      location: origin,
      title: source.title,
      text: source.text,
      url: source.url,
    })
    refs.push({ doc, sourceRev, quote })
  }
  // Use the same publication pipeline as the panel to preserve the author,
  // Markdown history, citations, graph edges and both indexing queues.
  const draft = c.draft({ libraryId, title, body, folderId, refs, links }, origin)
  const decision = c.review('draft.decide', {
    libraryId,
    id: draft.id,
    expectedRevision: 1,
    state: 'approved',
  })
  if (!('pageId' in decision) || !decision.pageId) fail('知识页未发布')
  const { pageId } = decision
  if (tags?.length) s.setTags(libraryId, pageId, tags)
  const { version, revision } = s.row(libraryId, pageId)
  return { state: 'published', pageId, version, revision }
}

function propose(c: Catalog, libraryId: string, origin: string, input: Proposal) {
  const { pageId, baseVersion, body } = input
  const page = c.s.row(libraryId, pageId)
  if (page.kind !== 'page' || page.status !== 'available') fail('找不到知识页', 'NOT_FOUND')
  if (page.version !== baseVersion) fail('请读取最新版本', 'CONFLICT')
  const refs = c.s.refs(libraryId, pageId, page.revision)
  if (page.review || refs.some((r) => r.stale)) fail('页面引用待复核', 'MCP_STALE')
  const links = c.s.links(libraryId, pageId, page.revision)
  const draft = c.draft({ libraryId, pageId, baseVersion, body, refs, links }, origin)
  return { state: draft.state, draftId: draft.id, pageId, baseVersion }
}

// Invoked only after Catalog.agent has resolved this client's current DB grant.
export function manage(
  c: Catalog,
  clientId: string,
  grant: Row,
  op: string,
  input: Row,
  signal?: AbortSignal,
) {
  const { libraryId, name } = grant
  if (grant.access !== 'manage' || input.libraryId !== libraryId) fail('连接没有管理权限', 'FORBIDDEN')
  const { libraryId: _, ...args } = input
  signal?.throwIfAborted()
  if (op === 'knowledge_folders') {
    const params = managementInputs.folders.parse(args)
    const { items, nextCursor } = c.tax('folder.list', { libraryId, ...params })
    return {
      folders: items.map(({ id, name, path, parentId }: Row) => ({ id, name, path, parentId })),
      nextCursor,
    }
  }
  if (op !== 'knowledge_add' && op !== 'knowledge_propose') fail('方法不可用', 'FORBIDDEN')
  const addition = op === 'knowledge_add' ? managementInputs.add.parse(args) : undefined
  const proposal = addition ? undefined : managementInputs.propose.parse(args)
  const data = addition || proposal!
  const { requestId, ...fields } = data
  const digest = hash(JSON.stringify([op, fields]))
  const key = requestId ? 'key:' + requestId : 'auto:' + digest
  const s = c.s
  const origin = 'MCP · ' + name
  return s.tx(() => {
    const previous = s.one(
      'SELECT digest,result FROM kb_mcp_requests WHERE clientId=? AND requestId=?',
      clientId,
      key,
    )
    if (previous) {
      if (previous.digest !== digest) fail('同一标识不能重复用于不同请求', 'MCP_REPLAY')
      return { ...JSON.parse(previous.result), replayed: true }
    }
    const result = addition
      ? publish(c, libraryId, origin, addition)
      : propose(c, libraryId, origin, proposal!)
    signal?.throwIfAborted()
    if (!c.grants({ clientId }).some((g) => g.libraryId === libraryId && g.access === 'manage'))
      fail('连接已失效', 'REVOKED')
    s.run('INSERT INTO kb_mcp_requests VALUES(?,?,?,?)', clientId, key, digest, JSON.stringify(result))
    s.touch(libraryId, op, clientId + '/' + result.pageId)
    return result
  })
}
