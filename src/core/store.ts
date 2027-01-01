import { track } from './reclaim.ts'
import { LocalIndex } from './local-index.ts'
import { Paths, check, syncDirectory } from './paths.ts'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import {
  openSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  lstatSync,
  type BigIntStats,
  renameSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
  existsSync,
  chmodSync,
} from 'node:fs'
import { join, resolve, relative, sep, dirname } from 'node:path'
import { mkdir, open, unlink } from 'node:fs/promises'
import type { Item, PreparedVersion } from '../sync/types.ts'

export type Row = Record<string, any>
export type Actor = { sessionId: string } | { clientId: string }
export const uid = () => randomUUID()
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function fail(message: string, code = 'INVALID'): never {
  throw Object.assign(new Error(message), { code })
}
export function required(v: unknown, n = 128): string {
  if (typeof v !== 'string' || !v.trim() || v.length > n || v.includes('\0')) fail('请检查必填内容和长度')
  return v.trim()
}
export const pageSize = (n?: number, max = 100) => Math.min(max, Math.max(1, Math.trunc(Number(n)) || 50))
export function guard(row: Row | undefined, input: Row) {
  if (!row) fail('记录不存在或已移除', 'NOT_FOUND')
  if (row.version !== input.expectedRevision) fail('内容已被其他操作修改，请刷新并比较版本', 'CONFLICT')
}
export const parse = <T>(s: string | undefined, fallback: T): T => (s ? JSON.parse(s) : fallback)
export function safeFile(dir: string, file: string) {
  const path = resolve(dir, file)
  const rel = relative(dir, path)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || resolve(rel) === rel)
    fail('文件路径不在数据目录中')
  return path
}
const importsSchema =
  'CREATE TABLE IF NOT EXISTS kb_imports(libraryId TEXT,id TEXT,hash TEXT,format TEXT,size INTEGER,PRIMARY KEY(libraryId,id));'
export const schemaVersion = 10
const schema = `
CREATE TABLE IF NOT EXISTS kb_libraries(
 id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,version INTEGER NOT NULL DEFAULT 1,seq INTEGER DEFAULT 1,created INTEGER NOT NULL,deleted INTEGER DEFAULT 0,
 model INTEGER DEFAULT 0,rules TEXT DEFAULT '',budget INTEGER DEFAULT 6000);
CREATE TABLE IF NOT EXISTS kb_transfer_dirs(kind TEXT PRIMARY KEY,path TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_panel(slot INTEGER PRIMARY KEY CHECK(slot=1),libraryId TEXT REFERENCES kb_libraries(id));
CREATE TABLE IF NOT EXISTS kb_model_access(
 libraryId TEXT REFERENCES kb_libraries(id) ON DELETE CASCADE,purpose TEXT,target TEXT NOT NULL,PRIMARY KEY(libraryId,purpose));
CREATE TABLE IF NOT EXISTS kb_retrieval(libraryId TEXT PRIMARY KEY REFERENCES kb_libraries(id),version INTEGER NOT NULL,settings TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_items(
 id TEXT NOT NULL,libraryId TEXT NOT NULL REFERENCES kb_libraries(id),kind TEXT CHECK(kind='doc'),title TEXT NOT NULL,
 sourceId TEXT DEFAULT '',revision TEXT NOT NULL,version INTEGER DEFAULT 1,updated INTEGER,status TEXT DEFAULT 'available',star INTEGER DEFAULT 0,
 location TEXT DEFAULT '',path TEXT DEFAULT '',url TEXT DEFAULT '',summary TEXT DEFAULT '',error TEXT DEFAULT '',review INTEGER DEFAULT 0,PRIMARY KEY(libraryId,id));
CREATE INDEX IF NOT EXISTS kb_list ON kb_items(libraryId,kind,status,updated DESC,id DESC);
CREATE INDEX IF NOT EXISTS kb_src ON kb_items(libraryId,sourceId,updated DESC,id DESC);
CREATE TABLE IF NOT EXISTS kb_descriptions(libraryId TEXT,id TEXT,summary TEXT, PRIMARY KEY(libraryId,id));
CREATE TABLE IF NOT EXISTS kb_versions(libraryId TEXT,id TEXT,revision TEXT,file TEXT,location TEXT,url TEXT,segments TEXT,ts INTEGER,title TEXT,path TEXT,
 PRIMARY KEY(libraryId,id,revision), FOREIGN KEY(libraryId,id) REFERENCES kb_items(libraryId,id));
CREATE TABLE IF NOT EXISTS kb_reading(
 libraryId TEXT,id TEXT,revision TEXT,part INTEGER,top INTEGER,
 PRIMARY KEY(libraryId,id,revision),FOREIGN KEY(libraryId,id,revision) REFERENCES kb_versions(libraryId,id,revision) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS kb_layout(libraryId TEXT PRIMARY KEY REFERENCES kb_libraries(id) ON DELETE CASCADE,layout TEXT);
CREATE TABLE IF NOT EXISTS kb_tags(id TEXT PRIMARY KEY,libraryId TEXT,label TEXT,pin INTEGER DEFAULT 0,version INTEGER DEFAULT 1,UNIQUE(libraryId,label));
CREATE INDEX IF NOT EXISTS kb_tag_sidebar ON kb_tags(libraryId,-pin,label,id);
CREATE TABLE IF NOT EXISTS kb_alias(libraryId TEXT,label TEXT,tag TEXT REFERENCES kb_tags(id),PRIMARY KEY(libraryId,label));
CREATE TABLE IF NOT EXISTS kb_marks(libraryId TEXT,item TEXT,tag TEXT REFERENCES kb_tags(id),origin TEXT,PRIMARY KEY(libraryId,item,tag,origin),FOREIGN KEY(libraryId,item) REFERENCES kb_items(libraryId,id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS kb_tag_items ON kb_marks(libraryId,tag,item);
CREATE TABLE IF NOT EXISTS kb_grants(session TEXT,libraryId TEXT,access TEXT,version INTEGER DEFAULT 1,PRIMARY KEY(session,libraryId));
CREATE TABLE IF NOT EXISTS kb_client_preference(slot INTEGER PRIMARY KEY CHECK(slot=1),target TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_clients(id TEXT PRIMARY KEY,libraryId TEXT,name TEXT,token TEXT,expires INTEGER,created INTEGER);
CREATE TABLE IF NOT EXISTS kb_mcp_requests(
 clientId TEXT NOT NULL REFERENCES kb_clients(id) ON DELETE CASCADE,requestId TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,
 PRIMARY KEY(clientId,requestId)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS kb_log(id INTEGER PRIMARY KEY,libraryId TEXT,event TEXT,subject TEXT,ts INTEGER);
CREATE INDEX IF NOT EXISTS kb_events ON kb_log(libraryId,id DESC);
CREATE TABLE IF NOT EXISTS kb_replay(id TEXT PRIMARY KEY,digest TEXT,result TEXT,ts INTEGER);
CREATE TABLE IF NOT EXISTS kb_dirty(libraryId TEXT,id TEXT,PRIMARY KEY(libraryId,id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS kb_index_keys(libraryId TEXT PRIMARY KEY,token TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_locations(libraryId TEXT PRIMARY KEY,folder TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_extract(libraryId TEXT,id TEXT,revision TEXT,meta TEXT,PRIMARY KEY (libraryId,id,revision));
${importsSchema}
CREATE INDEX IF NOT EXISTS kb_docs_only ON kb_items(libraryId,sourceId,id) WHERE kind='doc' AND status='available';
CREATE TABLE IF NOT EXISTS kb_projects(
 libraryId TEXT NOT NULL,id TEXT NOT NULL,sourceId TEXT NOT NULL,projectId TEXT NOT NULL,root TEXT NOT NULL,
 PRIMARY KEY(libraryId,id),FOREIGN KEY(libraryId,id) REFERENCES kb_items(libraryId,id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS kb_project_source ON kb_projects(libraryId,sourceId,projectId);
CREATE INDEX IF NOT EXISTS kb_project_members ON kb_projects(libraryId,projectId,id);
CREATE TABLE IF NOT EXISTS kb_code_files(
 libraryId TEXT NOT NULL,id TEXT NOT NULL,sourceId TEXT NOT NULL,revision TEXT NOT NULL,path TEXT NOT NULL,
 language TEXT NOT NULL,remote TEXT NOT NULL,graph INTEGER NOT NULL,semantic INTEGER NOT NULL,
 PRIMARY KEY(libraryId,id),FOREIGN KEY(libraryId,id) REFERENCES kb_items(libraryId,id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS kb_code_source ON kb_code_files(libraryId,sourceId,path);
CREATE TABLE IF NOT EXISTS kb_code_versions(
 libraryId TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,path TEXT NOT NULL,language TEXT NOT NULL,
 remote TEXT NOT NULL,sourceId TEXT NOT NULL,PRIMARY KEY(libraryId,id,revision),
 FOREIGN KEY(libraryId,id,revision) REFERENCES kb_versions(libraryId,id,revision) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS kb_code_terms(libraryId TEXT NOT NULL,id TEXT NOT NULL,term TEXT NOT NULL,line INTEGER NOT NULL,weight INTEGER NOT NULL,
 PRIMARY KEY(libraryId,term,id),FOREIGN KEY(libraryId,id) REFERENCES kb_code_files(libraryId,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS kb_code_by_id ON kb_code_terms(libraryId,id);
PRAGMA user_version=${schemaVersion};
`

export class Store {
  db: DatabaseSync
  readonly index = new LocalIndex(this)
  get dir() {
    return this.paths.home
  }
  constructor(public paths: Paths) {
    paths.require('root')
    const file = paths.db
    this.db = new DatabaseSync(file)
    try {
      chmodSync(file, 0o600)
      this.db.exec(
        'PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL',
      )
      const old = this.one('pragma user_version')!.user_version
      if (old > schemaVersion) fail('数据库版本更高，请更新插件。', 'SCHEMA')
      this.tx(() => {
        this.db.exec(schema)
        // Saved filters never owned documents or grants. Retire only their
        // IDs, including replayed writes and the log entries of deleted filters.
        if (old < 10) {
          this.db.exec(`
            DELETE FROM kb_replay WHERE json_extract(result,'$.id') IN
              (SELECT subject FROM kb_log WHERE event IN ('collection.save','collection.delete'));
            DELETE FROM kb_log WHERE event IN ('collection.save','collection.delete');
            DROP TABLE IF EXISTS kb_rules;
          `)
        }
        // A rollback and an independent document can reference the same file.
        // Only logical IDs are unique. Keep the physical lookup indexed.
        if (
          this.one(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_imports' AND replace(sql,' ','') LIKE '%UNIQUE(libraryId,hash%'",
          )
        ) {
          this.db.exec(`ALTER TABLE kb_imports RENAME TO kb_imports_legacy;
            ${importsSchema}
            INSERT INTO kb_imports SELECT libraryId,id,hash,format,size FROM kb_imports_legacy;
            DROP TABLE kb_imports_legacy;`)
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS kb_content ON kb_imports(libraryId,hash,format)')
        // Pre-v3 descriptors keep read-only access. Existing roles are unchanged.
        if (!this.one("SELECT 1 FROM pragma_table_info('kb_clients') WHERE name='access'"))
          this.db.exec(
            "ALTER TABLE kb_clients ADD COLUMN access TEXT NOT NULL DEFAULT 'read' CHECK (access IN ('read','manage'))",
          )
        // In v4 only NULL grants access. Classify legacy deadlines exactly once,
        // so expired or invalid grants stay disabled even if the clock changes.
        if (old < 4)
          this.run(
            `UPDATE kb_clients SET expires=CASE
              WHEN typeof(expires) IN ('integer','real') AND expires>? THEN NULL
              ELSE coalesce(expires,0) END`,
            Date.now(),
          )
        if (old === 1) {
          this.db.exec(
            'INSERT OR IGNORE INTO kb_dirty SELECT libraryId,id FROM kb_items; DROP TABLE IF EXISTS kb_fts; DROP TABLE IF EXISTS kb_fts_rows; DROP TABLE IF EXISTS kb_terms;',
          )
        }
        // Archived page rows and original files stay in older catalogs for
        // backups. Rebuild the searchable cache once without their contents.
        if (old && old < 6) {
          this.run(
            "DELETE FROM kb_index_keys WHERE libraryId IN (SELECT libraryId FROM kb_items WHERE kind<>'doc')",
          )
          this.run("INSERT OR IGNORE INTO kb_dirty SELECT libraryId,id FROM kb_items WHERE kind<>'doc'")
          if (this.one("SELECT 1 FROM sqlite_master WHERE name='kb_pub_policy'"))
            this.run('UPDATE kb_pub_policy SET enabled=0,version=version+1 WHERE enabled=1')
          if (this.one("SELECT 1 FROM sqlite_master WHERE name='kb_pub_tasks'"))
            this.run("UPDATE kb_pub_tasks SET state='canceled' WHERE state IN ('queued','running','paused')")
        }
        this.relocate()
      })
      for (const { libraryId } of this.all('SELECT DISTINCT libraryId FROM kb_dirty'))
        this.index.schedule(libraryId)
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  // Only plugin-owned copies ever move. Linked local originals keep their source paths.
  relocate() {
    for (const { id, folder } of this.all(
      'SELECT id,folder FROM kb_libraries LEFT JOIN kb_locations ON id=libraryId',
    )) {
      const current = this.paths.library(id)
      if (folder === current) continue
      // v1 recorded the spelling supplied by DSH (e.g. /tmp rather than /private/tmp).
      const candidates = folder
        ? [folder]
        : [this.paths.originalHome, this.paths.home].map((root) => join(root, 'libraries', id))
      for (const previous of new Set(candidates)) {
        if (previous === current) continue
        const before = join(previous, 'raw', 'originals') + sep,
          after = join(current, 'raw', 'originals') + sep
        for (const table of ['kb_items', 'kb_versions', 'sync_docs']) {
          const owner =
            table === 'sync_docs'
              ? 'sourceId IN (SELECT id FROM sync_sources WHERE libraryId=?)'
              : 'libraryId=?'
          this.run(
            'UPDATE ' +
              table +
              ' SET path=?||substr(path,length(?)+1) WHERE ' +
              owner +
              ' AND substr(path,1,length(?))=?',
            after,
            before,
            id,
            before,
            before,
          )
        }
      }
      this.run('INSERT OR REPLACE INTO kb_locations VALUES(?,?)', id, current)
    }
  }
  close() {
    this.index.stop()
    this.db.close()
  }
  read(file: string) {
    return readFileSync(this.paths.file(file), 'utf8')
  }
  one(sql: string, ...args: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...args)
  }
  all(sql: string, ...args: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...args)
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args)
  }
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  // Each row may fail independently inside a batch transaction. The caller
  // supplies the public identity so retries never depend on error messages.
  attempt<T>(identity: Row, apply: () => T) {
    this.db.exec('SAVEPOINT batch_row')
    try {
      return apply()
    } catch (e: any) {
      this.db.exec('ROLLBACK TO batch_row')
      return { ...identity, error: e.message }
    } finally {
      this.db.exec('RELEASE batch_row')
    }
  }
  lib(l: string) {
    return (
      this.one('SELECT * FROM kb_libraries WHERE id=? AND deleted=0', l) ||
      fail('没有可用的知识库', 'NOT_FOUND')
    )
  }
  row(l: string, id: string) {
    return (
      this.one('SELECT * FROM kb_items WHERE libraryId=? AND id=?', l, required(id, 512)) ||
      fail('未找到内容', 'NOT_FOUND')
    )
  }
  touch(l: string, op: string, subject: string) {
    this.run('UPDATE kb_libraries SET seq=seq+1 WHERE id=?', l)
    this.run('INSERT INTO kb_log(libraryId,event,subject,ts) VALUES(?,?,?,?)', l, op, subject, Date.now())
  }
  // Sync assigns a fresh revision before this hook. Flush an exclusively
  // created file outside the SQLite transaction. No catalog record points to
  // it until the source lease and the file identity have both been rechecked.
  async prepareVersion(item: Item, signal: AbortSignal): Promise<PreparedVersion> {
    signal.throwIfAborted()
    const { libraryId, text } = item
    const fingerprint = hash(text)
    const target = join('libraries', libraryId, 'excerpts', fingerprint + '.md')
    const file = target + '.' + uid()
    await mkdir(dirname(this.paths.file(file)), { recursive: true, mode: 0o700 })
    const path = this.paths.file(file)
    const handle = await open(path, 'wx', 0o600)
    const stat = () => lstatSync(this.paths.file(file), { bigint: true })
    let stamp: BigIntStats | undefined
    const discard = async () => {
      const existing = lstatSync(this.paths.file(file), { bigint: true, throwIfNoEntry: false })
      if (existing && stamp && existing.ino === stamp.ino && existing.dev === stamp.dev) await unlink(path)
    }
    try {
      try {
        stamp = await handle.stat({ bigint: true })
        track(this, file)
        // A crash can follow publication but precede the SQLite commit.
        // The final name has the same inode as the staging file.
        track(this, target, '', file)
        await handle.writeFile(text, { signal })
        await handle.sync()
        stamp = await handle.stat({ bigint: true })
      } finally {
        await handle.close()
      }
      signal.throwIfAborted()
      return {
        discard,
        verify: () => {
          const actual = stat()
          if (
            !stamp ||
            !actual.isFile() ||
            stamp.dev !== actual.dev ||
            stamp.ino !== actual.ino ||
            stamp.size !== actual.size ||
            // On some filesystems the final write timestamp becomes visible
            // only on close. Recheck the content when timestamps disagree.
            ((stamp.mtimeNs !== actual.mtimeNs || stamp.ctimeNs !== actual.ctimeNs) &&
              hashData(path) !== fingerprint)
          )
            fail('同步期间正文文件发生变化，已停止提交。')
          // The catalog writer serializes publication. Other staged copies
          // can safely be discarded even if another transaction already won.
          const dest = this.paths.file(target)
          if (existsSync(dest)) {
            check(hashData(dest) === fingerprint, '正文文件已更改，请检查存储')
            unlinkSync(path)
          } else renameSync(path, dest)
          return target
        },
      }
    } catch (error) {
      await discard().catch(() => {})
      throw error
    }
  }
  // Publish manual originals and extracted bodies synchronously. When called
  // before the catalog transaction, the destination ticket survives rollback.
  publishFile(file: string, data: Buffer | string, digest: string) {
    const path = this.paths.file(file)
    if (existsSync(path)) {
      check(hashData(path) === digest, '已有文件内容改变，请检查存储')
      return
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const stage = file + '.' + uid()
    const tmp = this.paths.file(stage)
    const fd = openSync(tmp, 'wx', 0o600)
    try {
      try {
        this.tx(() => {
          track(this, stage)
          track(this, file, '', stage)
        })
        writeFileSync(fd, data)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, path)
    } catch (error) {
      unlinkSync(tmp)
      throw error
    }
    syncDirectory(dirname(path))
    // The successful rename consumed the private staging path. Keeping
    // thousands of empty tickets forces repeated full cleanup scans after
    // a bulk import. Keep the destination ticket until its revision commits.
    this.run('DELETE FROM kb_retired_files WHERE file=?', stage)
  }
  write(l: string, id: string, revision: string, kind: string, body: string) {
    const sub = join('libraries', l, kind === 'doc' ? 'excerpts' : 'wiki')
    mkdirSync(this.paths.file(sub), { recursive: true, mode: 0o700 })
    const digest = hash(body)
    const file = join(sub, digest + '.md')
    this.publishFile(file, body, digest)
    return file
  }
  version(l: string, id: string, revision: string): Row & { segments: Row[]; text: string } {
    const v =
      this.one('SELECT * FROM kb_versions WHERE libraryId=? AND id=? AND revision=?', l, id, revision) ||
      fail('此版本不可用')
    return {
      ...v,
      segments: parse(v.segments, [] as Row[]),
      text: this.read(v.file),
    }
  }
  putVersion(
    l: string,
    id: string,
    revision: string,
    kind: string,
    title: string,
    body: string,
    info: Row = {},
  ) {
    const file = info.preparedVersion?.verify() ?? this.write(l, id, revision, kind, body)
    this.run(
      'INSERT INTO kb_versions VALUES(?,?,?,?,?,?,?,?,?,?)',
      l,
      id,
      revision,
      file,
      info.location || '',
      info.url || '',
      JSON.stringify(info.segments || []),
      Date.now(),
      title,
      info.path || '',
    )
    this.run('DELETE FROM kb_retired_files WHERE file=?', file)
    this.index.enqueue(l, id)
  }
  cursor(input: Row, scope: string, revision: number) {
    const { cursor, requestId, signal, ...query } = input
    const fingerprint = hash(scope + JSON.stringify(query))
    let after: Row | undefined
    if (cursor) {
      try {
        after = JSON.parse(Buffer.from(required(cursor, 4096), 'base64url').toString())
      } catch {
        fail('分页位置无效', 'STALE')
      }
      if (after?.f !== fingerprint || after?.v !== revision) fail('列表已更新，请刷新后继续', 'STALE')
    }
    return {
      after,
      next: (data: Row) =>
        Buffer.from(JSON.stringify({ ...data, f: fingerprint, v: revision })).toString('base64url'),
    }
  }
  marks(l: string, id: string) {
    return this.all(
      'SELECT DISTINCT t.id,t.label,t.pin FROM kb_marks m JOIN kb_tags t ON m.tag=t.id AND t.libraryId=m.libraryId WHERE m.libraryId=? AND m.item=? ORDER BY t.label',
      l,
      id,
    )
  }
  setTags(l: string, id: string, labels: string[], origin = 'user') {
    if (!Array.isArray(labels) || labels.length > 128) fail('标签过多')
    this.run('DELETE FROM kb_marks WHERE libraryId=? AND item=? AND origin=?', l, id, origin)
    for (const value of labels) {
      const label = required(value, 64)
      let tag = this.one(
        'SELECT id FROM kb_tags WHERE libraryId=? AND label=? UNION ALL SELECT tag FROM kb_alias WHERE libraryId=? AND label=?',
        l,
        label,
        l,
        label,
      )?.id
      if (!tag) {
        tag = uid()
        this.run('INSERT INTO kb_tags(id,libraryId,label) VALUES(?,?,?)', tag, l, label)
      }
      this.run('INSERT OR IGNORE INTO kb_marks VALUES(?,?,?,?)', l, id, tag, origin)
    }
  }
  getItem(l: string, kind: 'doc', id: string, managed = false) {
    if (kind !== 'doc') return
    const p = this.one('SELECT * FROM kb_items WHERE libraryId=? AND kind=? AND id=?', l, kind, id)
    if (!p) return
    const code = this.one('SELECT * FROM kb_code_files WHERE libraryId=? AND id=?', l, id)
    if (code && (!managed || !code.semantic || code.revision !== p.revision)) return
    const deleted = p.status !== 'available'
    const v = deleted ? undefined : this.version(l, id, p.revision)
    return {
      libraryId: l,
      id,
      kind,
      revision: String(p.revision),
      title: p.title,
      text: v?.text || '',
      segments: v?.segments as { location: string; text: string }[] | undefined,
      deleted,
    }
  }
  listIds(l: string, kind: string, after: string, limit: number, managed = false) {
    if (kind !== 'doc') return []
    return this.all(
      "SELECT id FROM kb_items WHERE libraryId=? AND kind=? AND id>? AND status='available' AND NOT EXISTS(SELECT 1 FROM kb_code_files cf WHERE cf.libraryId=kb_items.libraryId AND cf.id=kb_items.id AND (?=0 OR cf.semantic=0)) ORDER BY id LIMIT ?",
      l,
      kind,
      after,
      Number(managed),
      limit,
    ).map((r) => String(r.id))
  }
}
export function hashData(file: string) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}
