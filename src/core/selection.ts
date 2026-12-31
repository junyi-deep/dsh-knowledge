import { z } from 'zod'
import { localRef } from '../search/managed.ts'
import { hash, fail, guard, required, type Row, type Store } from './store.ts'
import type { Catalog } from './catalog.ts'

export function initSelection(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_picker_recent(
      libraryId TEXT,kind TEXT,id TEXT,used INTEGER,PRIMARY KEY(libraryId,kind,id));
    CREATE TABLE IF NOT EXISTS kb_session_picks(
      session TEXT NOT NULL,libraryId TEXT NOT NULL,picks TEXT NOT NULL,PRIMARY KEY(session,libraryId),
      FOREIGN KEY(session,libraryId) REFERENCES kb_grants(session,libraryId) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_session_options(
      session TEXT PRIMARY KEY,version INTEGER NOT NULL,strict INTEGER NOT NULL DEFAULT 0,target TEXT);
    CREATE TRIGGER IF NOT EXISTS kb_forget_grant AFTER DELETE ON kb_grants
      BEGIN UPDATE kb_session_options SET version=version+1 WHERE session=OLD.session; END;`)
}
export function sessionOptions(s: Store, session: string) {
  return s.one('SELECT * FROM kb_session_options WHERE session=?', session) || { version: 0, strict: 0 }
}
export function bumpSession(s: Store, session: string) {
  s.run(
    `INSERT INTO kb_session_options(session,version) VALUES(?,1)
    ON CONFLICT(session) DO UPDATE SET version=version+1`,
    session,
  )
}
export function targets(s: Store, session: string) {
  // Whole-library sharing is dynamic. Even if the new file has no tags it
  // would immediately become visible to every such reader.
  const libraries = s.all(
    `SELECT l.id,l.name FROM kb_libraries l WHERE l.deleted=0
    AND NOT EXISTS(SELECT 1 FROM kb_session_scope a WHERE a.session<>? AND a.libraryId=l.id AND json_extract(a.scope,'$.all'))
    AND NOT EXISTS(SELECT 1 FROM kb_session_picks a,json_each(a.picks) p WHERE a.session<>? AND a.libraryId=l.id AND json_extract(p.value,'$.kind')='library' AND json_extract(p.value,'$.added'))
    AND NOT EXISTS(SELECT 1 FROM kb_client_scope a JOIN kb_clients c ON c.id=a.clientId WHERE c.libraryId=l.id AND c.expires IS NULL AND json_extract(a.scope,'$.all'))
    AND NOT EXISTS(SELECT 1 FROM kb_xerj x WHERE x.libraryId=l.id AND x.enabled=1 AND x.includeRaw AND coalesce(x.credentialRef,'')<>?)
    AND NOT EXISTS(SELECT 1 FROM kb_media_policy m WHERE m.l=l.id AND m.source='manual' AND json_extract(m.config,'$.autoVision') AND json_extract(m.config,'$.vision')<>'off')
    ORDER BY l.name`,
    session,
    session,
    localRef,
  )
  const target =
    sessionOptions(s, session).target ||
    s.one("SELECT libraryId FROM kb_picker_recent WHERE kind='target' ORDER BY used DESC LIMIT 1")?.libraryId
  const chosen =
    libraries.find((r) => r.id === target) ||
    (libraries.length === 1 ? libraries[0] : libraries.find((r) => r.name === '个人资料'))
  return { libraries, target: chosen?.id }
}

export function uploadTarget(c: Catalog, i: Row) {
  const s = c.s,
    session = required(i.sessionId, 256)
  guard(sessionOptions(s, session), i)
  const { libraries, target } = targets(s, session)
  const id = i.libraryId || target
  if (id) {
    const library = libraries.find((r) => r.id === id)
    if (!library) fail('资料库的共享或处理设置已变更，请重新选择私有库')
    if (i.explicit) {
      s.run('INSERT OR IGNORE INTO kb_session_options(session,version) VALUES(?,0)', session)
      s.run("DELETE FROM kb_picker_recent WHERE kind='target'")
      s.run("INSERT INTO kb_picker_recent VALUES(?,'target',?,?)", id, id, Date.now())
      s.run('UPDATE kb_session_options SET target=? WHERE session=?', id, session)
    }
    return library
  }
  if (libraries.length) fail('请选择保存资料的知识库')
  let name = '个人资料',
    n = 2
  while (s.one('SELECT 1 FROM kb_libraries WHERE name=?', name)) name = '个人资料 ' + n++
  return c.tax('library.create', { name })
}

const idSchema = z.string().min(1).max(512)
const choice = z.strictObject({
  id: idSchema,
  kind: z.enum(['doc', 'project', 'source', 'library']),
  sourceId: idSchema.optional(),
  sourceRevision: z.number().int().optional(),
  revision: idSchema,
  code: z.boolean().default(false),
})
export type Picked = z.infer<typeof choice> & { added: boolean; focus: boolean }
type Item = z.infer<typeof choice>
export function picksFilter(alias: string, picks: Picked[]) {
  const terms: string[] = [],
    args: string[] = []
  for (const code of [false, true]) {
    const group = picks.filter((p) => p.code === code)
    if (!group.length) continue
    const conditions: string[] = []
    if (group.some((p) => p.kind === 'library')) conditions.push('1')
    else {
      for (const kind of ['doc', 'source', 'project'] as const) {
        const selected = group.filter((p) => p.kind === kind)
        if (!selected.length) continue
        if (kind === 'doc') {
          conditions.push(
            `(${alias}.id,${alias}.sourceId) IN (SELECT json_extract(value,'$.id'),json_extract(value,'$.sourceId') FROM json_each(?))`,
          )
          args.push(JSON.stringify(selected))
        } else if (kind === 'source') {
          conditions.push(`${alias}.sourceId IN (SELECT value FROM json_each(?))`)
          args.push(JSON.stringify(selected.map((p) => p.id)))
        } else {
          conditions.push(
            `EXISTS(SELECT 1 FROM kb_projects pr WHERE pr.libraryId=${alias}.libraryId AND pr.id=${alias}.id AND pr.sourceId=${alias}.sourceId AND pr.projectId IN (SELECT value FROM json_each(?)))`,
          )
          args.push(JSON.stringify(selected.map((p) => p.id)))
        }
      }
    }
    const allowed = code
      ? '1'
      : `NOT EXISTS(SELECT 1 FROM kb_code_files cf WHERE cf.libraryId=${alias}.libraryId AND cf.id=${alias}.id)`
    terms.push('(' + allowed + ' AND (' + conditions.join(' OR ') + '))')
  }
  const live = `(${alias}.sourceId='manual' OR EXISTS(SELECT 1 FROM sync_sources src WHERE src.libraryId=${alias}.libraryId AND src.id=${alias}.sourceId AND src.deleted=0))`
  return { sql: terms.length ? '(' + live + ' AND (' + terms.join(' OR ') + '))' : '0', args }
}
const title = "CASE WHEN a.kind IN ('local','git') THEN coalesce(d.key,p.title) ELSE p.title END"
const joinSource = ` LEFT JOIN sync_sources a ON a.libraryId=p.libraryId AND a.id=p.sourceId AND a.deleted=0
  LEFT JOIN sync_docs d ON d.id=p.id AND d.sourceId=p.sourceId `
const projectTitle = "CASE WHEN pr.root='.' THEN a.name ELSE a.name||' · '||pr.root END"
function detail(s: Store, l: string, p: Item) {
  if (p.kind === 'library')
    return s.one('SELECT name,version revision FROM kb_libraries WHERE id=? AND deleted=0 AND id=?', l, p.id)
  if (p.kind === 'source')
    return s.one('SELECT name,revision FROM sync_sources WHERE libraryId=? AND deleted=0 AND id=?', l, p.id)
  if (p.kind === 'project')
    return s.one(
      `SELECT ${projectTitle} name,a.revision FROM kb_projects pr JOIN sync_sources a ON a.id=pr.sourceId AND a.libraryId=pr.libraryId AND a.deleted=0 WHERE pr.libraryId=? AND pr.projectId=? AND pr.sourceId=? LIMIT 1`,
      l,
      p.id,
      p.sourceId || '',
    )
  return s.one(
    `SELECT ${title} name,p.status,p.revision,p.review,p.kind,a.revision AS sourceRevision,
    EXISTS(SELECT 1 FROM kb_code_files c WHERE c.libraryId=p.libraryId AND c.id=p.id) code
    FROM kb_items p ${joinSource} WHERE p.libraryId=? AND p.id=? AND p.sourceId=? AND (p.sourceId='manual' OR a.id IS NOT NULL)`,
    l,
    p.id,
    p.sourceId || '',
  )
}
export function pickedDetails(s: Store, libraryId: string, picks: Picked[]) {
  return picks.map((p) => {
    const row = detail(s, libraryId, p)
    return {
      ...p,
      libraryId,
      name: row?.name || '已移除',
      status: row?.status || (row ? 'available' : 'deleted'),
      revision: String(row?.revision ?? p.revision),
      sourceRevision: row?.sourceRevision ?? undefined,
    }
  })
}

const edit = z.object({
  libraryId: idSchema,
  changes: z.array(
    z.object({
      item: choice,
      add: z.boolean(),
      focus: z.boolean().default(true),
    }),
  ),
})
// Only owners reach this operation. Never feed session choices into the MCP
// scope parser. Both grant and focus edits commit against a single session version.
export function recordSelection(
  s: Store,
  session: string,
  i: Row,
  covered: (l: string, p: Item, others: Picked[]) => boolean,
) {
  guard(sessionOptions(s, session), i)
  const changes = z
    .array(edit)
    .parse(i.groups || [{ libraryId: i.libraryId, changes: [{ item: i.item, add: true }] }])
  const all = new Map<string, Picked[]>(
    s
      .all('SELECT libraryId,picks FROM kb_session_picks WHERE session=?', session)
      .map((r) => [r.libraryId, JSON.parse(r.picks)]),
  )
  const before = new Map([...all].map(([l, items]) => [l, JSON.stringify(items)]))
  if (i.reset === true) for (const items of all.values()) for (const p of items) p.focus = false
  // Explicit additions see surviving grants. Existing focus-only picks
  // stay focus-only even if their covering grant is gone.
  for (const { libraryId: l, changes: items } of changes) {
    const picks = all.get(l)
    if (!picks) continue
    for (const { item, add } of items) {
      if (add) continue
      const index = picks.findIndex((p) => p.kind === item.kind && p.id === item.id)
      if (index >= 0) picks.splice(index, 1)
    }
  }
  for (const { libraryId: l, changes: items } of changes) {
    s.lib(l)
    const picks = all.get(l) || []
    for (const { item: p, add, focus } of items) {
      const index = picks.findIndex((x) => x.kind === p.kind && x.id === p.id)
      if (!add) continue
      if (index >= 0 && picks[index].code === p.code) {
        picks[index].focus = focus
        continue
      }
      const row = detail(s, l, p)
      if (
        !row ||
        String(row.revision) !== p.revision ||
        (p.kind === 'doc' &&
          ((p.sourceId !== 'manual' && row.sourceRevision !== p.sourceRevision) ||
            row.kind !== 'doc' ||
            row.review ||
            !!row.code !== p.code ||
            !['available', 'error'].includes(row.status)))
      )
        fail('资料已变化，请重新选择')
      if (index >= 0) picks.splice(index, 1)
      picks.push({ ...p, added: !covered(l, p, picks), focus })
      s.run('INSERT OR REPLACE INTO kb_picker_recent VALUES(?,?,?,?)', l, p.kind, p.id, Date.now())
    }
    all.set(l, picks)
  }
  if (i.clear === true) {
    for (const { libraryId } of s.all('SELECT libraryId FROM kb_grants WHERE session=?', session))
      all.set(libraryId, [])
    s.run('DELETE FROM kb_session_scope WHERE session=?', session)
    s.run('DELETE FROM kb_session_retrieval WHERE session=?', session)
  }
  for (const [l, picks] of all) {
    if (JSON.stringify(picks) === before.get(l) && !i.clear) continue
    s.run(
      `INSERT INTO kb_grants VALUES(?,?,'off',1) ON CONFLICT(session,libraryId) DO UPDATE SET version=version+1`,
      session,
      l,
    )
    if (!picks.length) s.run('DELETE FROM kb_session_picks WHERE session=? AND libraryId=?', session, l)
    else s.run('INSERT OR REPLACE INTO kb_session_picks VALUES(?,?,?)', session, l, JSON.stringify(picks))
    s.touch(l, 'grant.selection', session)
  }
  s.run(
    "DELETE FROM kb_picker_recent WHERE rowid IN (SELECT rowid FROM kb_picker_recent WHERE kind<>'target' ORDER BY used DESC LIMIT -1 OFFSET 50)",
  )
  bumpSession(s, session)
  if (typeof i.strict === 'boolean' || i.clear === true)
    s.run(
      'UPDATE kb_session_options SET strict=? WHERE session=?',
      Number(i.strict === true && !i.clear),
      session,
    )
}
export function recentChoice(kind: string, id: string) {
  return `(SELECT used FROM kb_picker_recent h WHERE h.libraryId=l.id AND h.kind='${kind}' AND h.id=${id}) AS recent`
}
export function documentChoices(s: Store, i: Row) {
  const offset = Math.max(0, Math.trunc(Number(i.cursor) || 0))
  const term = String(i.query || '')
    .trim()
    .toLowerCase()
    .slice(0, 256)
  const project = i.kind === 'project'
  const where = project
    ? `FROM kb_projects pr JOIN kb_items p USING(libraryId,id,sourceId)
    JOIN kb_libraries l ON l.id=p.libraryId AND l.deleted=0
    JOIN sync_sources a ON a.libraryId=l.id AND a.id=p.sourceId AND a.deleted=0
    WHERE p.status='available' AND p.review=0 AND (instr(lower(pr.root),?) OR instr(lower(l.name),?) OR instr(lower(a.name),?))`
    : `FROM kb_items p JOIN kb_libraries l ON l.id=p.libraryId AND l.deleted=0 ${joinSource}
    WHERE p.kind='doc' AND p.review=0 AND p.status IN ('available','error')
      AND (p.sourceId='manual' OR a.id IS NOT NULL)
      AND (instr(lower(${title}),?) OR instr(lower(l.name),?) OR instr(lower(a.name),?))`
  const args = [term, term, term]
  const total = s.one(
    'SELECT ' + (project ? 'count(DISTINCT pr.projectId)' : 'count(*)') + ' n ' + where,
    ...args,
  )!.n
  const items = project
    ? s.all(
        `SELECT pr.projectId id,'project' kind,p.libraryId,${projectTitle} name,p.sourceId,a.revision,
    l.name libraryName,${recentChoice('project', 'pr.projectId')},count(*) count,1 code ${where} GROUP BY pr.projectId ORDER BY recent DESC,l.name,name,pr.projectId LIMIT 25 OFFSET ?`,
        ...args,
        offset,
      )
    : s.all(
        `SELECT p.id,'doc' kind,p.libraryId,${title} name,p.sourceId,p.revision,p.status,a.revision sourceRevision,
    l.name libraryName,${recentChoice('doc', 'p.id')},a.name source,EXISTS(SELECT 1 FROM kb_code_files c WHERE c.libraryId=l.id AND c.id=p.id) code
    ${where} ORDER BY recent DESC,p.updated DESC,p.libraryId,p.id LIMIT 25 OFFSET ?`,
        ...args,
        offset,
      )
  return { items, total, nextCursor: offset + 25 < total ? String(offset + 25) : undefined }
}

// Replacing the upstream location or branch must not transfer a single-file
// exception to the new material. A rename or schedule edit keeps its identity.
export function forgetReplacedSource(s: Store, l: string, id: string) {
  // Remove direct grants as well as picks. Whole-library and tag scopes
  // continue to follow their own rules. Never promote a narrowed manager.
  const narrow = (serialized: string) => {
    const scope = JSON.parse(serialized)
    const sources: string[] = scope.sourceIds || []
    const docs: string[] = scope.docIds || []
    const sourceIds = sources.filter((source) => source !== id)
    const docIds = docs.filter(
      (doc) => !s.one('SELECT 1 FROM kb_items WHERE libraryId=? AND sourceId=? AND id=?', l, id, doc),
    )
    if (sourceIds.length === sources.length && docIds.length === docs.length) return
    return JSON.stringify({ ...scope, sourceIds, docIds, schema: undefined })
  }
  for (const row of s.all('SELECT * FROM kb_session_scope WHERE libraryId=?', l)) {
    const scope = narrow(row.scope)
    if (!scope) continue
    s.run('UPDATE kb_session_scope SET scope=? WHERE libraryId=? AND session=?', scope, l, row.session)
    s.run('UPDATE kb_grants SET version=version+1 WHERE libraryId=? AND session=?', l, row.session)
    bumpSession(s, row.session)
  }
  for (const row of s.all(
    'SELECT a.clientId,a.scope FROM kb_client_scope a JOIN kb_clients c ON a.clientId=c.id WHERE c.libraryId=? AND a.scope IS NOT NULL',
    l,
  )) {
    const scope = narrow(row.scope)
    if (scope) s.run('UPDATE kb_client_scope SET scope=? WHERE clientId=?', scope, row.clientId)
  }
  for (const row of s.all('SELECT * FROM kb_session_picks WHERE libraryId=?', l)) {
    const picks: Picked[] = JSON.parse(row.picks)
    const keep = picks.filter((p) => (p.kind === 'source' ? p.id !== id : p.sourceId !== id))
    if (keep.length === picks.length) continue
    if (keep.length)
      s.run(
        'UPDATE kb_session_picks SET picks=? WHERE libraryId=? AND session=?',
        JSON.stringify(keep),
        l,
        row.session,
      )
    else s.run('DELETE FROM kb_session_picks WHERE libraryId=? AND session=?', l, row.session)
    s.run('UPDATE kb_grants SET version=version+1 WHERE libraryId=? AND session=?', l, row.session)
    bumpSession(s, row.session)
  }
}

// No readers are added during intake. A dynamic whole-library grant or an
// existing external index can nevertheless receive newly collected content.
export function intakeExposure(s: Store, l: string) {
  const readers = s.all(
    `SELECT '会话' kind, session id, json_extract(scope,'$.includeCode') code FROM kb_session_scope
    WHERE libraryId=? AND json_extract(scope,'$.all')
    UNION SELECT '会话', session,json_extract(p.value,'$.code') FROM kb_session_picks a,json_each(a.picks) p
    WHERE libraryId=? AND json_extract(p.value,'$.kind')='library' AND json_extract(p.value,'$.added')
    UNION SELECT '连接', c.id,json_extract(a.scope,'$.includeCode') FROM kb_client_scope a JOIN kb_clients c ON c.id=a.clientId
    WHERE c.libraryId=? AND c.expires IS NULL AND json_extract(a.scope,'$.all') ORDER BY 1,2,3`,
    l,
    l,
    l,
  )
  const external = s.one(
    "SELECT url FROM kb_xerj WHERE libraryId=? AND enabled AND includeRaw AND coalesce(credentialRef,'')<>?",
    l,
    localRef,
  )
  if (!readers.length && !external) return undefined
  const notice = [
    readers.length
      ? '已有整库授权的会话或连接可读取新增文档' + (readers.some((r) => r.code) ? '及获准的源码' : '') + '。'
      : '',
    external ? '本库会向 ' + external.url + ' 发送新增文档用于索引，不发送源码。' : '',
  ].join('')
  return { notice, signature: hash(JSON.stringify([readers, external])) }
}
