import type { Catalog } from './catalog.ts'
import type { Item } from '../sync/types.ts'
import { fail, required, uid, type Row } from './store.ts'
import { grantCall, actorGrants, eligible } from './grants.ts'
import { lifecycle, manage, reinclude, trash } from './lifecycle.ts'
import { editable, rememberPrevious } from './imports.ts'
import { intakeExposure } from './selection.ts'

export function citationAction(catalog: Catalog, op: string, i: Row) {
  const s = catalog.s,
    l = i.libraryId
  const ref = grantCall(s, 'grant.citation', i)
  const g = actorGrants(s, { sessionId: i.sessionId }).find((row) => row.libraryId === l)
  if (!g?.raw || ref.id !== i.docId) fail('引用已变化或授权失效')
  if (op === 'citation.choices') {
    const page = catalog.browse({
      libraryId: l,
      onlyAvailable: true,
      verified: true,
      scope: g.raw,
      query: i.query,
      limit: 20,
      cursor: i.cursor,
    })
    return {
      nextCursor: page.nextCursor,
      items: page.items.map(({ id, title, source, version }) => ({ id, title, source, version })),
    }
  }
  if (i.replacement && !eligible(s, g, i.replacement)) fail('新版不可用，请重新选择')
  return manage(catalog, { ...i, id: ref.id })
}

export function documentBatch(catalog: Catalog, i: Row, resume: (sourceId: string) => void) {
  const s = catalog.s,
    l = i.libraryId
  if (!Array.isArray(i.rows) || i.rows.length > 100 || !i.rows.length) fail('请先选择资料')
  const sources = new Set<string>()
  const label = i.tag && required(i.tag, 64)
  const tag =
    label &&
    (s.one(
      'SELECT t.label FROM kb_alias a JOIN kb_tags t ON t.libraryId=a.libraryId AND t.id=a.tag WHERE a.libraryId=? AND a.label=?',
      l,
      label,
    )?.label ??
      label)
  const results = i.rows.map(({ id, version, expectedUse }: Row) => {
    const ref = { libraryId: l, id, expectedRevision: version }
    return s.attempt({ id }, () => {
      if (expectedUse !== undefined && lifecycle(s, l, id).used !== expectedUse)
        fail('使用时间已变化，请重新选择资料')
      if (tag) {
        const existing = s
          .all(
            "SELECT DISTINCT t.label FROM kb_tags t JOIN kb_marks m ON t.libraryId=m.libraryId AND t.id=m.tag JOIN kb_items p ON p.libraryId=m.libraryId AND p.id=m.item WHERE m.libraryId=? AND item=? AND (m.origin='user' OR p.sourceId='manual')",
            l,
            id,
          )
          .map((t) => t.label)
        const tags = i.untag ? existing.filter((label) => label !== tag) : [...new Set([...existing, tag])]
        return catalog.tax('item.change', { ...ref, tags })
      }
      if (i.undo || i.reinclude) {
        const p = s.row(l, id)
        if (i.undo && p.status === 'deleted') return trash(catalog, 'trash.restore', ref)
        sources.add(reinclude(catalog, ref).sourceId)
        return { id }
      }
      return manage(catalog, {
        ...ref,
        remove: i.remove === true,
        archived: i.archived,
        expires: i.expires,
      })
    })
  })
  for (const sourceId of sources) resume(sourceId)
  return results
}

export function copyText(catalog: Catalog, i: Row) {
  const s = catalog.s,
    l = i.libraryId
  const p = s.row(l, i.id)
  if (
    p.version !== i.expectedRevision ||
    s.one('SELECT 1 FROM kb_code_files WHERE libraryId=? AND id=?', l, p.id) ||
    !['available', 'archived', 'expired', 'replaced'].includes(p.status) ||
    p.review
  )
    fail('不能独立保存，请核对原文')
  const v = s.version(l, p.id, p.revision)
  if (!v.text) fail('没有可保留的正文')
  const id = uid()
  catalog.ingest({
    libraryId: l,
    id,
    sourceId: 'manual',
    title: p.title + ' · 独立副本',
    text: v.text,
    revision: uid(),
    segments: v.segments as Item['segments'],
    location: '独立保存正文 · ' + p.title,
  })
  s.run(
    `UPDATE kb_lifecycle SET (archived,expires)=(SELECT archived,expires FROM kb_lifecycle WHERE libraryId=? AND id=?) WHERE libraryId=? AND id=?`,
    l,
    p.id,
    l,
    id,
  )
  if (p.status !== 'available') manage(catalog, { libraryId: l, id, expectedRevision: 1, archived: true })
  return { id }
}

export function firstText(catalog: Catalog, i: Row) {
  const s = catalog.s
  // Commit the default library and the first pasted document together.
  // A concurrently created library may already have readers. Never infer
  // that it is the user's intended destination.
  if (s.one('SELECT 1 FROM kb_libraries WHERE deleted=0 LIMIT 1')) fail('已有知识库，请选择目标库后再添加。')
  const title = required(i.title, 256)
  const text = required(i.text, 2000000)
  const libraryId = catalog.publishLibrary(catalog.reserveLibrary().id).id
  const doc: Row = saveText(catalog, 'doc.add', { libraryId, title, text })
  return { libraryId, id: doc.id }
}

export function saveText(catalog: Catalog, op: 'doc.add' | 'doc.update', i: Row) {
  const s = catalog.s,
    l = i.libraryId
  const text = required(i.text, 2000000)
  if (op === 'doc.add') {
    const exposure = intakeExposure(s, l)
    if (exposure && exposure.signature !== i.signature) return { exposure }
  }
  const previous = op === 'doc.update' ? editable(s, l, i) : undefined
  if (previous) {
    if (previous.path) fail('请更新托管原件')
    rememberPrevious(s, previous)
  }
  const id = previous?.id || uid()
  catalog.ingest({
    libraryId: l,
    id,
    title: required(i.title, 256),
    text,
    revision: uid(),
    sourceId: 'manual',
    segments: text
      .split(/\r?\n/)
      .map((text, n) => ({ location: '第 ' + (n + 1) + ' 段', text }))
      .filter((x) => x.text.trim()),
    location: '手动录入',
    tags: i.tags,
  })
  return { id }
}
