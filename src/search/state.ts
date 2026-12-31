import { priority, demandTable } from '../core/demand.ts'
import { localRef } from './managed.ts'
import type { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { endpoint, IndexError, type Backend, type IndexItem, type Kind } from './xerj.ts'

export interface Config {
  libraryId: string
  enabled: boolean
  credentialRef: string
  url: string
  includeRaw: boolean
  active: string
  version: string
  backend: Backend
  error: string
  updatedAt: string
}
export interface Job {
  kind: Kind
  id: string
  seq: number
}
export interface Progress {
  parts: number
  links: number
  revision: string
}
export function generation() {
  return 'dshkb-' + randomBytes(12).toString('hex')
}

export function state(db: DatabaseSync) {
  demandTable(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS kb_rebuild(
      libraryId TEXT PRIMARY KEY,state TEXT,owner TEXT,gen TEXT DEFAULT '',message TEXT DEFAULT '',
      attempts INTEGER DEFAULT 0,retryAt INTEGER DEFAULT 0);
    UPDATE kb_rebuild SET state='queued' WHERE state='running';
    CREATE TABLE IF NOT EXISTS kb_xerj(
      libraryId TEXT PRIMARY KEY, enabled INTEGER NOT NULL, url TEXT NOT NULL,
      credentialRef TEXT NOT NULL, includeRaw INTEGER NOT NULL, active TEXT NOT NULL DEFAULT '',
      backend TEXT NOT NULL DEFAULT 'unknown', version TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '', updatedAt TEXT NOT NULL DEFAULT '', retryAt INTEGER DEFAULT 0,
      failures INTEGER DEFAULT 0);
    CREATE TRIGGER IF NOT EXISTS kb_rebuild_drop AFTER DELETE ON kb_xerj BEGIN
      DELETE FROM kb_rebuild WHERE libraryId=OLD.libraryId;
    END;
    CREATE TABLE IF NOT EXISTS kb_xerj_queue(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,libraryId TEXT,kind TEXT,id TEXT,revision TEXT,
      deleted INTEGER,UNIQUE(libraryId,kind,id));
    CREATE INDEX IF NOT EXISTS kb_xerj_fifo ON kb_xerj_queue(libraryId,seq);
    CREATE TABLE IF NOT EXISTS kb_xerj_docs(
      libraryId TEXT,gen TEXT,kind TEXT,id TEXT,revision TEXT,parts INTEGER,links INTEGER,
      PRIMARY KEY(gen,kind,id)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS kb_xerj_lib ON kb_xerj_docs(libraryId,gen);
  `)

  function atomic(change: () => void) {
    db.exec('SAVEPOINT kb_xerj_tx')
    try {
      change()
      db.exec('RELEASE kb_xerj_tx')
    } catch (error) {
      db.exec('ROLLBACK TO kb_xerj_tx; RELEASE kb_xerj_tx')
      throw error
    }
  }

  function get(libraryId: string): Config {
    const row = db.prepare('SELECT * FROM kb_xerj WHERE libraryId=?').get(libraryId)
    if (!row)
      return {
        libraryId,
        enabled: false,
        url: 'http://127.0.0.1:9200',
        credentialRef: '',
        includeRaw: false,
        active: '',
        backend: 'unknown',
        version: '',
        error: '',
        updatedAt: '',
      }
    return {
      libraryId,
      enabled: !!row.enabled,
      url: String(row.url),
      credentialRef: String(row.credentialRef),
      includeRaw: !!row.includeRaw,
      active: String(row.active),
      backend: row.backend as Backend,
      version: String(row.version),
      error: String(row.error),
      updatedAt: String(row.updatedAt),
    }
  }
  function rebuild(libraryId: string) {
    return db.prepare('SELECT * FROM kb_rebuild WHERE libraryId=?').get(libraryId) as
      | { state: string; owner: string; gen: string; message: string; attempts: number; retryAt: number }
      | undefined
  }
  function owner(cfg: Config) {
    return JSON.stringify([cfg.url, cfg.credentialRef, cfg.includeRaw])
  }
  return {
    get,
    rebuild,
    request(cfg: Config) {
      db.prepare(
        `INSERT INTO kb_rebuild(libraryId,state,owner) VALUES(?,'queued',?)
        ON CONFLICT(libraryId) DO UPDATE SET state='queued',retryAt=0,attempts=0`,
      ).run(cfg.libraryId, owner(cfg))
    },
    begin(cfg: Config) {
      const id = cfg.libraryId
      const old = rebuild(id)
      if (!old)
        db.prepare(`INSERT INTO kb_rebuild(libraryId,state,owner) VALUES(?,'queued',?)`).run(id, owner(cfg))
      const gen =
        old?.gen &&
        old.owner === owner(cfg) &&
        (cfg.credentialRef !== localRef ||
          db.prepare('SELECT libraryId FROM kb_managed_indices WHERE gen=?').get(old.gen)?.libraryId ===
            id) &&
        /^dshkb-[a-f0-9]{24}$/.test(old.gen) &&
        !db
          .prepare(
            `SELECT 1 FROM kb_xerj WHERE active=?
          UNION ALL SELECT 1 FROM kb_rebuild WHERE gen=? AND libraryId<>?
          UNION ALL SELECT 1 FROM kb_xerj_docs WHERE gen=? AND libraryId<>? LIMIT 1`,
          )
          .get(old.gen, old.gen, id, old.gen, id)
          ? old.gen
          : ''
      db.prepare(`UPDATE kb_rebuild SET state='running',gen=?,owner=? WHERE libraryId=?`).run(
        gen,
        owner(cfg),
        id,
      )
      return gen
    },
    created(id: string, gen: string) {
      db.prepare("UPDATE kb_rebuild SET gen=? WHERE libraryId=? AND state='running'").run(gen, id)
    },
    interrupted(id: string) {
      db.prepare("UPDATE kb_rebuild SET state='queued' WHERE libraryId=? AND state='running'").run(id)
    },
    rebuildFailed(id: string, message: string, terminal: boolean, delay: number) {
      atomic(() => {
        if (terminal)
          db.prepare(
            `DELETE FROM kb_xerj_docs WHERE libraryId=? AND
          gen=(SELECT gen FROM kb_rebuild WHERE libraryId=?)`,
          ).run(id, id)
        db.prepare(
          `UPDATE kb_rebuild SET state=?,message=?,gen=CASE WHEN ? THEN '' ELSE gen END,
          retryAt=CASE WHEN ? THEN 0 ELSE ?+MAX(?,CASE WHEN attempts<3 THEN 1000 << attempts ELSE 60000 END) END,
          attempts=attempts+1 WHERE libraryId=?`,
        ).run(
          terminal ? 'failed' : 'waiting',
          message,
          +terminal,
          +terminal,
          Date.now() + Math.floor(Math.random() * 500),
          delay,
          id,
        )
      })
    },
    previous(gen: string, after: string) {
      return db
        .prepare("SELECT kind,id FROM kb_xerj_docs WHERE gen=? AND kind='doc' AND id>? ORDER BY id LIMIT 24")
        .all(gen, after) as { kind: Kind; id: string }[]
    },
    configure(current: Config, input: Partial<Config>) {
      const { libraryId } = current
      const enabled = input.enabled === true
      const url = endpoint(input.url ?? current.url)
      const ref = String(input.credentialRef ?? current.credentialRef).trim()
      if (ref !== localRef && (enabled || ref) && !/^[a-z_][a-z0-9_]{0,127}$/i.test(ref))
        throw new IndexError('请使用宿主的 XERJ 凭据名称，请勿粘贴密钥')
      const raw = enabled && input.includeRaw === true
      if (enabled && !raw) throw new IndexError('请确认允许向 XERJ 发送原文')
      if (
        enabled &&
        current.enabled &&
        current.url === url &&
        current.credentialRef === ref &&
        raw === current.includeRaw
      )
        return false
      atomic(() => {
        db.prepare(
          'INSERT OR REPLACE INTO kb_xerj(libraryId,enabled,url,credentialRef,includeRaw) VALUES(?,?,?,?,?)',
        ).run(libraryId, +enabled, url, ref, +raw)
        db.prepare('DELETE FROM kb_rebuild WHERE libraryId=?').run(libraryId)
        db.prepare('DELETE FROM kb_xerj_queue WHERE libraryId=?').run(libraryId)
        db.prepare('DELETE FROM kb_xerj_docs WHERE libraryId=?').run(libraryId)
      })
      return true
    },
    status(libraryId: string, running: boolean, rebuilding: boolean) {
      const { active, ...cfg } = get(libraryId)
      const task = rebuild(libraryId)
      const indexed = db
        .prepare("SELECT COUNT(*) n FROM kb_xerj_docs WHERE gen=? AND kind='doc' AND revision<>''")
        .get(active)!.n
      const pending = db
        .prepare("SELECT COUNT(*) n FROM kb_xerj_queue WHERE libraryId=? AND kind='doc'")
        .get(libraryId)!.n
      return {
        ...cfg,
        indexed: Number(indexed),
        hasActive: !!active,
        rebuildState: task?.state,
        rebuildError: task?.message,
        rebuildRetryAt: task?.retryAt,
        pending: Number(pending),
        retryAt: cfg.error
          ? Number(db.prepare('SELECT retryAt FROM kb_xerj WHERE libraryId=?').get(libraryId)?.retryAt || 0)
          : 0,
        rebuilding,
        ready: !!(running && cfg.enabled && cfg.includeRaw && active && !cfg.error),
      }
    },
    enqueue(item: IndexItem) {
      // Runs synchronously in the catalog transaction. The latest mutation wins.
      db.prepare(
        `INSERT OR REPLACE INTO kb_xerj_queue(libraryId,kind,id,revision,deleted)
        SELECT libraryId,?,?,?,? FROM kb_xerj WHERE libraryId=? AND enabled=1 AND includeRaw=1 AND ?='doc'`,
      ).run(item.kind, item.id, item.revision, +!!item.deleted, item.libraryId, item.kind)
    },
    due() {
      return db
        .prepare(
          `SELECT x.libraryId FROM kb_xerj x LEFT JOIN kb_rebuild b USING(libraryId)
        WHERE enabled=1 AND includeRaw=1 AND (
          (b.state IN ('queued','waiting') AND b.retryAt<=?) OR
          (x.retryAt<=? AND ((active='' AND b.state IS NULL) OR (active<>'' AND
          (error<>'' OR EXISTS(SELECT 1 FROM kb_xerj_queue q WHERE q.libraryId=x.libraryId)))))) ORDER BY ${priority('x.libraryId')} DESC,updatedAt,libraryId`,
        )
        .all(Date.now(), Date.now())
        .map((r) => String(r.libraryId))
    },
    fail(libraryId: string, message: string, delay = 0) {
      db.prepare(
        `UPDATE kb_xerj SET error=?,failures=failures+1,
        retryAt=? + MAX(?, CASE WHEN failures<3 THEN 1000 << failures ELSE 60000 END) WHERE libraryId=? AND enabled=1`,
      ).run(message, Date.now() + Math.floor(Math.random() * 400), delay, libraryId)
    },
    high(libraryId: string) {
      return Number(
        db.prepare('SELECT MAX(seq) n FROM kb_xerj_queue WHERE libraryId=?').get(libraryId)!.n || 0,
      )
    },
    batch(libraryId: string, after: number, through: number) {
      return db
        .prepare(
          `SELECT seq,kind,id FROM kb_xerj_queue WHERE libraryId=? AND seq>? AND seq<=?
        ORDER BY seq LIMIT 24`,
        )
        .all(libraryId, after, through) as unknown as Job[]
    },
    progress(gen: string, kind: Kind, id: string) {
      return db
        .prepare('SELECT parts,links,revision FROM kb_xerj_docs WHERE gen=? AND kind=? AND id=?')
        .get(gen, kind, id) as unknown as Progress | undefined
    },
    record(libraryId: string, gen: string, kind: Kind, id: string, { revision, parts, links }: Progress) {
      if (parts === 0)
        db.prepare('DELETE FROM kb_xerj_docs WHERE gen=? AND kind=? AND id=?').run(gen, kind, id)
      else
        db.prepare('INSERT OR REPLACE INTO kb_xerj_docs VALUES(?,?,?,?,?,?,?)').run(
          libraryId,
          gen,
          kind,
          id,
          revision,
          parts,
          links,
        )
    },
    inventory(gen: string, kind: Kind) {
      const count = Number(
        db.prepare('SELECT SUM(parts) n FROM kb_xerj_docs WHERE gen=? AND kind=?').get(gen, kind)!.n || 0,
      )
      const sample = db
        .prepare('SELECT id,revision FROM kb_xerj_docs WHERE gen=? AND kind=? ORDER BY id LIMIT 5')
        .all(gen, kind) as { id: string; revision: string }[]
      return { count, sample }
    },
    finish(
      libraryId: string,
      gen: string,
      through: number,
      backend: Backend,
      version: string,
      full: boolean,
    ) {
      atomic(() => {
        db.prepare(
          `UPDATE kb_xerj SET active=?,backend=?,version=?,error='',updatedAt=?,retryAt=0,failures=0
          WHERE libraryId=?`,
        ).run(gen, backend, version, new Date().toISOString(), libraryId)
        db.prepare('DELETE FROM kb_xerj_queue WHERE libraryId=? AND seq<=?').run(libraryId, through)
        if (full) {
          db.prepare('DELETE FROM kb_rebuild WHERE libraryId=?').run(libraryId)
          db.prepare('DELETE FROM kb_xerj_docs WHERE libraryId=? AND gen<>?').run(libraryId, gen)
        }
      })
    },
  }
}
