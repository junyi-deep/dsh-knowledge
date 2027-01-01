import { Automatic } from './automatic.ts'
import { progress } from './progress.ts'
import { priority, demandTable } from '../core/demand.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { needsParser } from './formats.ts'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { scan, formatOf } from './files.ts'
import { revisionInspector } from './continuity.ts'
import { compare, prepare, type Decision, type Diff, type Mapping, type Detail } from './collect.ts'
import { SyncStore, type Row } from './store.ts'
import { pullGit, pullWiki } from './remote.ts'
import { upcoming, type Timing } from './time.ts'
import { ensure, SyncFailure } from './process.ts'
import { digest, type Environment, type RecordData, type Source } from './types.ts'
import { clearStage, stageFor, libraryRoot, storage } from './storage.ts'

const storageColumns = [
  'id',
  'key',
  'revision',
  'hash',
  'identity',
  'remote',
  'title',
  'location',
  'path',
  'url',
  'status',
  'metadata',
  'parserVersion',
  'failed',
  'error',
] as const
const upsert =
  'INSERT INTO sync_docs(sourceId,' +
  storageColumns.join(',') +
  ') VALUES(?,' +
  storageColumns.map(() => '?').join(',') +
  ') ON CONFLICT(sourceId,id) DO UPDATE SET ' +
  storageColumns.map((c) => c + '=excluded.' + c).join(',')
const unknownScript = '脚本执行结果不明，请核对外部记录后再同步'
const day = 86400000
export function describeFailure(err: unknown) {
  if (err instanceof SyncFailure) return err.message
  const code = (err as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT') return '文件或目录不可用，请检查挂载与来源位置'
  if (code === 'EACCES' || code === 'EPERM') return '没有访问权限，请检查目录或凭据'
  if (code === 'ENOSPC') return '磁盘空间不足'
  return '操作未完成，请检查来源配置和数据目录'
}

type Job = { controller: AbortController; finished: Promise<void>; sourceId: string }
export class Runner {
  db: SyncStore
  env: Environment
  private active = new Map<string, Job>()
  private timer?: NodeJS.Timeout
  private running = false
  private automatic: Automatic
  private lastLibrary = ''
  private lastCleanup = 0
  private starting?: Promise<void>
  constructor(env: Environment, store: SyncStore) {
    this.env = env
    this.db = store
    demandTable(env.db)
    this.automatic = new Automatic(store, env, () => this.wake())
  }
  private held(sourceId: string) {
    return this.db.one('SELECT runId FROM sync_holds WHERE sourceId=?', sourceId)?.runId
  }
  private hold(row: Row) {
    this.db.run('INSERT OR REPLACE INTO sync_holds VALUES(?,?)', row.sourceId, row.id)
    this.db.run(
      "UPDATE sync_runs SET status=CASE WHEN status='canceled' THEN status ELSE 'failed' END,message=?,ended=? WHERE id=?",
      unknownScript,
      Date.now(),
      row.id,
    )
    this.db.run(
      "UPDATE sync_runs SET status='canceled',message=?,ended=? WHERE sourceId=? AND status='queued'",
      unknownScript,
      Date.now(),
      row.sourceId,
    )
    this.db.run('UPDATE sync_sources SET latestId=? WHERE id=?', row.id, row.sourceId)
    this.db.bump(row.libraryId)
  }
  start() {
    if (this.running) return
    this.running = true
    // The profile writer lock belongs to the Host. Any leases from an earlier
    // writer are now stale. Do not replay arbitrary scripts before revalidation.
    this.db.tx(() => {
      for (const row of this.db.rows("SELECT id,sourceId,libraryId FROM sync_runs WHERE status='running'")) {
        if (this.db.one("SELECT 1 FROM sync_sources WHERE id=? AND kind='wiki'", row.sourceId)) {
          this.hold(row)
          continue
        }
        const queued = this.db.one(
          "SELECT id FROM sync_runs WHERE status='queued' AND sourceId=?",
          row.sourceId,
        )
        this.db.run('UPDATE sync_sources SET lease=lease+1 WHERE id=?', row.sourceId)
        this.db.run(
          'UPDATE sync_runs SET status=?,readyAt=?,message=?,ended=? WHERE id=?',
          queued ? 'canceled' : 'queued',
          Date.now(),
          queued ? '已合并后续同步' : '宿主恢复后重新领取',
          queued ? Date.now() : null,
          row.id,
        )
        this.db.bump(row.libraryId)
      }
    })
    this.withdrawPaused()
    this.starting = clearStage(this.env)
      .catch(() => {})
      .then(() => {
        this.starting = undefined
        this.wake()
      })
  }
  busy() {
    return (
      !!this.starting ||
      !!this.active.size ||
      !!this.db.one('SELECT 1 FROM sync_batch_sources WHERE runId IS NULL AND skipped IS NULL LIMIT 1') ||
      // Match the partial sync_one_writer index so migration checks don't
      // traverse a large history of finished jobs.
      !!this.db.one(
        "SELECT 1 FROM sync_runs WHERE status IN ('running','queued') AND (status='running' OR readyAt<=?) LIMIT 1",
        Date.now(),
      )
    )
  }
  async close() {
    this.running = false
    this.automatic.close()
    clearTimeout(this.timer)
    await this.starting
    const jobs = [...this.active.values()]
    for (const job of jobs) job.controller.abort()
    await Promise.allSettled(jobs.map((job) => job.finished))
  }
  stopSource(id: string) {
    for (const job of this.active.values()) if (job.sourceId === id) job.controller.abort()
    this.db.run(
      "UPDATE sync_runs SET status='canceled',ended=?,message='来源已修改或停用' WHERE sourceId=? AND status IN ('queued','running')",
      Date.now(),
      id,
    )
  }
  cancel(l: string, id: string) {
    const row = this.db.job(l, id)
    ensure(['queued', 'running'].includes(row.status), '运行已结束，不能再取消')
    this.active.get(id)?.controller.abort()
    this.db.run(
      "UPDATE sync_runs SET status='canceled',ended=?,message='已取消' WHERE libraryId=? AND id=?",
      Date.now(),
      l,
      id,
    )
    this.db.bump(l)
    this.wake()
    return { id }
  }
  reinclude(l: string, id: string) {
    if (!this.db.one('SELECT 1 FROM sync_reinclude WHERE sourceId=?', id)) return
    const source = this.db.source(l, id)
    const paused = this.db.one(
      'SELECT count(*) n,sum(enabled) active FROM sync_schedules WHERE sourceId=?',
      id,
    )
    let message = !source.enabled
      ? '来源已停用'
      : !source.proof || source.reconnect != null
        ? '等待重新连接'
        : source.config.kind === 'wiki'
          ? '请单独执行脚本核对原件'
          : paused?.n && !paused.active
            ? '计划已暂停，请单独同步'
            : ''
    if (!message) {
      // A queued scan has not read exclusions yet. A running one may already
      // have passed these files, so share a single follow-up across requests.
      try {
        if (!this.db.one("SELECT 1 FROM sync_runs WHERE sourceId=? AND status='queued'", id))
          this.enqueue(source, 'reinclude')
      } catch (e) {
        message = describeFailure(e)
      }
    }
    if (message) this.db.run('UPDATE sync_reinclude SET message=? WHERE sourceId=?', message, id)
    this.db.bump(l)
  }
  review(source: Source, held: string, skip: boolean) {
    ensure(
      source.config.kind === 'wiki' && !!held && this.held(source.id) === held && !this.active.has(held),
      '记录已变更，请重新核对',
    )
    this.db.run('DELETE FROM sync_holds WHERE sourceId=?', source.id)
    this.db.run(
      "UPDATE sync_runs SET status='canceled',message=? WHERE id=?",
      skip ? '已核对，跳过本次' : '已核对，另行执行一次',
      held,
    )
    this.db.bump(source.libraryId)
    this.wake()
  }
  enqueue(source: Source, reason: string, plan?: Row, due?: number, decision?: Decision) {
    ensure(source.enabled && source.proof, '来源已停用或需要重新确认')
    const now = Date.now()
    const held = this.held(source.id)
    if (held) {
      if (this.active.has(held)) return { id: held, merged: true }
      throw new SyncFailure(unknownScript)
    }
    // Repeated clicks on the same run do not queue a second script or full scan.
    if (!due && !decision && (reason === 'manual' || reason === 'initial' || reason === 'batch')) {
      const active = this.db.one("SELECT id FROM sync_runs WHERE sourceId=? AND status='running'", source.id)
      if (active) return { id: active.id, merged: true }
    }
    if (plan && due) {
      const old = this.db.one(
        'SELECT runId FROM sync_triggers WHERE scheduleId=? AND scheduledAt=?',
        plan.id,
        due,
      )
      if (old) return { id: old.runId, merged: true }
    }
    const queued = this.db.one("SELECT id FROM sync_runs WHERE sourceId=? AND status='queued'", source.id)
    const id = queued?.id || randomUUID()
    ensure(!queued || !decision, '已有任务在排队，请稍后确认')
    if (!queued) {
      this.db.run(
        `INSERT INTO sync_runs(id,libraryId,sourceId,scheduleId,reason,status,created,scheduledAt,readyAt,configRev,retries,decision)
        VALUES(?,?,?,?,?,'queued',?,?,?,?,?,?)`,
        id,
        source.libraryId,
        source.id,
        plan?.id ?? null,
        reason,
        now,
        due ?? null,
        now,
        source.revision,
        plan?.rule.retries ?? 3,
        decision ? JSON.stringify(decision) : null,
      )
    } else if (!due && reason !== 'batch') {
      this.db.run(
        "UPDATE sync_runs SET readyAt=CASE WHEN message LIKE '%限流%' THEN readyAt ELSE ? END,reason=? WHERE id=?",
        now,
        reason,
        id,
      )
    }
    if (plan) {
      if (due) this.db.run('INSERT INTO sync_triggers VALUES(?,?,?)', plan.id, due, id)
      if (queued) this.db.run('INSERT OR IGNORE INTO sync_merged_plans VALUES(?,?)', plan.id, id)
      this.db.run('UPDATE sync_schedules SET latestId=? WHERE id=?', id, plan.id)
    }
    this.db.run('UPDATE sync_sources SET latestId=? WHERE id=?', id, source.id)
    this.db.bump(source.libraryId)
    this.wake()
    return { id, merged: !!queued }
  }
  // A merged manual request survives a pause. A run triggered solely by
  // schedules is withdrawn only when none of its original schedules remain.
  withdrawPaused() {
    const rows = this.db.rows(`SELECT id,libraryId FROM sync_runs r
      WHERE status='queued' AND (
        (reason IN ('schedule','catchup')
         AND NOT EXISTS(SELECT 1 FROM sync_schedules p WHERE p.sourceId=r.sourceId AND p.enabled=1
          AND (p.id=r.scheduleId OR p.id IN (SELECT scheduleId FROM sync_merged_plans WHERE runId=r.id))))
        OR (reason IN ('batch','reinclude') AND EXISTS(SELECT 1 FROM sync_schedules p WHERE p.sourceId=r.sourceId)
         AND NOT EXISTS(SELECT 1 FROM sync_schedules p WHERE p.sourceId=r.sourceId AND p.enabled=1)))`)
    for (const row of rows) {
      this.db.run(
        "UPDATE sync_runs SET status='canceled',ended=?,message='计划已暂停或移除' WHERE id=?",
        Date.now(),
        row.id,
      )
      this.db.bump(row.libraryId)
    }
  }
  private due(now: number) {
    const list = this.db.rows(
      `SELECT p.* FROM sync_schedules p JOIN sync_sources s ON p.sourceId=s.id
     WHERE p.enabled=1 AND s.enabled=1 AND s.deleted=0 AND NOT EXISTS(SELECT 1 FROM sync_holds WHERE sourceId=s.id) AND p.nextAt<=? ORDER BY p.nextAt,p.id LIMIT 64`,
      now,
    )
    for (const plan of list) {
      const source = this.db.source(plan.libraryId, plan.sourceId)
      const rule: Timing = JSON.parse(plan.rule)
      const at = plan.nextAt
      const every = rule.minutes * 60000
      const next =
        rule.kind === 'interval'
          ? at + (Math.floor((now - at) / every) + 1) * every
          : upcoming(rule, now, 1)[0]
      const missed = now - at >= 60000
      if (!missed || rule.catchUp)
        this.enqueue(source, missed ? 'catchup' : 'schedule', { ...plan, rule }, at)
      this.db.run('UPDATE sync_schedules SET nextAt=? WHERE id=?', next, plan.id)
      this.db.bump(plan.libraryId)
    }
  }
  private next(now: number) {
    const rows = this.db.rows(
      `SELECT r.* FROM sync_runs r WHERE status='queued' AND readyAt<=?
      AND NOT EXISTS (SELECT 1 FROM sync_runs a WHERE a.sourceId=r.sourceId AND a.status='running')
      ORDER BY (r.created<?) DESC,${priority('r.libraryId', 'r.sourceId')} DESC,
        (r.libraryId=?), (r.reason='initial') DESC,r.created LIMIT 64`,
      now,
      now - 120000,
      this.lastLibrary,
    )
    const eligible = rows.filter((row) => ![...this.active.values()].some((a) => a.sourceId === row.sourceId))
    return eligible[0]
  }
  private take(row: Row) {
    const source = this.db.source(row.libraryId, row.sourceId)
    if (
      !source.enabled ||
      source.revision !== row.configRev ||
      !source.proof ||
      !this.env.hasLibrary(source.libraryId)
    ) {
      this.cancel(row.libraryId, row.id)
      return
    }
    this.lastLibrary = row.libraryId
    this.db.tx(() => {
      this.db.run('UPDATE sync_sources SET lease=lease+1 WHERE id=?', source.id)
      source.lease++
      this.db.run(
        "UPDATE sync_runs SET status='running',attempt=attempt+1,started=?,lease=?,phase='读取',message='' WHERE id=?",
        Date.now(),
        source.lease,
        row.id,
      )
      this.db.bump(row.libraryId)
    })
    const controller = new AbortController()
    const finished = this.perform(source, row, controller.signal).finally(() => {
      this.active.delete(row.id)
      this.wake()
    })
    this.active.set(row.id, { sourceId: source.id, controller, finished })
    void finished.catch(() => {})
  }
  // The panel submits one durable scope. Dispatch bounded chunks on the host so
  // closing it cannot interrupt a batch or change the sources in that scope.
  private dispatch(now: number) {
    const rows = this.db.rows(`SELECT b.*,s.enabled,s.kind,s.reconnect,s.revision currentRevision,s.deleted,
      s.proof<>'' verified,
      EXISTS(SELECT 1 FROM sync_holds WHERE sourceId=b.sourceId) held,
      EXISTS(SELECT 1 FROM sync_schedules WHERE sourceId=b.sourceId) AND
      NOT EXISTS(SELECT 1 FROM sync_schedules WHERE sourceId=b.sourceId AND enabled=1) paused
      FROM sync_batch_sources b LEFT JOIN sync_sources s ON s.libraryId=b.libraryId AND s.id=b.sourceId
      WHERE b.runId IS NULL AND b.skipped IS NULL ORDER BY b.created LIMIT 50`)
    for (const t of rows) {
      let reason =
        t.deleted || t.currentRevision !== t.revision
          ? '来源已变更'
          : !t.verified || t.reconnect != null
            ? '待重连'
            : !t.enabled
              ? '已停用'
              : t.held
                ? '脚本结果待核对'
                : !t.named && (t.paused || t.kind === 'wiki')
                  ? '脚本或已暂停来源需逐项勾选'
                  : ''
      let runId
      if (!reason) {
        try {
          runId = this.enqueue(this.db.source(t.libraryId, t.sourceId), t.named ? 'manual' : 'batch').id
        } catch (err) {
          reason = describeFailure(err)
        }
      }
      this.db.run(
        'UPDATE sync_batch_sources SET skipped=?,runId=? WHERE batch=? AND sourceId=?',
        reason || null,
        runId || null,
        t.batch,
        t.sourceId,
      )
      this.db.bump(t.libraryId)
    }
    return rows.length === 50 ? now + 20 : Infinity
  }
  private tick() {
    if (!this.running) return
    const now = Date.now()
    let delay = 60000
    try {
      const automatic = this.db.tx(() => {
        const next = this.automatic.tick(now, (source) => this.enqueue(source, 'automatic'))
        this.due(now)
        return Math.min(next, this.dispatch(now))
      })
      delay = Math.min(delay, automatic - now)
      while (this.active.size < 3) {
        const row = this.next(now)
        if (!row) break
        this.take(row)
      }
      if (now - this.lastCleanup > day) {
        this.db.tx(() => {
          this.db.run(
            'DELETE FROM sync_batch_sources WHERE created<? AND (skipped IS NOT NULL OR runId IS NOT NULL)',
            now - day,
          )
          this.db.run('DELETE FROM sync_requests WHERE created<?', now - 30 * day)
          this.db.run('DELETE FROM sync_triggers WHERE scheduledAt<?', now - 30 * day)
          this.db.run(
            `UPDATE sync_runs SET diff=NULL WHERE diff IS NOT NULL AND (ended<? OR id IN
            (SELECT id FROM sync_runs WHERE diff IS NOT NULL ORDER BY created DESC LIMIT -1 OFFSET 3000))`,
            now - 30 * day,
          )
        })
        this.lastCleanup = now
      }
      const next = this.db.one(`SELECT p.nextAt FROM sync_schedules p JOIN sync_sources s ON s.id=p.sourceId
        WHERE p.enabled=1 AND s.enabled=1 AND s.deleted=0 AND NOT EXISTS(SELECT 1 FROM sync_holds WHERE sourceId=s.id) ORDER BY p.nextAt,p.id LIMIT 1`)
      const queued = this.db.one(
        "SELECT readyAt FROM sync_runs WHERE status='queued' AND readyAt>? ORDER BY readyAt LIMIT 1",
        now,
      )
      delay = Math.max(
        1,
        Math.min(delay, (next?.nextAt ?? Infinity) - Date.now(), (queued?.readyAt ?? Infinity) - Date.now()),
      )
    } catch {
      delay = 5000
    }
    this.wake(delay)
  }
  wake(delay = 0) {
    if (!this.running) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.tick(), delay)
    this.timer.unref()
  }
  // Keep tombstones even for a page we have never seen. For opaque provider IDs,
  // replaying an older committed revision must not undo a more recent deletion.
  private commitWikiVersions(sourceId: string, rows: RecordData[]) {
    const latest = this.db.db.prepare(
      'SELECT revision,hash FROM sync_wiki_versions WHERE sourceId=? AND key=? ORDER BY sequence DESC LIMIT 1',
    )
    const insert = this.db.db.prepare(
      'INSERT OR IGNORE INTO sync_wiki_versions(sourceId,key,revision,hash) VALUES(?,?,?,?)',
    )
    for (const row of rows) {
      const revision = row.remote!
      const last = latest.get(sourceId, row.key)
      if (last?.revision === revision) {
        ensure(last.hash === row.hash, '同一拉取脚本修订对应不同内容或删除操作')
        continue
      }
      if (last && /^\d+$/.test(String(last.revision)) && /^\d+$/.test(revision)) {
        ensure(BigInt(revision) > BigInt(String(last.revision)), '拉取脚本修订号回退，请核查上游版本')
      }
      ensure(
        insert.run(sourceId, row.key, revision, row.hash).changes,
        '拉取脚本事件顺序错误，请检查上游游标',
      )
    }
  }
  private async perform(source: Source, row: Row, signal: AbortSignal) {
    const { libraryId: l, config } = source
    const { ingest } = this.env
    let stage: string | undefined
    let uncommitted: Awaited<ReturnType<typeof prepare>> | undefined
    let details: Detail[] = [],
      skips: Detail[] = []
    let phase = '检查来源',
      diff: Diff | undefined
    try {
      const paths = await storage(this.env, l)
      const checkLibrary = () =>
        ensure(libraryRoot(this.env, l) === paths.libraryDir, '知识库目录已变更，请重新同步')
      signal.throwIfAborted()
      const blocked = this.env.exclusions?.(l, source.id) || []
      const blockedIds = new Set(blocked.map((p) => p.id)),
        keys = new Set(blocked.map((p) => p.key))
      const identities = new Set(blocked.map((p) => p.identity).filter(Boolean))
      const mappings = this.db.rows(
        'SELECT * FROM ' + this.db.mediaDocs() + ' WHERE sourceId=?',
        source.id,
      ) as Mapping[]
      const previous = mappings.filter((p) => !blockedIds.has(p.id))
      const pending = new Set(
        this.db.rows('SELECT id FROM sync_reinclude WHERE sourceId=?', source.id).map((r) => r.id),
      )
      const credential = config.credential ? await this.env.resolveCredential(config.credential) : undefined
      ensure(!config.credential || credential, '凭据未配置，请检查凭据引用')
      signal.throwIfAborted()
      const ctx = {
        ...paths,
        source,
        signal,
        credential,
        hashes:
          config.kind === 'git'
            ? new Map(
                previous
                  .filter((p) => p.status === 'available' && !needsParser(formatOf(p.key), p.parserVersion))
                  .map((p) => [p.key + '\0' + p.identity, p.hash]),
              )
            : undefined,
      }
      if (config.kind !== 'local')
        ensure(this.env.hasRoom?.(l, this.active.size <= 1) !== false, '磁盘空间不足')
      phase = '拉取'
      if (config.kind !== 'local') stage = stageFor(this.env, row.id, paths.cachePath('staging', row.id))
      let snapshot = await (config.kind === 'local'
        ? scan(ctx, revisionInspector(this.env, source, previous))
        : config.kind === 'wiki'
          ? pullWiki({
              ...ctx,
              runId: row.id,
              beforeScript: () => {
                this.db.run('INSERT INTO sync_holds VALUES(?,?)', source.id, row.id)
              },
            })
          : pullGit({ ...ctx, runId: row.id }))
      if (config.kind === 'local') {
        const present = new Set(snapshot.rows.map((r) => r.key))
        const absent = previous.filter((p) => p.status !== 'deleted' && !present.has(p.key))
        if (absent.length) {
          // A rename or editor's replace can transiently remove a file.
          // Re-scan the full authorized scope after the save has settled.
          await delay(350, undefined, { signal })
          const stable = await scan(ctx, revisionInspector(this.env, source, previous))
          ensure(stable.device === snapshot.device, '扫描期间来源设备变化，请重新连接')
          snapshot = stable
        }
        const device = this.db.one('SELECT device FROM sync_devices WHERE sourceId=?', source.id)
        ensure(!device || device.device === snapshot.device, '来源设备已变化，请重新连接原设备或添加新来源')
      }
      const restoring = new Set<string>()
      if (pending.size) {
        const keysSeen = new Set<string>(),
          identitiesSeen = new Set<string>()
        for (const file of snapshot.rows) {
          if (file.removed) continue
          keysSeen.add(file.key)
          if (file.previous && !file.uncertain) keysSeen.add(file.previous)
          if (file.identity && config.kind === 'local') identitiesSeen.add(file.identity)
        }
        for (const p of mappings) {
          if (
            !blockedIds.has(p.id) ||
            !pending.has(p.id) ||
            (!keysSeen.has(p.key) && !identitiesSeen.has(p.identity))
          )
            continue
          restoring.add(p.id)
          keys.delete(p.key)
          identities.delete(p.identity)
          previous.push({ ...p, status: 'missing' })
        }
      }
      const moves = new Map<string, string>()
      if (config.kind === 'git' && blocked.length) {
        const present = new Set(snapshot.rows.map((r) => r.key))
        for (const r of snapshot.rows) {
          if (
            r.previous &&
            !r.uncertain &&
            keys.has(r.previous) &&
            !keys.has(r.key) &&
            !present.has(r.previous)
          ) {
            moves.set(r.previous, r.key)
            keys.add(r.key)
          }
        }
      }
      if (blocked.length)
        snapshot.rows = snapshot.rows.filter(
          (r) => !keys.has(r.key) && !(config.kind === 'local' && r.identity && identities.has(r.identity)),
        )
      phase = '核对'
      const guard = this.env.continuityGuards?.bind(this.env, l)
      const result = compare(
        source,
        previous,
        snapshot,
        row.decision ? JSON.parse(row.decision) : undefined,
        guard,
        !!this.env.retryMedia,
      )
      diff = result.diff
      details = result.details
      skips = snapshot.skippedItems || []
      ensure(!diff.confirmation, '来源变化需要确认，请查看差异')
      // A complete, ordered batch can revoke an old reader before slow
      // extraction. Keep the cursor, new labels and content for final commit.
      let expectedExclusions = JSON.stringify(blocked)
      const checkRun = () => {
        signal.throwIfAborted()
        ensure(
          JSON.stringify(this.env.exclusions?.(l, source.id) || []) === expectedExclusions,
          '排除范围已变化，请重新同步',
        )
        const actual = this.db.source(l, source.id),
          job = this.db.job(l, row.id)
        ensure(
          actual.lease === source.lease &&
            actual.revision === job.configRev &&
            actual.enabled &&
            this.env.hasLibrary(l),
          '来源已更改，已阻止旧任务提交',
        )
        ensure(job.status === 'running' && job.lease === source.lease, '本次执行已失效')
      }
      if (config.kind === 'wiki')
        this.db.tx(() => {
          checkRun()
          this.commitWikiVersions(source.id, snapshot.rows)
          for (const { old, file, status } of result.changes) {
            if (!old) continue
            if (status === 'available') this.env.restrictUpstream?.(source, old.id, file)
            // Commit the tombstone with the event order, even if the rest of
            // the batch is interrupted. A later upsert gets a fresh identity.
            if (status === 'deleted' && old.status !== 'deleted') {
              ingest({ ...old, libraryId: l, sourceId: source.id, status, text: '' })
              this.db.run(
                "UPDATE sync_docs SET status='deleted',remote=? WHERE sourceId=? AND id=?",
                file.remote || old.remote,
                source.id,
                old.id,
              )
            }
          }
          // Removed, protected delta originals are now excluded too.
          expectedExclusions = JSON.stringify(this.env.exclusions?.(l, source.id) || [])
        })
      this.db.run("UPDATE sync_runs SET phase='提取' WHERE id=?", row.id)
      phase = '提取'
      checkLibrary()
      stage = stageFor(this.env, row.id, paths.cachePath('staging', row.id))
      if (config.kind === 'local' && result.changes.some((c) => c.newRevision))
        ensure(this.env.hasRoom?.(l, this.active.size <= 1) !== false, '磁盘空间不足')
      const parse = progress(this.db, row.id, source, result.changes.filter((c) => c.newRevision).length)
      const docs = await prepare(
        source,
        result.changes,
        diff,
        paths.libraryDir,
        stage,
        signal,
        details,
        this.env.prepareVersion,
        this.env.publishedOriginal,
        parse,
      )
      uncommitted = docs
      phase = '提交'
      signal.throwIfAborted()
      checkLibrary()
      paths.cachePath('staging', row.id)
      this.db.tx(() => {
        checkRun()
        for (const [from, to] of moves) {
          ensure(
            this.db.run(
              "UPDATE sync_docs SET key=? WHERE sourceId=? AND key=? AND status='deleted'",
              to,
              source.id,
              from,
            ).changes === 1,
            '排除范围已变化，请重新同步',
          )
        }
        if (snapshot.device)
          this.db.run('INSERT OR IGNORE INTO sync_devices VALUES(?,?)', source.id, snapshot.device)
        // A tag, grant or manual revision can change while extraction awaits
        // I/O. Recheck within the write transaction, before any item is ingested.
        if (result.ids.length) {
          const current = this.db.rows(
            'SELECT id,key,revision,status,hash,identity FROM sync_docs WHERE sourceId=? AND id IN (SELECT value FROM json_each(?))',
            source.id,
            JSON.stringify(result.ids),
          )
          const latest = guard?.(result.ids)
          ensure(
            current.length === result.ids.length &&
              current.every((doc) => {
                const old = result.risks.get(doc.id)
                return (
                  old &&
                  old.key === doc.key &&
                  old.revision === doc.revision &&
                  (restoring.has(doc.id) ? doc.status === 'deleted' : old.status === doc.status) &&
                  old.hash === doc.hash &&
                  old.identity === doc.identity &&
                  latest?.get(doc.id) === result.guards?.get(doc.id)
                )
              }),
            '资料版本、标签、说明或授权已变化，请重新同步',
          )
        }
        if (config.kind === 'wiki') {
          this.db.run('DELETE FROM sync_holds WHERE sourceId=? AND runId=?', source.id, row.id)
        }
        const statement = this.db.db.prepare(upsert)
        for (const { mapping, item, body, inline, checksum } of docs) {
          const encoded = body ? readFileSync(body, 'utf8') : inline
          if (body) ensure(encoded && digest(encoded) === checksum, '同步期间暂存文件发生变化，请重试')
          if (restoring.has(item.id)) item.reincluding = item.restoring = true
          if (mapping.failed) item.failedMapping = mapping
          if (config.kind !== 'wiki' || mapping.status !== 'deleted')
            ingest(encoded ? { ...item, ...JSON.parse(encoded), runId: row.id } : item)
          if (mapping.status === 'deleted' && config.kind !== 'wiki') mapping.key = '.retired/' + mapping.id
          if (mapping.status === 'error') {
            const prior = this.db.one(
              "SELECT 1 FROM sync_docs WHERE sourceId=? AND id=? AND status='available'",
              source.id,
              mapping.id,
            )
            if (prior) {
              this.db.run(
                'UPDATE sync_docs SET failed=?,error=? WHERE sourceId=? AND id=?',
                mapping.failed || '',
                '新版提取失败，暂用上次有效版本。' + mapping.error,
                source.id,
                mapping.id,
              )
              continue
            }
          }
          statement.run(source.id, ...storageColumns.map((c) => mapping[c] ?? ''))
        }
        if (config.kind === 'git')
          this.db.run(
            `INSERT INTO sync_auto(sourceId,changedAt) VALUES(?,?)
          ON CONFLICT(sourceId) DO UPDATE SET changedAt=excluded.changedAt WHERE ?`,
            source.id,
            Date.now(),
            +(snapshot.cursor !== source.cursor),
          )
        this.db.run('UPDATE sync_sources SET cursor=? WHERE id=?', snapshot.cursor ?? null, source.id)
        if (pending.size)
          this.db.run(
            `UPDATE sync_reinclude SET message=? WHERE sourceId=? AND id IN (SELECT value FROM json_each(?))`,
            snapshot.full ? '未找到原件，请核对位置与收录范围' : '本次增量未返回原件，等待核对',
            source.id,
            JSON.stringify([...pending]),
          )
        this.env.sourceCommitted?.(source, snapshot.cursor, snapshot.rows)
        const retried =
          row.decision && JSON.parse(row.decision).retryErrors ? this.env.retryMedia?.(l, source.id) : 0
        const count = docs.length
        const msg = [
          count ? count + ' 份变更' : '无变更',
          parse.reused ? '复用 ' + parse.reused + ' 份提取结果' : '',
          retried ? retried + ' 份识别任务已排队' : '',
          diff!.counts['待识别'] ? diff!.counts['待识别'] + ' 张图片待识别' : '',
          diff!.counts['提取失败'] ? diff!.counts['提取失败'] + ' 份提取失败' : '',
          diff!.unchanged ? diff!.unchanged + ' 份未变化' : '',
          diff!.unchangedErrors ? diff!.unchangedErrors + ' 份上次失败未重试' : '',
          snapshot.skipped ? '跳过 ' + snapshot.skipped + ' 项' : '',
        ]
          .filter(Boolean)
          .join('，')
        this.db.saveDetails(row.id, details, skips)
        this.db.run(
          "UPDATE sync_runs SET status='success',phase='完成',ended=?,message=?,diff=? WHERE id=?",
          Date.now(),
          msg,
          JSON.stringify(diff),
          row.id,
        )
        this.db.bump(l)
      })
      uncommitted = undefined
    } catch (err) {
      const job = this.db.one('SELECT status,attempt,retries FROM sync_runs WHERE id=?', row.id)
      if (this.held(source.id) === row.id && !diff?.confirmation) {
        this.db.tx(() => this.hold(row))
        return
      }
      if (diff?.confirmation)
        this.db.run('DELETE FROM sync_holds WHERE sourceId=? AND runId=?', source.id, row.id)
      if (job?.status !== 'running') return
      // On shutdown leave the durable lease for recovery. User cancellation
      // changes the row before aborting so it never enters this branch.
      if (signal.aborted) return
      const reason = describeFailure(err)
      const unavailable = /不可用|设备已变化|空间不足|没有访问权限|凭据未配置|认证失败/.test(reason)
      const transient =
        (err instanceof SyncFailure && err.retry) ||
        /准备期间文件已更新|排除范围已变化|扫描期间根目录发生变化/.test(reason)
      const retry =
        (unavailable || (transient && job.attempt <= job.retries)) &&
        !this.db.one("SELECT id FROM sync_runs WHERE sourceId=? AND status='queued'", source.id)
      const now = Date.now()
      const state = retry ? 'queued' : 'failed'
      const msg = retry ? '自动等待 · ' + reason : reason
      const delay = job.attempt <= job.retries ? 2000 * 2 ** (job.attempt - 1) : 60000
      const next =
        now +
        Math.trunc(Math.max(delay, err instanceof SyncFailure ? err.retryAfter : 0) * (1 + Math.random() / 3))
      this.db.tx(() => {
        if (diff)
          this.db.saveDetails(
            row.id,
            details.map(({ docId, ...entry }) => entry),
            skips,
          )
        this.db.run(
          'UPDATE sync_runs SET status=?,message=?,phase=?,ended=?,readyAt=?,diff=? WHERE id=?',
          state,
          msg,
          phase,
          retry ? null : now,
          next,
          diff ? JSON.stringify(diff) : null,
          row.id,
        )
        if (retry) this.withdrawPaused()
        this.db.bump(l)
      })
    } finally {
      if (uncommitted)
        for (const { item } of uncommitted) await item.preparedVersion?.discard().catch(() => {})
      if (stage) await clearStage(this.env, row.id, stage).catch(() => {})
    }
  }
}
