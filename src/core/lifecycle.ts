import { discardNow, trashRetention, undoWindow, unknownRemoval } from '../shared/retention.ts'
import { originalKey } from './reclaim.ts'
import { basename } from 'node:path'
import { lstatSync } from 'node:fs'
import { hashData } from './store.ts'
import type { Catalog } from './catalog.ts'
import { type Store, type Row, guard, fail } from './store.ts'

// Keep extraction results independent of manual decisions. All retrieval
// paths already require kb_items.status='available', including stale indexes.
export function initLifecycle(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_candidates(libraryId TEXT,id TEXT,hash TEXT,format TEXT,size INTEGER,external TEXT,info TEXT,PRIMARY KEY(libraryId,id));
    CREATE INDEX IF NOT EXISTS kb_candidate_refs ON kb_candidates(libraryId,hash,format);
    CREATE TABLE IF NOT EXISTS kb_rollback(libraryId TEXT,id TEXT,revision TEXT,hash TEXT,format TEXT,size INTEGER,PRIMARY KEY(libraryId,id));
    CREATE TABLE IF NOT EXISTS kb_removed_sources(id TEXT PRIMARY KEY, libraryId TEXT, name TEXT, enabled INTEGER, removed INTEGER);
    CREATE TABLE IF NOT EXISTS kb_removed_libraries(libraryId TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE IF NOT EXISTS kb_lifecycle(
      libraryId TEXT,id TEXT,ownership TEXT,base TEXT,archived INTEGER DEFAULT 0,
      expires INTEGER DEFAULT 0,replacement TEXT DEFAULT '',removed INTEGER DEFAULT 0,
      used INTEGER DEFAULT 0,size INTEGER DEFAULT 0,digest TEXT DEFAULT '',format TEXT DEFAULT '',
      PRIMARY KEY(libraryId,id));
    CREATE INDEX IF NOT EXISTS kb_deadlines ON kb_lifecycle(expires) WHERE expires>0;
    CREATE INDEX IF NOT EXISTS kb_validity_counts ON kb_lifecycle(libraryId,expires,base,id)
      WHERE base='expired' OR expires>0;
    CREATE INDEX IF NOT EXISTS kb_digest ON kb_lifecycle(libraryId,digest);
    CREATE INDEX IF NOT EXISTS kb_title ON kb_items(libraryId,title);
    CREATE INDEX IF NOT EXISTS kb_browse ON kb_items(libraryId,updated DESC,id DESC);
    INSERT OR IGNORE INTO kb_lifecycle(libraryId,id,ownership,base)
      SELECT p.libraryId,p.id,CASE WHEN src.kind IN ('local','git') OR
        (src.kind='wiki' AND json_extract(src.config,'$.mode')='full') THEN 'synced' ELSE 'managed' END,
        p.status FROM kb_items p LEFT JOIN sync_sources src ON src.libraryId=p.libraryId AND src.id=p.sourceId
        WHERE p.kind='doc';
    UPDATE kb_items SET status='deleted' WHERE kind='doc' AND status<>'deleted'
      AND libraryId IN (SELECT id FROM kb_libraries WHERE deleted=1);
  `)
}

export function lifecycle(s: Store, library: string, id: string): Row {
  return s.one('SELECT * FROM kb_lifecycle WHERE libraryId=? AND id=?', library, id) || fail('资料归属待核对')
}

export function recordUse(s: Store, library: string, id: string) {
  const used = Date.now()
  s.run('UPDATE kb_lifecycle SET used=? WHERE libraryId=? AND id=?', used, library, id)
  return used
}

export function visibility(record: Row) {
  if (record.base === 'deleted' || record.base === 'missing') return record.base
  if (record.archived) return 'archived'
  if (record.replacement) return 'replaced'
  if (record.expires && record.expires <= Date.now()) return 'expired'
  return record.base
}

export function recordStatus(s: Store, library: string, id: string, source: string, base: string) {
  s.run(
    `INSERT INTO kb_lifecycle(libraryId,id,ownership,base)
    VALUES(?,?,CASE WHEN EXISTS(SELECT 1 FROM sync_sources WHERE libraryId=? AND id=? AND
      (kind IN ('local','git') OR (kind='wiki' AND json_extract(config,'$.mode')='full')))
      THEN 'synced' ELSE 'managed' END,?)
    ON CONFLICT(libraryId,id) DO UPDATE SET base=excluded.base,removed=0`,
    library,
    id,
    library,
    source,
    base,
  )
  return visibility(lifecycle(s, library, id))
}

export function publish(c: Catalog, p: Row, status: string) {
  const { libraryId: l, id, revision } = p,
    s = c.s
  s.run('UPDATE kb_items SET status=?,version=version+1 WHERE libraryId=? AND id=?', status, l, id)
  s.index.enqueue(l, id)
  if (s.one('SELECT 1 FROM kb_code_files WHERE libraryId=? AND id=?', l, id)) {
    c.enqueueCode(l, id, revision, status !== 'available')
    c.graph?.wake()
  } else {
    c.engine.enqueue({ libraryId: l, id, revision, kind: 'doc', deleted: status !== 'available' })
    c.map?.wake()
  }
  s.touch(l, 'item.' + status, id)
}

export function manage(c: Catalog, input: Row) {
  const s = c.s,
    { libraryId: l, id } = input,
    p = s.row(l, id)
  guard(p, input)
  if (p.kind !== 'doc' || ['deleted', 'excluded'].includes(p.status)) fail('原文已移除')
  if (input.remove) {
    const { ownership } = lifecycle(s, l, id)
    if (ownership === 'managed') {
      removeDocument(c, p)
      s.run("UPDATE sync_docs SET status='deleted' WHERE sourceId=? AND id=?", p.sourceId, p.id)
    } else exclude(c, p)
    return { id, ownership, version: p.version + 1 }
  }
  if (input.expires != null) {
    if (!Number.isSafeInteger(input.expires) || input.expires < 0 || input.expires > 8640000000000000)
      fail('请检查有效期')
    s.run('UPDATE kb_lifecycle SET expires=? WHERE libraryId=? AND id=?', input.expires, l, id)
  } else if (typeof input.replacement === 'string') {
    if (input.replacement) {
      const next = s.row(l, input.replacement)
      if (
        next.id === id ||
        next.kind !== 'doc' ||
        next.status !== 'available' ||
        next.review ||
        next.version !== input.revision
      )
        fail('新版不可用或已更新，请重新选择')
      if (
        s.one(
          `WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT a.id FROM kb_lifecycle a JOIN chain ON a.replacement=chain.id WHERE a.libraryId=?) SELECT 1 FROM chain WHERE id=?`,
          id,
          l,
          next.id,
        )
      )
        fail('替代关系不能循环')
    }
    s.run('UPDATE kb_lifecycle SET replacement=? WHERE libraryId=? AND id=?', input.replacement, l, id)
  } else if (typeof input.archived === 'boolean')
    s.run('UPDATE kb_lifecycle SET archived=? WHERE libraryId=? AND id=?', Number(input.archived), l, id)
  else fail('请选择资料操作')
  publish(c, p, visibility(lifecycle(s, l, id)))
  return { id }
}

export function expireDue(c: Catalog) {
  const s = c.s
  const rows = s.all(
    `SELECT p.* FROM kb_lifecycle a JOIN kb_items p USING(libraryId,id)
    WHERE a.expires>0 AND a.expires<=? AND p.status IN ('available','error')`,
    Date.now(),
  )
  if (rows.length)
    s.tx(() => {
      for (const p of rows) publish(c, p, 'expired')
    })
}

export function filterLifecycle(filter: Row, where: string[], args: any[]) {
  const now = Date.now(),
    day = 86400000
  if (filter.validity === 'soon') {
    where.push("a.base<>'expired' AND a.expires>? AND a.expires<=?")
    args.push(now, now + 30 * day)
  } else if (filter.validity === 'expired') {
    where.push("(a.base='expired' OR (a.expires>0 AND a.expires<=?))")
    args.push(now)
  } else if (filter.validity === 'replaced') where.push("a.replacement<>''")
  else if (filter.validity === 'current') where.push("p.status='available'")
  if (filter.archive) where.push('a.archived=1')
  if (filter.format) {
    where.push('a.format=?')
    args.push(filter.format.toLowerCase().replace(/^\./, ''))
  }
  if (filter.minMB) {
    where.push('a.size>=?')
    args.push(filter.minMB * 1048576)
  }
  if (filter.ownership) {
    where.push('a.ownership=?')
    args.push(filter.ownership)
  }
  if (filter.updatedSince) {
    where.push('p.updated>=?')
    args.push(filter.updatedSince)
  }
  if (filter.unused) where.push('a.used=0')
  if (filter.usedBefore) {
    where.push('a.used>0 AND a.used<?')
    args.push(filter.usedBefore)
  }
  if (filter.expiresBefore) {
    where.push('a.expires>0 AND a.expires<=?')
    args.push(filter.expiresBefore)
  }
  if (filter.offline)
    where.push(`(p.status='missing' OR EXISTS(SELECT 1 FROM sync_sources src
    JOIN sync_runs run ON src.latestId=run.id WHERE src.id=p.sourceId AND run.status IN ('failed','waiting')))`)
  if (filter.duplicate)
    where.push(`a.digest<>'' AND EXISTS(SELECT 1 FROM kb_lifecycle b JOIN kb_items q USING(libraryId,id)
    WHERE b.libraryId=a.libraryId AND b.digest=a.digest AND b.id<>p.id AND q.status NOT IN ('excluded','deleted'))`)
  if (filter.conflict)
    where.push(`EXISTS(SELECT 1 FROM kb_items q JOIN kb_lifecycle b USING(libraryId,id)
    WHERE q.libraryId=p.libraryId AND q.title=p.title AND a.digest<>'' AND b.digest<>'' AND b.digest<>a.digest AND q.status NOT IN ('excluded','deleted'))`)
}

export function removeDocument(c: Catalog, p: Row, removed = Date.now()) {
  const s = c.s,
    { libraryId: l, id } = p
  s.run('UPDATE kb_lifecycle SET removed=? WHERE libraryId=? AND id=?', removed, l, id)
  // Prevent a completion that races removal and subsequent restoration.
  s.run("DELETE FROM kb_media_jobs WHERE l=? AND doc=? AND state<>'done'", l, id)
  publish(c, p, 'deleted')
}

export function removeLibrary(c: Catalog, lib: Row) {
  const s = c.s
  s.run('DELETE FROM kb_model_access WHERE libraryId=?', lib.id)
  s.run('DELETE FROM kb_removed_sources WHERE libraryId=?', lib.id)
  s.run(
    `UPDATE kb_media_policy SET config=json_set(config,'$.autoVision',json('false')),version=version+1 WHERE l=? AND json_extract(config,'$.autoVision')`,
    lib.id,
  )
  s.run(
    `UPDATE kb_retrieval SET settings=json_set(settings,'$.rerank',json('false')),version=version+1 WHERE libraryId=?`,
    lib.id,
  )
  s.run('INSERT OR REPLACE INTO kb_removed_libraries VALUES(?,?)', lib.id, lib.name)
  for (const p of s.all(
    "SELECT * FROM kb_items WHERE libraryId=? AND kind='doc' AND status<>'deleted'",
    lib.id,
  )) {
    removeDocument(c, p, lifecycle(s, lib.id, p.id).ownership === 'managed' ? Date.now() : discardNow)
  }
}

export function trash(c: Catalog, op: string, i: Row) {
  const s = c.s
  const from = `FROM kb_lifecycle a JOIN kb_items p USING(libraryId,id) JOIN kb_libraries b ON b.id=a.libraryId
    LEFT JOIN kb_removed_libraries old ON old.libraryId=b.id
    WHERE a.ownership='managed' AND p.status='deleted' AND (a.removed=${unknownRemoval} OR a.removed>?)
    AND EXISTS(SELECT 1 FROM kb_versions v WHERE v.libraryId=p.libraryId AND v.id=p.id AND v.revision=p.revision)`
  const cutoff = Date.now() - trashRetention
  if (op === 'trash.list') {
    const filter = i.original ? ' AND p.libraryId=?' : ''
    if (i.selection) {
      // One SQLite statement fixes the entire batch before confirmation.
      // Only the single-row confirmation needs descriptive fields.
      const items = s.all(
        `SELECT p.libraryId,p.id,p.version ${from}${filter}`,
        cutoff,
        ...(i.original ? [i.original] : []),
      )
      if (!items.length) fail('回收站内容已变化，请重新核对')
      if (items.length === 1)
        Object.assign(
          items[0],
          s.one(
            `SELECT p.title,coalesce(old.name,b.name) libraryName
         ${from} AND p.libraryId=? AND p.id=? AND p.version=?`,
            cutoff,
            items[0].libraryId,
            items[0].id,
            items[0].version,
          ),
        )
      return { items, more: false }
    }
    const limit = 50
    const fields = ',p.title,coalesce(old.name,b.name) libraryName,b.deleted,a.removed,a.size'
    const order = i.order === 'asc' ? 'ASC' : 'DESC'
    const items = s.all(
      `SELECT p.id,p.version,p.libraryId${fields}
      ${from}${filter} AND instr(lower(p.title),?)>0 ORDER BY a.removed ${order},p.libraryId,p.id LIMIT ? OFFSET ?`,
      cutoff,
      ...(i.original ? [i.original] : []),
      String(i.query || '').toLowerCase(),
      limit + 1,
      Math.max(0, Math.trunc(Number(i.offset) || 0)),
    )
    const groups = s.all(
      `SELECT p.libraryId,coalesce(old.name,b.name) name,b.deleted,count(*) count
      ${from} GROUP BY p.libraryId ORDER BY b.deleted DESC,name,p.libraryId`,
      cutoff,
    )
    return { items: items.slice(0, limit), more: items.length > limit, groups }
  }
  if (op === 'trash.batch') {
    if (!Array.isArray(i.rows) || !i.rows.length || i.rows.length > 100) fail('请选择回收站资料')
    return s.tx(() =>
      i.rows.map(({ libraryId, id, version }: Row) => {
        return s.attempt({ libraryId, id }, () =>
          trash(c, i.purge ? 'trash.purge' : 'trash.restore', {
            libraryId,
            id,
            expectedRevision: version,
            confirmed: i.confirmed,
          }),
        )
      }),
    )
  }
  return s.tx(() => {
    const { libraryId: l, id } = i
    const p = s.one(
      `SELECT p.*,old.name AS previous,b.deleted ${from} AND p.libraryId=? AND p.id=?`,
      cutoff,
      l,
      id,
    )
    if (!p) fail('资料已恢复或已清理')
    guard(p, i)
    if (op === 'trash.purge') {
      if (i.confirmed !== true) fail('请确认永久删除资料')
      s.run('UPDATE kb_lifecycle SET removed=? WHERE libraryId=? AND id=?', discardNow, l, id)
      s.touch(l, op, id)
      return { id }
    }
    if (op !== 'trash.restore') fail('未知回收站操作')
    s.paths.require('library', l)
    s.version(l, id, p.revision)
    if (p.sourceId === 'manual' && p.path) {
      const file = s.one('SELECT hash FROM kb_imports WHERE libraryId=? AND id=?', l, id)
      if (!file || !originalKey(s, l, p.path) || file.hash !== hashData(p.path))
        fail('托管原件已更改，请核对存储位置')
    }
    if (p.deleted) {
      const base = String(p.previous || '恢复的资料')
      let name = base,
        n = 1
      while (s.one('SELECT 1 FROM kb_libraries WHERE name=?', name))
        name = base.slice(0, 47) + ' · 恢复 ' + n++
      // Never restart scripts, grants or external model calls on recovery.
      s.run('UPDATE kb_libraries SET deleted=0,name=?,model=0,version=version+1 WHERE id=?', name, l)
      s.run('DELETE FROM kb_removed_libraries WHERE libraryId=?', l)
      s.run('DELETE FROM kb_grants WHERE libraryId=?', l)
      s.run('DELETE FROM kb_clients WHERE libraryId=?', l)
    }
    const other = s.one(
      "SELECT 1 FROM kb_items WHERE libraryId=? AND title=? AND status NOT IN ('deleted','excluded')",
      l,
      p.title,
    )
    if (other)
      s.run(
        'UPDATE kb_items SET title=? WHERE libraryId=? AND id=?',
        p.title + ' · 恢复 ' + id.slice(0, 6),
        l,
        id,
      )
    s.run(
      `UPDATE kb_lifecycle SET removed=0,base=CASE WHEN base='deleted' THEN
      CASE WHEN ?='' THEN 'available' ELSE 'error' END ELSE base END WHERE libraryId=? AND id=?`,
      p.error,
      l,
      id,
    )
    if (
      p.sourceId !== 'manual' &&
      !s.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0', l, p.sourceId)
    ) {
      // Single-item restoration must not re-enable the removed source. Keep
      // the version's historical location and URL, detach the provider key.
      if (p.path) {
        if (!originalKey(s, l, p.path)) fail('托管原件位置异常')
        const [hash, format] = basename(p.path).split('.')
        if (hashData(p.path) !== hash) fail('托管原件已更改')
        s.run('INSERT INTO kb_imports VALUES(?,?,?,?,?)', l, id, hash, format, lstatSync(p.path).size)
      }
      s.run("UPDATE kb_items SET sourceId='manual' WHERE libraryId=? AND id=?", l, id)
      s.run('DELETE FROM sync_docs WHERE sourceId=? AND id=?', p.sourceId, id)
      p.sourceId = 'manual'
    } else if (p.sourceId !== 'manual') {
      s.run(
        'UPDATE sync_docs SET status=? WHERE sourceId=? AND id=?',
        lifecycle(s, l, id).base,
        p.sourceId,
        id,
      )
    }
    publish(c, p, visibility(lifecycle(s, l, id)))
    return { id, libraryId: l }
  })
}

export function exclude(c: Catalog, p: Row) {
  const s = c.s,
    { libraryId: l, id, sourceId } = p
  if (!s.run("UPDATE sync_docs SET status='deleted' WHERE sourceId=? AND id=?", sourceId, id).changes)
    fail('找不到对应来源')
  s.run('DELETE FROM kb_media_jobs WHERE l=? AND doc=?', l, id)
  publish(c, p, 'excluded')
}
export function exclusions(s: Store, l: string, sourceId: string) {
  return s.all(
    `SELECT d.id,d.key,d.identity FROM sync_docs d JOIN kb_items p ON p.id=d.id AND p.sourceId=d.sourceId
    JOIN kb_lifecycle a ON p.libraryId=a.libraryId AND p.id=a.id WHERE p.libraryId=? AND p.sourceId=?
    AND (p.status='excluded' OR (p.status='deleted' AND a.ownership='managed')) ORDER BY p.id`,
    l,
    sourceId,
  )
}
export function reinclude(c: Catalog, i: Row) {
  const { libraryId: l, id } = i,
    s = c.s,
    p = s.row(l, id)
  guard(p, i)
  if (p.status !== 'excluded') fail('资料已重新收录')
  const src = s.one('SELECT * FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0', l, p.sourceId)
  if (!src) fail('知识源已移除')
  // The excluded version stays inaccessible until a scan of the current
  // source actually finds and validates the requested original.
  s.run(
    `INSERT INTO sync_reinclude(sourceId,id,version,message) VALUES(?,?,?,'等待核对原件')
    ON CONFLICT(sourceId,id) DO UPDATE SET version=excluded.version,message=excluded.message`,
    src.id,
    id,
    p.version,
  )
  s.touch(l, 'item.reinclude', id)
  return { sourceId: src.id, enabled: src.enabled }
}

export function removeSource(c: Catalog, l: string, source: string) {
  const s = c.s,
    now = Date.now()
  s.run(
    'INSERT INTO kb_removed_sources SELECT id,libraryId,name,enabled,? FROM sync_sources WHERE libraryId=? AND id=?',
    now,
    l,
    source,
  )
  // Keep the schedules, but require a fresh execution proof and explicit
  // schedule consent before the runner can see this script again.
  s.run(
    "UPDATE sync_sources SET proof='',reconnect=coalesce(reconnect,enabled) WHERE id=? AND kind='wiki'",
    source,
  )
  s.run(
    `UPDATE kb_media_policy SET config=json_set(config,'$.autoVision',json('false')),version=version+1
    WHERE l=? AND source=? AND json_extract(config,'$.autoVision')=1`,
    l,
    source,
  )
  for (const p of s.all(
    "SELECT * FROM kb_items WHERE libraryId=? AND sourceId=? AND status NOT IN ('deleted','excluded')",
    l,
    source,
  ))
    removeDocument(c, p, now)
}
export function undoSource(c: Catalog, i: Row) {
  const { libraryId: l, id } = i,
    s = c.s
  const old = s.one(
    'SELECT * FROM kb_removed_sources WHERE libraryId=? AND id=? AND removed>?',
    l,
    id,
    Date.now() - undoWindow,
  )
  if (!old || old.removed !== i.removed) fail('撤销时间已过或来源已变化，请核对后重试')
  if (s.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND name=? AND deleted=0', l, old.name))
    fail('已有同名知识源，请先改名')
  if (
    !s.run(
      "UPDATE sync_sources SET deleted=0,enabled=CASE WHEN kind='wiki' THEN 0 ELSE ? END,revision=revision+1,lease=lease+1 WHERE libraryId=? AND id=? AND deleted=1",
      old.enabled,
      l,
      id,
    ).changes
  )
    fail('来源状态已变更')
  for (const p of s.all(
    `SELECT p.* FROM kb_items p JOIN kb_lifecycle a USING(libraryId,id)
    WHERE p.libraryId=? AND p.sourceId=? AND p.status='deleted' AND a.removed=?`,
    l,
    id,
    old.removed,
  )) {
    s.run('UPDATE kb_lifecycle SET removed=0 WHERE libraryId=? AND id=?', l, p.id)
    publish(c, p, visibility(lifecycle(s, l, p.id)))
  }
  s.run('DELETE FROM kb_removed_sources WHERE id=?', id)
  return { id }
}
