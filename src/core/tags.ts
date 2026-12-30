import { z } from 'zod'
import { fail, type Row, type Store } from './store.ts'

import { normalized, presets, suggest } from '../shared/tag-suggestions.ts'
export { presets }
const docId = z.string().min(1).max(512)
const query = z.object({
  query: z.string().trim().max(256).default(''),
  docIds: z.array(docId).min(1).max(100).optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(50).default(20),
})
export function analyzeTags(s: Store, i: Row) {
  const l = i.libraryId
  const { docIds, offset, limit, query: titleQuery } = query.parse(i)
  s.paths.require('library', l)
  const where =
    "p.libraryId=? AND p.kind='doc' AND p.status='available' AND p.review=0" +
    (docIds ? ' AND p.id IN (SELECT value FROM json_each(?))' : '') +
    (titleQuery ? ' AND instr(lower(p.title),?)' : '')
  const args = docIds ? [l, JSON.stringify(docIds)] : [l]
  if (titleQuery) args.push(titleQuery.toLowerCase())
  const total = s.one('SELECT count(*) n FROM kb_items p WHERE ' + where, ...args)!.n
  const rows = s.all(
    'SELECT p.id,p.title,p.version,p.revision,v.file FROM kb_items p JOIN kb_versions v ON p.libraryId=v.libraryId AND p.id=v.id AND p.revision=v.revision WHERE ' +
      where +
      ' ORDER BY p.title, p.id LIMIT ? OFFSET ?',
    ...args,
    limit,
    offset,
  )
  const dictionary = new Map<string, string>()
  for (const r of s.all(
    'SELECT label,label canonical FROM kb_tags WHERE libraryId=? UNION ALL SELECT a.label,t.label FROM kb_alias a JOIN kb_tags t ON t.id=a.tag AND t.libraryId=a.libraryId WHERE a.libraryId=?',
    l,
    l,
  ))
    dictionary.set(normalized(r.label), r.canonical)
  const items = rows.map(({ id, title, revision, version, file }) => {
    const tags = s.marks(l, id).map((m) => m.label)
    const text = s.read(file)
    const body =
      text.length <= 16000
        ? text
        : text.slice(0, 8000) +
          '\n' +
          text.slice(Math.floor(text.length / 2) - 2000, Math.floor(text.length / 2) + 2000) +
          '\n' +
          text.slice(-4000)
    return { id, title, revision, version, tags, suggestions: suggest(title, body, tags, dictionary) }
  })
  return { presets, items, total }
}

const selection = z
  .array(
    z.object({
      id: docId,
      version: z.number().int().positive().optional(),
      revision: z.string().min(1),
      tags: z.array(z.string().trim().min(1).max(64)).min(1).max(128),
    }),
  )
  .min(1)
  .max(100)
export function applyTags(s: Store, i: Row) {
  const l = i.libraryId
  const items = selection.parse(i.items)
  let updated = 0
  return s.tx(() => {
    s.paths.require('library', l)
    for (const { id, revision, version, tags } of items) {
      const doc = s.row(l, id)
      if (
        doc.kind !== 'doc' ||
        doc.status !== 'available' ||
        doc.review ||
        doc.revision !== revision ||
        (version !== undefined && doc.version !== version)
      )
        fail('资料已变化，请重新同步分析后再采纳。', 'CONFLICT')
      const existing = new Set(s.marks(l, id).map((t) => normalized(t.label)))
      // A confirmed name must not silently resolve to a different scope if
      // a tag was renamed or merged while the preview was open.
      for (const tag of tags) {
        if (s.one('SELECT 1 FROM kb_alias WHERE libraryId=? AND label=?', l, tag))
          fail('标签已变化，请重新同步分析后再采纳。', 'CONFLICT')
      }
      const additions = tags.filter((tag) => {
        if (existing.has(normalized(tag))) return false
        existing.add(normalized(tag))
        return true
      })
      if (!additions.length) continue
      // Read the current manual labels at commit time. Upstream labels keep
      // their original ownership and may subsequently change on sync.
      const own = s
        .all(
          "SELECT t.label FROM kb_marks m JOIN kb_tags t ON m.tag=t.id AND m.libraryId=t.libraryId WHERE m.libraryId=? AND m.item=? AND m.origin='user'",
          l,
          id,
        )
        .map((t) => t.label)
      s.setTags(l, id, [...own, ...additions])
      s.run('UPDATE kb_items SET version=version+1 WHERE libraryId=? AND id=?', l, id)
      s.touch(l, 'tag.apply', id)
      updated++
    }
    return { updated }
  })
}
