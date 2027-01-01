import { installPreferences } from './preferences.ts'
import type { Detail } from './collect.ts'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { digest, type Source } from './types.ts'
import { ensure, SyncFailure } from './process.ts'

export type Row = Record<string, any>
const schema = `
CREATE TABLE IF NOT EXISTS sync_holds(sourceId TEXT PRIMARY KEY,runId TEXT);
CREATE TABLE IF NOT EXISTS sync_version(version INTEGER NOT NULL);
INSERT INTO sync_version(version) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM sync_version);
CREATE TABLE IF NOT EXISTS sync_devices(sourceId TEXT PRIMARY KEY,device TEXT);
CREATE TABLE IF NOT EXISTS sync_meta(libraryId TEXT PRIMARY KEY,revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sync_sources(
  id TEXT PRIMARY KEY,libraryId TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,config TEXT NOT NULL,
  proof TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,revision INTEGER NOT NULL DEFAULT 1,
  lease INTEGER NOT NULL DEFAULT 0,cursor TEXT,latestId TEXT,updated INTEGER NOT NULL,deleted INTEGER DEFAULT 0,
  UNIQUE(libraryId,id));
CREATE TABLE IF NOT EXISTS sync_resumed(
  sourceId TEXT PRIMARY KEY REFERENCES sync_sources(id) ON DELETE CASCADE, resumed INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sync_auto(
  sourceId TEXT PRIMARY KEY REFERENCES sync_sources(id) ON DELETE CASCADE,changedAt INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS sync_name ON sync_sources(libraryId,name) WHERE deleted=0;
CREATE TABLE IF NOT EXISTS sync_docs(
  sourceId TEXT NOT NULL REFERENCES sync_sources(id),id TEXT NOT NULL,key TEXT NOT NULL,
  revision TEXT NOT NULL,hash TEXT,identity TEXT,remote TEXT,title TEXT,location TEXT,
  path TEXT,url TEXT,status TEXT,metadata TEXT,PRIMARY KEY(sourceId,id),UNIQUE(sourceId,key));
CREATE TABLE IF NOT EXISTS sync_reinclude(
  sourceId TEXT,id TEXT,version INTEGER,message TEXT,PRIMARY KEY(sourceId,id),
  FOREIGN KEY(sourceId,id) REFERENCES sync_docs(sourceId,id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS sync_wiki_versions(
  sequence INTEGER PRIMARY KEY,sourceId TEXT NOT NULL REFERENCES sync_sources(id),
  key TEXT NOT NULL,revision TEXT NOT NULL,hash TEXT NOT NULL,UNIQUE(sourceId,key,revision));
CREATE INDEX IF NOT EXISTS sync_wiki_latest ON sync_wiki_versions(sourceId,key,sequence DESC);
CREATE TABLE IF NOT EXISTS sync_schedules(
  id TEXT PRIMARY KEY,libraryId TEXT NOT NULL,sourceId TEXT NOT NULL,name TEXT NOT NULL,rule TEXT NOT NULL,
  enabled INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,nextAt INTEGER,latestId TEXT,updated INTEGER NOT NULL,
  FOREIGN KEY(libraryId,sourceId) REFERENCES sync_sources(libraryId,id));
CREATE INDEX IF NOT EXISTS sync_due ON sync_schedules(nextAt,id) WHERE enabled=1;
CREATE INDEX IF NOT EXISTS sync_plans ON sync_schedules(libraryId,enabled DESC,nextAt,id);
CREATE INDEX IF NOT EXISTS sync_order ON sync_schedules(libraryId,-enabled,coalesce(nextAt,0),id);
CREATE INDEX IF NOT EXISTS sync_by_source ON sync_schedules(sourceId,enabled);
CREATE TABLE IF NOT EXISTS sync_runs(
  id TEXT PRIMARY KEY,libraryId TEXT NOT NULL,sourceId TEXT NOT NULL,scheduleId TEXT,
  reason TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,scheduledAt INTEGER,started INTEGER,ended INTEGER,
  readyAt INTEGER NOT NULL,lease INTEGER,attempt INTEGER DEFAULT 0,retries INTEGER DEFAULT 0,
  configRev INTEGER NOT NULL,message TEXT NOT NULL DEFAULT '',phase TEXT NOT NULL DEFAULT '',diff TEXT,decision TEXT,
  FOREIGN KEY(libraryId,sourceId) REFERENCES sync_sources(libraryId,id));
CREATE TABLE IF NOT EXISTS sync_progress(
 runId TEXT NOT NULL REFERENCES sync_runs(id) ON DELETE CASCADE,key TEXT NOT NULL,
 fingerprint TEXT NOT NULL,body BLOB NOT NULL,checksum TEXT NOT NULL,PRIMARY KEY(runId,key)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS sync_progress_end AFTER UPDATE OF status ON sync_runs
 WHEN NEW.status NOT IN ('running','queued') BEGIN DELETE FROM sync_progress WHERE runId=OLD.id; END;
CREATE TABLE IF NOT EXISTS sync_run_files(
 runId TEXT NOT NULL REFERENCES sync_runs(id) ON DELETE CASCADE,ordinal INTEGER NOT NULL,kind TEXT NOT NULL,
 original TEXT,filename TEXT NOT NULL,reason TEXT,docId TEXT,PRIMARY KEY(runId,ordinal)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS sync_prune_files AFTER UPDATE OF diff ON sync_runs
 WHEN NEW.diff IS NULL AND OLD.diff IS NOT NULL BEGIN DELETE FROM sync_run_files WHERE runId=OLD.id;END;
CREATE INDEX IF NOT EXISTS sync_logs ON sync_runs(created DESC) WHERE diff IS NOT NULL;
CREATE INDEX IF NOT EXISTS sync_live ON sync_runs(status,sourceId) WHERE status='running';
CREATE INDEX IF NOT EXISTS sync_history ON sync_runs(libraryId,created DESC,id DESC);
CREATE INDEX IF NOT EXISTS sync_by_status ON sync_runs(libraryId,status,created DESC,id DESC);
CREATE INDEX IF NOT EXISTS sync_source_history ON sync_runs(sourceId,created DESC,id DESC);
CREATE INDEX IF NOT EXISTS sync_schedule_history ON sync_runs(scheduleId,created DESC,id DESC) WHERE scheduleId IS NOT NULL;
CREATE INDEX IF NOT EXISTS sync_ready ON sync_runs(readyAt,created) WHERE status='queued';
CREATE UNIQUE INDEX IF NOT EXISTS sync_one_writer ON sync_runs(sourceId,status) WHERE status IN ('running','queued');
CREATE TABLE IF NOT EXISTS sync_triggers(
  scheduleId TEXT,scheduledAt INTEGER,runId TEXT,PRIMARY KEY(scheduleId,scheduledAt));
CREATE TABLE IF NOT EXISTS sync_merged_plans(
  scheduleId TEXT,runId TEXT REFERENCES sync_runs(id),PRIMARY KEY(scheduleId,runId));
CREATE TABLE IF NOT EXISTS sync_batch_sources(
  libraryId TEXT, batch TEXT, sourceId TEXT, revision INTEGER, named INTEGER, created INTEGER,
  runId TEXT, skipped TEXT, PRIMARY KEY(batch,sourceId));
CREATE INDEX IF NOT EXISTS sync_batch_due ON sync_batch_sources(created) WHERE runId IS NULL AND skipped IS NULL;
CREATE TABLE IF NOT EXISTS sync_requests(
  libraryId TEXT,id TEXT,hash TEXT,result TEXT,created INTEGER,PRIMARY KEY(libraryId,id));
`

const policies = {
  source: {
    from: 'sync_sources s LEFT JOIN sync_runs r ON r.id=s.latestId',
    select: `(SELECT h.runId FROM sync_holds h JOIN sync_runs u ON u.id=h.runId WHERE h.sourceId=s.id AND u.status<>'running') held,s.id,s.libraryId,s.revision,s.name,s.kind,s.enabled,s.reconnect,s.updated,json_extract(s.config,'$.content') AS content,json_extract(s.config,'$.location') AS location,
    CASE WHEN s.kind='git' THEN json_extract(s.config,'$.branch') END AS branch,
    (SELECT succeeded.ended FROM sync_runs succeeded WHERE succeeded.sourceId=s.id AND succeeded.status='success' ORDER BY succeeded.created DESC,succeeded.id DESC LIMIT 1) AS lastSuccess,r.status,r.message,r.ended,r.id AS runId,
    (SELECT count(*) FROM sync_schedules WHERE sourceId=s.id AND enabled=1) AS plans`,
    order: ["CASE WHEN r.status='failed' THEN 0 WHEN r.status='running' THEN 1 ELSE 2 END", 's.name', 's.id'],
  },
  schedule: {
    from: 'sync_schedules p JOIN sync_sources s ON s.id=p.sourceId AND s.deleted=0 LEFT JOIN sync_runs r ON r.id=p.latestId',
    select: `p.*, s.name AS sourceName,s.kind,s.enabled AS sourceEnabled,r.status,r.message,r.ended,r.id AS runId`,
    order: ['-p.enabled', 'coalesce(p.nextAt,0)', 'p.id'],
  },
  run: {
    from: 'sync_runs r JOIN sync_sources s ON s.id=r.sourceId',
    select: `r.id,r.sourceId,r.scheduleId,r.created,r.started,r.ended,r.reason,r.status,r.message,r.phase,r.attempt,r.readyAt,
    json_extract(r.diff,'$.counts') AS counts,
    r.configRev AS revision,s.name,s.kind,s.enabled,s.deleted`,
    order: ['r.created', 'r.id'],
  },
}
export type View = keyof typeof policies
export class SyncStore {
  db: DatabaseSync
  // Standalone sync consumers can run without the knowledge worker. Keep the
  // persisted availability flag independent from the live media task state.
  mediaDocs() {
    const jobs = this.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_media_jobs'")
    const rows = jobs
      ? `SELECT d.*,j.state mediaState,j.message mediaMessage FROM sync_docs d
      LEFT JOIN kb_media_jobs j ON j.source=d.sourceId AND j.doc=d.id AND j.rev=d.revision AND j.state<>'done'`
      : 'SELECT d.*,NULL mediaState,NULL mediaMessage FROM sync_docs d'
    return `(SELECT *,CASE WHEN status<>'error' THEN status WHEN mediaState='failed' THEN 'error'
      WHEN mediaState IS NOT NULL THEN mediaState WHEN error LIKE '图片已保存%' THEN 'waiting' WHEN error LIKE '图片已识别%' THEN 'blank' ELSE status END AS displayStatus
      FROM (${rows}))`
  }
  constructor(db: DatabaseSync) {
    this.db = db
    this.tx(() => {
      this.db.exec(schema)
      installPreferences(this)
      if (!this.one("SELECT 1 FROM pragma_table_info('sync_sources') WHERE name='reconnect'"))
        this.db.exec('ALTER TABLE sync_sources ADD COLUMN reconnect INTEGER')
      if (!this.one("SELECT 1 FROM pragma_table_info('sync_docs') WHERE name='error'")) {
        this.db.exec("ALTER TABLE sync_docs ADD COLUMN error TEXT NOT NULL DEFAULT ''")
        if (this.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_items'"))
          this.db.exec(
            "UPDATE sync_docs SET error=coalesce((SELECT k.error FROM kb_items k JOIN sync_sources s ON s.libraryId=k.libraryId AND s.id=k.sourceId WHERE k.sourceId=sync_docs.sourceId AND k.id=sync_docs.id),'') WHERE status='error'",
          )
      }
      if (!this.one("SELECT 1 FROM pragma_table_info('sync_docs') WHERE name='parserVersion'"))
        this.db.exec("ALTER TABLE sync_docs ADD COLUMN parserVersion TEXT NOT NULL DEFAULT ''")
      if (!this.one("SELECT 1 FROM pragma_table_info('sync_docs') WHERE name='failed'"))
        this.db.exec("ALTER TABLE sync_docs ADD COLUMN failed TEXT NOT NULL DEFAULT ''")
      ensure(this.one('SELECT version FROM sync_version')?.version === 1, '同步数据库版本不兼容')
    })
  }
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const x = fn()
      this.db.exec('COMMIT')
      return x
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params)
  }
  one(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params)
  }
  rows(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params)
  }
  bump(l: string) {
    this.run('INSERT INTO sync_meta VALUES(?,1) ON CONFLICT(libraryId) DO UPDATE SET revision=revision+1', l)
  }
  sequence(l: string): number {
    return this.one('SELECT revision FROM sync_meta WHERE libraryId=?', l)?.revision || 0
  }
  source(l: string, id: string): Source {
    const s = this.one('SELECT * FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0', l, id)
    if (!s) throw new SyncFailure('来源不存在或已删除')
    const config = JSON.parse(s.config)
    delete config.folderId // Ignore legacy taxonomy on an existing source.
    // Older local sources predate this option. Resolve the default on read,
    // without rewriting stored settings or changing Git/script proof inputs.
    if (config.kind === 'local' && config.trustTextPath === undefined) config.trustTextPath = true
    return { ...s, config } as Source
  }
  schedule(l: string, id: string) {
    const p = this.one('SELECT * FROM sync_schedules WHERE libraryId=? AND id=?', l, id)
    if (!p) throw new SyncFailure('计划已删除')
    return { ...p, rule: JSON.parse(p.rule) } as Row
  }
  saveDetails(id: string, changes: Detail[], skips: Detail[]) {
    this.run('DELETE FROM sync_run_files WHERE runId=?', id)
    const stmt = this.db.prepare('INSERT INTO sync_run_files VALUES(?,?,?,?,?,?,?)')
    let i = 0
    for (const group of [changes, skips])
      for (const row of group)
        stmt.run(
          id,
          i++,
          row.kind,
          row.from ?? null,
          row.to,
          row.reason ?? row.note ?? null,
          row.docId ?? null,
        )
  }
  job(l: string, id: string) {
    const r = this.one(
      'SELECT r.*,s.name,s.kind FROM sync_runs r JOIN sync_sources s ON s.id=r.sourceId WHERE r.libraryId=? AND r.id=?',
      l,
      id,
    )
    if (!r) throw new SyncFailure('没有找到本次运行')
    return { ...r, diff: JSON.parse(r.diff || 'null') } as Row
  }
  list(view: View, input: Row, freeze?: { ids?: string[]; except: string[] }) {
    const {
      libraryId: l,
      query = '',
      status = '',
      kind = '',
      sourceId = '',
      scheduleId = '',
      outcome = '',
      limit = 50,
      cursor,
    } = input
    ensure(
      [query, status, kind, sourceId, scheduleId, outcome].every(
        (v) => typeof v === 'string' && v.length <= 256,
      ),
      '请检查筛选条件',
    )
    ensure(Number.isInteger(limit) && limit > 0 && limit <= 100, '每页最多显示 100 条')
    const revision = this.sequence(l)
    const { from, select, order } = policies[view]
    const alias = { run: 'r', schedule: 'p', source: 's' }[view]
    const terms = [alias + '.libraryId=?']
    const values: SQLInputValue[] = [l]
    const add = (term: string, v: string) => {
      terms.push(term)
      values.push(v)
    }
    if (view !== 'run') terms.push('s.deleted=0')
    if (kind) add('s.kind=?', kind)
    if (sourceId) add('s.id=?', sourceId)
    if (scheduleId && view === 'run') {
      terms.push(`r.id IN (SELECT id FROM sync_runs WHERE scheduleId=? UNION
        SELECT runId FROM sync_merged_plans WHERE scheduleId=?)`)
      values.push(scheduleId, scheduleId)
    }
    if (query && view === 'schedule' && !query.includes(' ')) {
      // A single token cannot span the separator. Match each source name
      // once, without joining every nonmatching plan to its source first.
      terms.push(`(instr(lower(p.name),lower(?))>0 OR p.sourceId IN (
        SELECT id FROM sync_sources WHERE libraryId=? AND deleted=0 AND instr(lower(name),lower(?))>0
      ))`)
      values.push(query, l, query)
    } else if (query) {
      const field =
        view === 'schedule'
          ? "p.name||' '||s.name"
          : view === 'run'
            ? "s.name||' '||r.message||' '||r.id"
            : "s.name||' '||json_extract(s.config,'$.location')||' '||coalesce(json_extract(s.config,'$.branch'),'')"
      add('instr(lower(' + field + '), lower(?))>0', query)
    }
    if (status === 'enabled' || status === 'paused') {
      ensure(view !== 'run', '运行状态无效')
      terms.push(alias + '.enabled=' + (status === 'enabled' ? '1' : '0'))
    } else if (status) add('r.status=?', status)
    if (outcome) add('r.status=?', outcome)
    const total =
      view === 'source' && !freeze && input.count
        ? this.one('SELECT count(*) AS n FROM ' + from + ' WHERE ' + terms.join(' AND '), ...values)?.n
        : undefined
    if (freeze) {
      // Filtering the selected IDs before freezing keeps page operations bounded
      // even when the history contains millions of successful runs.
      if (freeze.ids) add(alias + '.id IN (SELECT value FROM json_each(?))', JSON.stringify(freeze.ids))
      if (freeze.except.length)
        add(alias + '.id NOT IN (SELECT value FROM json_each(?))', JSON.stringify(freeze.except))
      if (view === 'run') terms.push("r.status IN ('failed','canceled')")
    }
    const fingerprint = digest(JSON.stringify([view, l, terms, values, limit]))
    if (cursor && !freeze) {
      let seen
      try {
        seen = JSON.parse(Buffer.from(cursor, 'base64url').toString())
      } catch {}
      ensure(
        seen?.key === fingerprint && seen.rev === revision && seen.order?.length === order.length,
        '列表已更新，请返回首页',
      )
      terms.push(
        '(' +
          order.join(',') +
          ')' +
          (view === 'run' ? '<' : '>') +
          '(' +
          order.map(() => '?').join(',') +
          ')',
      )
      values.push(...seen.order)
    }
    const sort = view === 'run' ? ' DESC' : ''
    const sql = ' FROM ' + from + ' WHERE ' + terms.join(' AND ')
    if (freeze) {
      const result = this.rows(
        'SELECT ' +
          alias +
          '.id,' +
          (view === 'run' ? 'r.status' : alias + '.revision') +
          ' AS stamp,s.revision AS sourceRev' +
          sql +
          ' LIMIT 50001',
        ...values,
      )
      ensure(result.length <= 50000, '批量操作超过 5 万条，请缩小范围')
      return { items: result, revision }
    }
    const keys = order.map((value, i) => value + ' AS key' + i).join(',')
    const items = this.rows(
      'SELECT ' +
        select +
        ',' +
        keys +
        sql +
        ' ORDER BY ' +
        order.map((v) => v + sort).join(',') +
        ' LIMIT ?',
      ...values,
      limit + 1,
    )
    let nextCursor
    if (items.length > limit) {
      items.pop()
      nextCursor = Buffer.from(
        JSON.stringify({
          key: fingerprint,
          rev: revision,
          order: order.map((_, i) => items.at(-1)!['key' + i]),
        }),
      ).toString('base64url')
    }
    if (
      view === 'source' &&
      items.length &&
      this.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_items'")
    ) {
      const counts = this.rows(
        `SELECT sourceId,count(*) total,
        count(*) FILTER(WHERE status='available' AND review=0) readable
        FROM kb_items WHERE libraryId=? AND kind='doc' AND status NOT IN ('deleted','excluded','archived','expired','replaced')
        AND sourceId IN (SELECT value FROM json_each(?)) GROUP BY sourceId`,
        l,
        JSON.stringify(items.map((item) => item.id)),
      )
      const bySource = new Map(counts.map((row) => [row.sourceId, row]))
      for (const item of items) {
        const count = bySource.get(item.id)
        item.readable = count?.readable || 0
        item.documents = count?.total || 0
      }
    }
    for (const item of items) {
      if (view === 'run' && item.counts) item.counts = JSON.parse(item.counts)
      if (view === 'schedule') item.rule = JSON.parse(item.rule)
      order.forEach((_, i) => delete item['key' + i])
    }
    return { items, nextCursor, revision, total, countState: total === undefined ? 'unknown' : 'exact' }
  }
}
