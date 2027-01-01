import { importPreferences } from './portable-preferences.ts'
import { existsSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { upcoming } from '../sync/time.ts'
import { parserFor, parserVersion } from '../sync/formats.ts'
import { readStable, extract } from '../sync/files.ts'
import { fileLimitBytes } from '../shared/file-limits.ts'
import { importCall } from './imports.ts'
import { check, syncDirectory } from './paths.ts'
import { hashData, uid, type Store } from './store.ts'
import type { Catalog } from './catalog.ts'
import type { PortableLibrary } from './portable.ts'

type Read = (file: { hash: string; size: number }) => Buffer

// Record newly allocated, private directories before the catalog transaction.
// A crash leaves either the reservation or the installed library, never both.
export function recoverImports(s: Store) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS kb_import_stage(libraryId TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS kb_import_paused(l TEXT,doc TEXT,PRIMARY KEY(l,doc));
 CREATE TRIGGER IF NOT EXISTS kb_import_media_pause AFTER INSERT ON kb_media_jobs
 WHEN EXISTS(SELECT 1 FROM kb_import_paused p WHERE p.l=NEW.l AND p.doc=NEW.doc)
 BEGIN
 UPDATE kb_media_jobs SET state='paused',message='手动暂停' WHERE l=NEW.l AND doc=NEW.doc;
 DELETE FROM kb_import_paused WHERE l=NEW.l AND doc=NEW.doc;
 END;
 CREATE TABLE IF NOT EXISTS kb_import_parse(libraryId TEXT,id TEXT,revision TEXT,format TEXT,digest TEXT,expired INTEGER,PRIMARY KEY(libraryId,id));`)
  for (const { libraryId: l } of s.all('SELECT libraryId FROM kb_import_stage')) {
    if (s.one('SELECT 1 FROM kb_libraries WHERE id=?', l)) continue
    try {
      for (const sub of ['raw/originals', 'excerpts']) {
        const dir = s.paths.file(join('libraries', l, sub))
        if (!existsSync(dir)) continue
        for (const name of readdirSync(dir)) {
          const pattern =
            sub === 'excerpts' ? /^[a-f0-9]{64}\.md(?:\.[0-9a-f-]{36})?$/ : /^[a-f0-9]{64}\.[a-z0-9]{1,16}$/
          if (pattern.test(name)) unlinkSync(s.paths.file(join('libraries', l, sub, name)))
        }
        rmdirSync(dir)
      }
      for (const dir of [s.paths.file(join('libraries', l, 'raw')), s.paths.library(l)])
        if (existsSync(dir)) rmdirSync(dir)
      s.run('DELETE FROM kb_import_stage WHERE libraryId=?', l)
    } catch {
      /* Retry when the device becomes writable. */
    }
  }
}
function remap(rows: { id: string }[]) {
  return new Map<string, string>(rows.map((r) => [r.id, uid()]))
}
function install(c: Catalog, l: string, lib: PortableLibrary, read: Read) {
  const s = c.s,
    now = Date.now()
  let name = lib.name,
    n = 1
  while (s.one('SELECT id FROM kb_libraries WHERE name=?', name)) {
    const suffix = n === 1 ? '（副本）' : '（副本 ' + n + '）'
    n++
    name = lib.name.slice(0, 64 - suffix.length) + suffix
  }
  s.run(
    'INSERT INTO kb_libraries(id,name,rules,budget,created) VALUES(?,?,?,?,?)',
    l,
    name,
    lib.rules,
    lib.budget,
    now,
  )
  s.run('INSERT INTO kb_locations VALUES(?,?)', l, s.paths.library(l))
  if (lib.localIndex) c.engine.initialize(l)
  if (lib.retrieval)
    s.run('INSERT INTO kb_retrieval VALUES(?,1,?)', l, JSON.stringify({ ...lib.retrieval, rerank: false }))
  const sources = remap(lib.sources).set('manual', 'manual'),
    docs = remap(lib.documents),
    tags = remap(lib.tags)
  for (const src of lib.sources) {
    const config = { ...src.config, args: [], credential: '' }
    s.run(
      `INSERT INTO sync_sources(id,libraryId,name,kind,config,proof,enabled,updated,reconnect)
    VALUES(?,?,?,?,?,'',0,?,?)`,
      sources.get(src.id)!,
      l,
      config.name,
      config.kind,
      JSON.stringify(config),
      now,
      src.enabled,
    )
  }
  for (const p of lib.schedules)
    s.run(
      'INSERT INTO sync_schedules(id,libraryId,sourceId,name,rule,enabled,nextAt,updated) VALUES(?,?,?,?,?,?,?,?)',
      uid(),
      l,
      sources.get(p.sourceId)!,
      p.name,
      JSON.stringify(p.rule),
      p.enabled,
      p.enabled ? upcoming(p.rule, now, 1)[0] : null,
      now,
    )
  for (const { source, ...media } of lib.media)
    s.run(
      'INSERT INTO kb_media_policy VALUES(?,?,1,?)',
      l,
      sources.get(source)!,
      JSON.stringify({ ...media, autoVision: false }),
    )
  for (const key of lib.paused) s.run('INSERT INTO kb_concept_paused VALUES(?,?)', l, sources.get(key)!)
  if (lib.daily !== null) s.run('INSERT INTO kb_media_limits VALUES(?,?,1)', l, lib.daily)
  for (const key of lib.legacy) s.run('INSERT INTO kb_media_legacy VALUES(?,?)', l, sources.get(key)!)
  for (const key of lib.pausedMedia) s.run('INSERT INTO kb_import_paused VALUES(?,?)', l, docs.get(key)!)
  for (const p of lib.documents) {
    const id = docs.get(p.id)!,
      sourceId = sources.get(p.sourceId)!,
      revision = uid(),
      file = p.content
    const manual = sourceId === 'manual'
    const status =
      file.kind === 'external'
        ? 'missing'
        : file.kind === 'original'
          ? 'error'
          : p.expired
            ? 'expired'
            : 'available'
    let path = '',
      text = ''
    if (file.kind === 'original') {
      path = s.paths.file(join('libraries', l, 'raw', 'originals', file.hash + '.' + file.format))
      if (!existsSync(path)) {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(path, read(file), { flag: 'wx', mode: 0o600, flush: true })
        syncDirectory(dirname(path))
      }
      check(hashData(path) === file.hash, '原件写入校验失败')
      if (manual) s.run('INSERT INTO kb_imports VALUES(?,?,?,?,?)', l, id, file.hash, file.format, file.size)
      s.run(
        'INSERT INTO kb_import_parse VALUES(?,?,?,?,?,?)',
        l,
        id,
        revision,
        file.format,
        file.hash,
        +p.expired,
      )
    } else if (file.kind === 'body') {
      text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(read(file))
      check(text.length > 0, '托管正文为空')
    }
    if (!manual)
      s.run(
        `INSERT INTO sync_docs(sourceId,id,key,revision,hash,identity,remote,title,location,path,url,status,metadata)
   VALUES(?,?,?,?,?,'',?,?,?,?,?,?,'[]')`,
        sourceId,
        id,
        p.key,
        revision,
        p.fingerprint,
        p.remote,
        p.title,
        p.location,
        path,
        p.url,
        status,
      )
    if (p.summary !== null) s.run('INSERT INTO kb_descriptions VALUES(?,?,?)', l, id, p.summary)
    s.run(
      'INSERT INTO kb_lifecycle(libraryId,id,ownership,base,archived,expires,replacement) VALUES(?,?,?,?,?,?,?)',
      l,
      id,
      file.kind === 'external' ? 'synced' : 'managed',
      status,
      p.archived,
      p.expires,
      docs.get(p.replacement) || '',
    )
    if (file.kind === 'external') {
      s.run(
        `INSERT INTO kb_items(libraryId,id,kind,title,sourceId,revision,updated,status,location,url,summary,error)
    VALUES(?,?,'doc',?,?,?,?,?,?,?,?,?)`,
        l,
        id,
        p.title,
        sourceId,
        revision,
        now,
        p.excluded ? 'excluded' : 'missing',
        p.location,
        p.url,
        p.summary || '',
        '待连接知识源，请检查收录范围后同步',
      )
    } else {
      c.ingest({
        libraryId: l,
        id,
        revision,
        sourceId,
        title: p.title,
        location: p.location,
        url: p.url,
        path,
        text,
        upstreamExpired: p.expired,
        status: file.kind === 'original' ? 'error' : 'available',
        error:
          file.kind === 'original'
            ? parserFor(file.format)
              ? '正在重新提取正文'
              : '已保存原件，等待安装对应解析器'
            : '',
        segments: text
          .split(/\r?\n/)
          .map((text, n) => ({ location: '第 ' + (n + 1) + ' 段', text }))
          .filter((r) => r.text.trim()),
      })
    }
    if (p.pending) {
      const { hash, format, size, ...metadata } = p.pending
      const raw = s.paths.file(join('libraries', l, 'raw', 'originals', hash + '.' + format))
      if (!existsSync(raw)) {
        writeFileSync(raw, read(p.pending), { flag: 'wx', mode: 0o600, flush: true })
        syncDirectory(dirname(raw))
      }
      check(hashData(raw) === hash, '待提取原件校验失败')
      s.run(
        "INSERT INTO kb_candidates VALUES(?,?,?,?,?,'',?)",
        l,
        id,
        hash,
        format,
        size,
        JSON.stringify(metadata),
      )
    }
    if (p.review) s.run('UPDATE kb_items SET review=1 WHERE libraryId=? AND id=?', l, id)
  }
  for (const t of lib.tags)
    s.run('INSERT INTO kb_tags(id,libraryId,label,pin) VALUES(?,?,?,?)', tags.get(t.id)!, l, t.label, t.pin)
  for (const a of lib.aliases) s.run('INSERT INTO kb_alias VALUES(?,?,?)', l, a.label, tags.get(a.tag)!)
  for (const m of lib.marks)
    s.run('INSERT INTO kb_marks VALUES(?,?,?,?)', l, docs.get(m.item)!, tags.get(m.tag)!, m.origin)
  for (const d of lib.decisions)
    s.run(
      'INSERT INTO kb_pending_decisions VALUES(?,?,?,?,?,?,?)',
      l,
      docs.get(d.doc)!,
      d.ka,
      d.kb,
      d.type,
      d.quote,
      d.decision,
    )
  importPreferences(s, l, lib.preferences, sources)
  s.touch(l, 'library.import', l)
  s.run('DELETE FROM kb_import_stage WHERE libraryId=?', l)
  return { id: l, name, sources: lib.sources.map((src) => src.config.name) }
}
export function installLibraries(c: Catalog, libraries: PortableLibrary[], read: Read) {
  const s = c.s,
    ids = remap(libraries)
  // A large migration inserts random UUIDs into multiple indexes in one
  // transaction. Keep their hot pages resident while writing the new library.
  // This is a per-connection hint. Restore it even on a rejected import.
  const large = libraries.some((library) => library.documents.length >= 10000)
  const previous = large ? s.one('PRAGMA main.cache_size')?.cache_size : undefined
  try {
    if (previous !== undefined) s.db.exec('PRAGMA main.cache_size=-65536')
    s.tx(() => {
      for (const l of ids.values()) {
        check(!existsSync(s.paths.require('library', l)), '目标库目录已存在')
        s.run('INSERT INTO kb_import_stage VALUES(?)', l)
      }
    })
    return s.tx(() => libraries.map((lib) => install(c, ids.get(lib.id)!, lib, read)))
  } finally {
    if (previous !== undefined) s.db.exec('PRAGMA main.cache_size=' + previous)
    recoverImports(s)
  }
}

// Original bytes are durable before parsing begins. Use the normal parser,
// including its own worker and budgets. A missing parser keeps the pending row.
export async function processImports(c: Catalog, signal: AbortSignal) {
  const s = c.s
  const rows = s.all(`SELECT q.*,p.title,p.url,p.location,p.path,p.sourceId,d.key
 FROM kb_import_parse q JOIN kb_items p USING(libraryId,id,revision)
 JOIN kb_libraries l ON l.id=q.libraryId AND l.deleted=0
 LEFT JOIN sync_docs d ON d.sourceId=p.sourceId AND d.id=p.id WHERE p.status NOT IN ('deleted','excluded')`)
  for (const row of rows) {
    const { libraryId: l, id, revision, format, sourceId } = row
    if (!parserFor(format)) continue
    signal.throwIfAborted()
    try {
      if (s.row(l, id).revision !== revision) continue
      if (sourceId === 'manual')
        await importCall(c, 'import.retry', { libraryId: l, id }, signal, { expired: !!row.expired })
      else {
        const { bytes, hash } = await readStable(row.path, fileLimitBytes, signal)
        check(hash === row.digest, '托管原件已变化')
        const parsed = await extract(
          { key: row.key, title: row.title, location: row.location, hash, format },
          bytes,
          s.paths.require('library', l),
          signal,
        )
        signal.throwIfAborted()
        const item = s.row(l, id)
        if (item.revision !== revision || item.status === 'deleted') continue
        s.tx(() => {
          const next = uid()
          c.ingest({
            libraryId: l,
            id,
            revision: next,
            sourceId,
            path: row.path,
            title: row.title,
            url: row.url,
            location: row.location,
            parserVersion: parserVersion(format),
            originalBytes: bytes.length,
            restoring: true,
            upstreamExpired: !!row.expired,
            ...parsed,
          })
          s.run(
            "UPDATE sync_docs SET revision=?,status='available',parserVersion=? WHERE sourceId=? AND id=?",
            next,
            parserVersion(format),
            sourceId,
            id,
          )
        })
      }
      s.run('DELETE FROM kb_import_parse WHERE libraryId=? AND id=?', l, id)
      s.run(
        "UPDATE kb_items SET error='新版提取失败，保留上版供核对。' WHERE libraryId=? AND id=? AND EXISTS(SELECT 1 FROM kb_candidates WHERE libraryId=? AND id=?)",
        l,
        id,
        l,
        id,
      )
    } catch {
      signal.throwIfAborted()
      s.run(
        "UPDATE kb_items SET error='原件已保留，提取失败，请核对文件或重试' WHERE libraryId=? AND id=? AND revision=?",
        l,
        id,
        revision,
      )
    }
  }
}
