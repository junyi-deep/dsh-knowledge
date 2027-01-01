import { undoWindow } from '../shared/retention.ts'
import { intakeConfig, distinctName, coverage } from './intake.ts'
import { onSourceSave, editPreference, readPreferences, preferences, saveChoice } from './preferences.ts'
import { contentCounts } from './code.ts'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import { SyncStore, type Row, type View } from './store.ts'
import { Runner, describeFailure } from './runner.ts'
import { ensure, SyncFailure } from './process.ts'
import { configuration, digest, type Environment, type Source, type Snapshot } from './types.ts'
import { accepts, checkedLocal, scan, skipReasons } from './files.ts'
import { checkGit, pullGit, pullWiki, wikiProof } from './remote.ts'
import { timing, upcoming } from './time.ts'
import { storage, externalPath } from './storage.ts'
import {
  sourceFiles,
  runFiles,
  openDocument,
  inspectLocal,
  recognizeDocument,
  checkedDocument,
} from './details.ts'
import { ocrStatus } from './ocr.ts'
import { wordStatus } from './word.ts'
import type { Mapping } from './collect.ts'

const label = z.string().trim().min(1).max(100)
const idField = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const guard = (row: Row, input: Row) =>
  ensure(row.revision === input.expectedRevision, '数据已更新，请刷新后重新操作')
const checkView = (view: string) => ensure(['source', 'schedule', 'run'].includes(view), '列表类型无效')
const writes = new Set([
  'source.save',
  'source.sync',
  'source.preference',
  'source.rename',
  'source.change',
  'schedule.save',
  'schedule.change',
  'run.start',
  'run.skip',
  'run.retry',
  'run.cancel',
  'schedule.batch',
  'run.batch',
])

function intakeEntry(raw: Row) {
  const config = intakeConfig(raw)
  if (config.kind === 'git') checkGit(config, true)
  // No credentials, approval tokens, or inferred branch from a scan.
  const { location, kind, branch, subdir, include, exclude } = config
  return {
    config,
    input: JSON.stringify({ location, commits: kind === 'git', branch, subdir, include, exclude }),
  }
}

export function createSync(env: Environment) {
  const db = new SyncStore(env.db)
  const runner = new Runner(env, db)
  const tickets = new Map<string, { expires: number; libraryId: string; data: Row; action: string }>()
  const requests = new Map<AbortController, Promise<void>>()
  let closed = false
  function issue(l: string, action: string, data: Row) {
    for (const [key, value] of tickets) if (Date.now() > value.expires) tickets.delete(key)
    ensure(tickets.size < 128, '待处理请求过多，请稍后再试')
    const token = randomUUID()
    tickets.set(token, { expires: Date.now() + 300000, libraryId: l, action, data })
    return token
  }
  function lookup(l: string, token: string, action: string) {
    const t = tickets.get(token)
    if (!t || t.libraryId !== l || t.action !== action || t.expires <= Date.now())
      throw new SyncFailure('操作确认已失效，请重新检查')
    return t.data
  }
  // A saved plan is permission to run a particular script. Neither a
  // successful manual run nor an imported plan grants background execution.
  function requiresScheduleConsent(old: Source | undefined, source: Source) {
    return (
      source.config.kind === 'wiki' &&
      !!old &&
      !!db.one('SELECT 1 FROM sync_schedules WHERE sourceId=?', source.id) &&
      requiresExecutionConsent(old, source)
    )
  }
  function requiresExecutionConsent(old: Source | undefined, source: Source) {
    if (!old) return true
    const execution = ({ location, args, credential, cwd, interpreter, mode }: Source['config']) => ({
      location,
      args,
      credential,
      cwd,
      interpreter,
      mode,
    })
    return (
      old.reconnect != null ||
      old.proof !== source.proof ||
      !isDeepStrictEqual(execution(old.config), execution(source.config))
    )
  }
  function saveName(old: Source, config: Source['config'], proof: string) {
    db.run(
      'UPDATE sync_sources SET name=?,config=?,proof=?,revision=revision+1,updated=? WHERE id=?',
      config.name,
      JSON.stringify(config),
      proof,
      Date.now(),
      old.id,
    )
    db.run(
      "UPDATE sync_runs SET configRev=? WHERE sourceId=? AND status IN ('queued','running')",
      old.revision + 1,
      old.id,
    )
  }
  function rename(l: string, x: Row) {
    const old = db.source(l, x.id)
    const name = label.parse(x.name)
    if (old.config.name === name) return { id: old.id, revision: old.revision }
    ensure(old.config.name === x.expectedName, '来源名称已更改，请核对最新名称')
    ensure(
      !db.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND deleted=0 AND name=?', l, name),
      '本库已有同名来源',
    )
    const config = { ...old.config, name }
    const proof = old.proof && config.kind === 'git' ? digest(JSON.stringify(config)) : old.proof
    saveName(old, config, proof)
    db.bump(l)
    return { id: old.id, revision: old.revision + 1 }
  }
  async function preview(l: string, x: Row, signal: AbortSignal, submitted?: Source['config']) {
    const intake = !!submitted
    const config = submitted ?? configuration.parse(x.config)
    if (config.kind === 'wiki') config.content = 'docs'
    const old = x.id ? db.source(l, x.id) : undefined
    if (old?.config.kind === 'wiki')
      ensure(old.config.mode === config.mode, '如需更改同步模式，请添加新来源，以保留原有资料')
    if (!intake && config.kind !== 'wiki' && x.config.codeSemantic === undefined)
      config.codeSemantic = old ? old.config.codeSemantic === true : true
    if (config.kind === 'local') config.projectRules = old ? old.config.projectRules : true
    if (old) {
      guard(old, x)
      // Preserve a saved opt-out when an older client edits other settings.
      if (config.kind === 'local' && x.config.trustTextPath === undefined)
        config.trustTextPath = old.config.trustTextPath
      ensure(
        old.config.kind === config.kind && (old.config.location === config.location || old.reconnect != null),
        '切换来源类型或根地址请新建来源，避免旧文档错误继承',
      )
    }
    ensure(
      intake ||
        !db.one(
          'SELECT id FROM sync_sources WHERE libraryId=? AND name=? AND deleted=0 AND id<>?',
          l,
          config.name,
          old?.id || '',
        ),
      '本库已有同名来源',
    )
    const source: Source = {
      id: old?.id || randomUUID(),
      libraryId: l,
      config,
      revision: old?.revision || 0,
      enabled: 1,
      cursor: old?.cursor || null,
      proof: '',
      lease: 0,
    }
    const ctx = { signal, ...(await storage(env, l)), source, preview: true }
    signal.throwIfAborted()
    let snapshot: Snapshot | undefined,
      scriptHash = ''
    if (config.kind === 'local') {
      ensure(!config.credential, '本地来源不需要凭据')
      source.proof = (await checkedLocal(config.location, ctx.privateRoots)).canonical
      snapshot = await scan(ctx)
    } else if (config.kind === 'wiki') {
      const check = await wikiProof(config, signal, ctx.privateRoots)
      source.proof = check.proof
      scriptHash = check.hash
    } else {
      if (!intake) checkGit(config, true)
      if (!old && isAbsolute(config.location))
        config.location = await externalPath(ctx.privateRoots, config.location)
      const credential = config.credential ? await env.resolveCredential(config.credential) : undefined
      ensure(!config.credential || credential, '请先配置 Git 凭据')
      const temp = randomUUID()
      try {
        snapshot = await pullGit({ ...ctx, credential, source: { ...source, id: temp, cursor: null } })
        source.proof = digest(JSON.stringify(config))
      } finally {
        await rm(ctx.cachePath('repos', temp), { recursive: true, force: true })
      }
    }
    signal.throwIfAborted()
    const exposure = env.exposure?.(l)
    if (intake && snapshot) {
      const { existing, overlaps, omit } = coverage(db, source, snapshot)
      if (existing) return { existing }
      if (omit.size) {
        config.omitPaths = configuration.shape.omitPaths.parse([...omit])
        snapshot.rows = snapshot.rows.filter((r) =>
          accepts(
            config,
            config.kind === 'git' && config.subdir ? r.key.slice(config.subdir.length + 1) : r.key,
          ),
        )
        if (!snapshot.rows.length) return { existing: overlaps[0], overlaps }
      }
      const content = contentCounts(snapshot)
      if (!snapshot.rows.length) {
        const reasons = Object.entries(skipReasons(snapshot))
          .map(([why, n]) => why + ' ' + n + ' 份')
          .slice(0, 4)
        throw new SyncFailure('没有可纳入的文件 · ' + (reasons.join('，') || '请检查目录和筛选条件'))
      }
      const bytes = snapshot.rows.reduce((n, row) => n + (row.size || 0), 0)
      const large = snapshot.rows.length >= 10000 || bytes >= 1024 ** 3
      const scale = large
        ? '本次将处理 ' + snapshot.rows.length + ' 份，约 ' + Math.ceil(bytes / 1024 ** 2) + ' MiB。'
        : ''
      const review = digest(
        JSON.stringify([l, config, source.proof, overlaps, !!content.code, exposure, scale]),
      )
      const branch = config.kind === 'git' ? config.branch : undefined
      if ((content.code || exposure) && x.review !== review)
        return {
          review,
          branch,
          content,
          overlaps,
          notice: exposure?.notice,
          shared: exposure?.shared,
          scale,
        }
      const oversized = skipReasons(snapshot)['超过 ' + config.maxMB + ' MiB'] || 0
      // No transferable approval, stale ticket or partially saved source.
      // The final coverage check and enqueue share this synchronous transaction.
      return db.tx(() => {
        const token = issue(l, 'config', { source, content, intake })
        try {
          return {
            oversized,
            overlaps,
            ...save(l, {
              token,
              start: true,
              codeConfirmed: x.codeConfirmed,
              documentsOnly: x.documentsOnly,
            }),
          }
        } finally {
          tickets.delete(token)
        }
      })
    }
    const content = snapshot ? contentCounts(snapshot) : undefined
    return {
      content,
      name: config.name,
      branch: config.kind === 'git' ? config.branch : undefined,
      notice: exposure?.notice,
      token: issue(l, 'config', { source, content, intake, exposure }),
      count: snapshot?.rows.length,
      skipped: snapshot?.skipped,
      skipReasons: snapshot ? skipReasons(snapshot) : undefined,
      examples: snapshot?.rows.slice(0, 5).map((row) => row.key),
      scriptHash,
      requiresExecutionConsent: config.kind === 'wiki' && requiresExecutionConsent(old, source),
      requiresScheduleConsent: requiresScheduleConsent(old, source),
      plans: old ? db.one('SELECT count(*) AS n FROM sync_schedules WHERE sourceId=?', old.id)?.n : 0,
    }
  }

  function save(l: string, x: Row) {
    const ticket = lookup(l, x.token, 'config')
    const source = ticket.source as Source
    if (!ticket.intake) {
      const exposure = env.exposure?.(l)
      ensure(
        !exposure || exposure.signature === ticket.exposure?.signature,
        '本库的共享或索引设置已变更，请重新检查',
      )
    }
    if (ticket.intake && x.documentsOnly) {
      ensure(ticket.content?.documents || ticket.content?.images, '未找到文档或图片')
      source.config.content = 'docs'
    } else if (ticket.content?.code) ensure(x.codeConfirmed === true, '请先确认将源码加入知识库')
    else if (source.config.content === 'code' || source.config.content === 'auto') {
      ensure(source.config.content !== 'code', '未检测到可纳入的源码，请检查文件类型和筛选条件')
      ensure(
        ticket.content?.documents || ticket.content?.images,
        '没有可纳入的文件，请检查预览中的跳过原因或调整筛选条件',
      )
      source.config.content = 'docs'
      if (source.config.kind === 'git') source.proof = digest(JSON.stringify(source.config))
    }
    if (!source.revision && source.config.kind !== 'wiki') {
      const { existing } = coverage(db, source)
      if (existing) {
        tickets.delete(x.token)
        return { existing }
      }
    }
    if (ticket.intake) {
      source.config.name = distinctName(db, l, source.config.name)
      if (source.config.kind === 'git') source.proof = digest(JSON.stringify(source.config))
    }
    const { config: c, id, proof } = source
    ensure(
      c.kind !== 'wiki' ||
        x.confirmed === true ||
        (source.revision && !requiresExecutionConsent(db.source(l, id), source)),
      '请先确认本机脚本权限',
    )
    const now = Date.now()
    let revision = source.revision + 1
    if (source.revision) {
      const old = db.source(l, id)
      guard(old, { expectedRevision: source.revision })
      if (requiresScheduleConsent(old, source)) ensure(x.allowScript === true, '请确认允许现有计划执行此脚本')
      ensure(old.config.mode === c.mode, '如需更改同步模式，请添加新来源')
      if (old.reconnect != null) {
        if (c.kind === 'git')
          ensure(
            old.config.branch === c.branch && old.config.subdir === c.subdir,
            '重新连接时请保留原分支与子目录',
          )
        for (const plan of db.rows('SELECT id,rule FROM sync_schedules WHERE sourceId=? AND enabled=1', id))
          db.run(
            'UPDATE sync_schedules SET nextAt=? WHERE id=?',
            upcoming(timing.parse(JSON.parse(plan.rule)), now, 1)[0],
            plan.id,
          )
      }
      const sameAccess =
        old.reconnect == null &&
        old.enabled === Number(x.enabled !== false) &&
        (c.kind === 'git' || old.proof === proof) &&
        isDeepStrictEqual({ ...old.config, name: c.name }, c)
      if (sameAccess) {
        if (old.config.name === c.name) revision = source.revision
        else saveName(old, c, proof)
      } else {
        runner.stopSource(id)
        db.run(
          `UPDATE sync_sources SET name=?,config=?,proof=?,enabled=?,revision=revision+1,lease=lease+1,
        cursor=?,updated=?,latestId=NULL,reconnect=NULL WHERE libraryId=? AND id=?`,
          c.name,
          JSON.stringify(c),
          proof,
          x.enabled === false ? 0 : 1,
          old.cursor,
          now,
          l,
          id,
        )
        env.sourceEdited?.(source, old)
      }
    } else {
      env.publishLibrary?.(l)
      db.run(
        'INSERT INTO sync_sources(id,libraryId,name,kind,config,proof,enabled,updated) VALUES(?,?,?,?,?,?,?,?)',
        id,
        l,
        c.name,
        c.kind,
        JSON.stringify(c),
        proof,
        x.enabled === false ? 0 : 1,
        now,
      )
    }
    if (!source.revision || x.preferences) onSourceSave(db, source, x.preferences ?? {})
    tickets.delete(x.token)
    db.bump(l)
    runner.wake()
    if (x.start !== true && source.revision) runner.reinclude(l, id)
    const run =
      x.start === true ? runner.enqueue(db.source(l, id), source.revision ? 'manual' : 'initial') : undefined
    return { id, name: c.name, revision, run }
  }

  // Intentional stops must not create a backlog of timer ticks.
  function resumeFromNow(id: string) {
    const now = Date.now()
    db.run('INSERT OR REPLACE INTO sync_resumed VALUES(?,?)', id, now)
    for (const plan of db.rows(
      'SELECT id,rule FROM sync_schedules WHERE sourceId=? AND enabled=1 AND nextAt<=?',
      id,
      now,
    )) {
      db.run(
        'UPDATE sync_schedules SET nextAt=? WHERE id=?',
        upcoming(timing.parse(JSON.parse(plan.rule)), now, 1)[0],
        plan.id,
      )
    }
  }
  function sourceChange(l: string, x: Row) {
    if (x.action === 'undo' && env.undoSource) {
      env.undoSource(x)
      db.bump(l)
      runner.wake()
      return { id: x.id }
    }
    const old = db.source(l, x.id)
    guard(old, x)
    const del = x.action === 'delete'
    ensure(del || x.action === 'disable' || x.action === 'enable', '来源操作无效')
    ensure(x.action !== 'enable' || old.proof, '请先重新检查并保存该来源')
    if (del) {
      ensure(x.confirmed === true, '请确认移除来源')
      const impact = env.removalImpact?.(l, x.id)
      const script = old.config.kind === 'wiki'
      if (impact?.grants || impact?.vision || script) {
        const signature = digest(JSON.stringify([l, x.id, old.revision, impact, script]))
        if (x.reviewed !== signature)
          return {
            removal: {
              signature,
              name: old.config.name,
              message: [
                impact?.grants && '会话或连接的单独授权将撤销，撤销移除也不会恢复这些权限。',
                script && '脚本停止执行，恢复后需重新授权。',
                impact?.vision && '自动发送图片的授权将撤销。',
                '5 分钟内可恢复资料、安全偏好和计划。外部原件保留。',
              ]
                .filter(Boolean)
                .join(''),
            },
          }
      }
      if (env.removeSource) env.removeSource(l, x.id)
      else {
        for (const doc of db.rows(
          "SELECT * FROM sync_docs WHERE sourceId=? AND status<>'deleted'",
          x.id,
        ) as Mapping[]) {
          env.ingest({
            libraryId: l,
            sourceId: x.id,
            id: doc.id,
            title: doc.title,
            location: doc.location,
            text: '',
            revision: doc.revision,
            status: 'deleted',
          })
        }
        db.run("UPDATE sync_docs SET status='deleted' WHERE sourceId=?", x.id)
        db.run('DELETE FROM sync_schedules WHERE sourceId=?', x.id)
      }
    }
    if (x.action === 'enable' && !old.enabled) resumeFromNow(x.id)
    runner.stopSource(x.id)
    db.run(
      'UPDATE sync_sources SET deleted=?,enabled=?,revision=revision+1,lease=lease+1,updated=? WHERE libraryId=? AND id=?',
      del ? 1 : 0,
      x.action === 'enable' ? 1 : 0,
      Date.now(),
      l,
      x.id,
    )
    if (x.action === 'enable') runner.reinclude(l, x.id)
    db.bump(l)
    runner.wake()
    return { id: x.id }
  }
  function savePlan(l: string, x: Row) {
    const source = db.source(l, x.sourceId)
    ensure(source.enabled, '请先启用来源')
    if (source.config.kind === 'wiki' && !x.id) {
      ensure(x.expectedSourceRevision === source.revision, '脚本来源已更改，请重新核对')
      if (!db.one('SELECT 1 FROM sync_schedules WHERE sourceId=?', source.id))
        ensure(x.allowScript === true, '请确认允许按计划执行此脚本')
    }
    const name = label.parse(x.name)
    const rule = timing.parse(x.rule)
    const enabled = x.enabled === false ? 0 : 1
    const now = Date.now()
    const first = upcoming(rule, now, 1)[0]
    const id = x.id || randomUUID()
    if (x.id) {
      const plan = db.schedule(l, id)
      guard(plan, x)
      ensure(plan.sourceId === source.id, '不能更改计划所属来源')
      const unchanged = JSON.stringify(rule) === JSON.stringify(plan.rule)
      db.run(
        'UPDATE sync_schedules SET name=?,rule=?,enabled=?,nextAt=?,revision=revision+1,updated=? WHERE id=?',
        name,
        JSON.stringify(rule),
        enabled,
        enabled ? (unchanged && plan.nextAt) || first : null,
        now,
        id,
      )
    } else
      db.run(
        'INSERT INTO sync_schedules(id,libraryId,sourceId,name,rule,enabled,nextAt,updated) VALUES(?,?,?,?,?,?,?,?)',
        id,
        l,
        x.sourceId,
        name,
        JSON.stringify(rule),
        enabled,
        enabled ? first : null,
        now,
      )
    if (!enabled) runner.withdrawPaused()
    db.bump(l)
    runner.wake()
    return { id }
  }
  function afterDeletion(l: string, p: Row) {
    if (db.one('SELECT 1 FROM sync_schedules WHERE sourceId=? AND id<>?', p.sourceId, p.id)) return ''
    const s = db.source(l, p.sourceId)
    if (!p.enabled || s.config.kind === 'wiki') return '仅手动'
    const policy = preferences(db, l, s.config.kind, s.id).effective.frequency
    return policy === 'off'
      ? '仅手动'
      : policy === 'hourly'
        ? '每小时检查'
        : policy === 'daily'
          ? '每天检查'
          : s.config.kind === 'local'
            ? '监听原件变化并定期检查'
            : '定期检查 Git 仓库'
  }
  function changePlan(l: string, x: Row) {
    const p = db.schedule(l, x.id)
    guard(p, x)
    ensure(['delete', 'pause', 'resume'].includes(x.action), '计划操作无效')
    if (x.action === 'delete') {
      const policy = afterDeletion(l, p)
      ensure(policy === (x.afterDeletion || ''), '计划或默认设置已变更，请重新核对')
      if (policy && !p.enabled) {
        const s = db.source(l, p.sourceId)
        if (s.config.kind !== 'wiki') saveChoice(db, l, s.config.kind, s.id, 'frequency', 'off')
      }
      db.run('DELETE FROM sync_schedules WHERE id=?', p.id)
    } else {
      const enabled = x.action === 'resume'
      if (enabled) ensure(db.source(l, p.sourceId).enabled, '来源已停用')
      const now = Date.now()
      const next = enabled ? upcoming(p.rule, now, 1)[0] : null
      db.run(
        'UPDATE sync_schedules SET enabled=?,nextAt=?,revision=revision+1,updated=? WHERE id=?',
        enabled ? 1 : 0,
        next,
        now,
        p.id,
      )
    }
    if (x.action !== 'resume') runner.withdrawPaused()
    db.bump(l)
    runner.wake()
    return { id: p.id }
  }
  function retry(l: string, x: Row) {
    const old = db.job(l, x.id)
    ensure(['failed', 'canceled'].includes(old.status), '只能重试失败或已取消的运行')
    const source = db.source(l, old.sourceId)
    ensure(old.configRev === source.revision, '来源已更改，请从知识源页面重新同步')
    const confirmation = old.diff?.confirmation
    const retryErrors = !!(old.decision && JSON.parse(old.decision).retryErrors)
    ensure(
      !confirmation || (x.signature === confirmation.signature && typeof x.link === 'boolean'),
      '请先确认差异',
    )
    const plan =
      old.scheduleId && db.one('SELECT id FROM sync_schedules WHERE id=?', old.scheduleId)
        ? db.schedule(l, old.scheduleId)
        : undefined
    return runner.enqueue(
      source,
      'retry',
      plan,
      undefined,
      confirmation || retryErrors
        ? {
            signature: confirmation?.signature,
            link: x.link,
            overrides: confirmation
              ? z
                  .array(z.tuple([z.string().min(1), z.boolean()]))
                  .max(confirmation.total || 0)
                  .optional()
                  .parse(x.overrides)
              : undefined,
            retryErrors,
          }
        : undefined,
    )
  }
  function batchSummary(l: string, id: string) {
    return db.one(
      `SELECT count(*) AS total,count(*) FILTER(WHERE b.skipped IS NOT NULL) AS skipped,
       count(*) FILTER(WHERE r.status='success') AS completed,
       count(*) FILTER(WHERE r.status IN ('failed','canceled')) AS failed,
       group_concat(DISTINCT b.skipped) AS reasons
       FROM sync_batch_sources b LEFT JOIN sync_runs r ON r.id=b.runId WHERE b.libraryId=? AND b.batch=?`,
      l,
      id,
    )
  }
  function sourceTargets(l: string, x: Row) {
    ensure(db.sequence(l) === x.revision, '知识源已更新，请核对列表后再同步')
    return db.list('source', { ...x.filters, libraryId: l }, { except: [] }).items
  }
  function syncSources(l: string, x: Row) {
    const selected = z
      .array(z.object({ id: idField, stamp: z.int().positive() }))
      .max(50000)
      .optional()
      .parse(x.selected)
    const named = new Map(
      z
        .array(z.object({ id: idField, stamp: z.int().positive() }))
        .max(50000)
        .parse(x.named || [])
        .map((r) => [r.id, r.stamp]),
    )
    const except = new Set(
      z
        .array(idField)
        .max(50000)
        .parse(x.except || []),
    )
    const targets: Row[] = x.token ? lookup(l, x.token, 'source').targets : selected || sourceTargets(l, x)
    const scope = targets
      .filter((t) => !except.has(t.id))
      .map((t) => [t.id, t.stamp, +(named.get(t.id) === t.stamp)])
    ensure(scope.length, '请选择知识源')
    db.run(
      `INSERT INTO sync_batch_sources(libraryId,batch,sourceId,revision,named,created)
      SELECT ?,?,value->>0,value->>1,value->>2,? FROM json_each(?)`,
      l,
      x.requestId,
      Date.now(),
      JSON.stringify(scope),
    )
    if (x.token) tickets.delete(x.token)
    db.bump(l)
    runner.wake()
    return { id: x.requestId }
  }
  function freeze(l: string, view: View, x: Row) {
    const ids = x.ids ? z.array(idField).max(100).parse(x.ids) : undefined
    const except = z
      .array(idField)
      .max(1000)
      .parse(x.except || [])
    if (x.selection === true) {
      ensure(db.sequence(l) === x.revision, '列表已更新，请刷新后再选择')
      const targets = db.list(view, { ...x.filters, libraryId: l }, { except: [] }).items
      ensure(targets.length > 0, '请先选择可操作的行')
      return { token: issue(l, view + '-selection', { targets }), count: targets.length }
    }
    const excluded = new Set(except)
    // Selection and action tickets are distinct. Cancelling the confirmation
    // can never widen the original set or refresh its version stamps.
    const targets: Row[] = x.token
      ? lookup(l, x.token, view + '-selection').targets.filter((r: Row) => !excluded.has(r.id))
      : db.list(view, { ...x.filters, libraryId: l }, { ids, except }).items
    ensure(targets.length > 0, '请先选择可操作的行')
    ensure(
      view === 'schedule' ? ['pause', 'resume'].includes(x.action) : x.action === 'retry',
      '批量操作无效',
    )
    return { token: issue(l, view, { targets, action: x.action }), count: targets.length }
  }
  function batch(l: string, view: View, x: Row) {
    const { targets, action } = lookup(l, x.token, view)
    const offset = z
      .int()
      .nonnegative()
      .parse(x.offset ?? 0)
    const results: Row[] = []
    for (const t of targets.slice(offset, offset + 50)) {
      try {
        if (view === 'schedule') {
          const plan = db.schedule(l, t.id)
          ensure(db.source(l, plan.sourceId).revision === t.sourceRev, '来源已变更')
          ensure(plan.revision === t.stamp, '计划已变更')
          if (!!plan.enabled === (action === 'resume')) {
            results.push({ id: t.id, skipped: true })
            continue
          }
          changePlan(l, { id: t.id, action, expectedRevision: t.stamp })
        } else {
          const job = db.job(l, t.id)
          ensure(job.kind !== 'wiki', '请单独选择脚本来源执行')
          const plans = db.one(
            'SELECT count(*) n,sum(enabled) active FROM sync_schedules WHERE sourceId=?',
            job.sourceId,
          )
          ensure(!plans?.n || plans.active, '计划已暂停，请单独同步')
          ensure(job.status === t.stamp && job.configRev === t.sourceRev, '运行或来源已变更')
          retry(l, { id: t.id })
        }
        results.push({ id: t.id, ok: true })
      } catch (error) {
        results.push({ id: t.id, error: describeFailure(error) })
      }
    }
    const next = offset + results.length
    if (next >= targets.length) tickets.delete(x.token)
    return { results, next: next < targets.length ? next : undefined }
  }
  function write(op: string, l: string, x: Row) {
    switch (op) {
      case 'source.sync':
        return syncSources(l, x)
      case 'source.rename':
        return rename(l, x)
      case 'source.preference': {
        const result = editPreference(db, l, x)
        runner.wake()
        return result
      }
      case 'source.save':
        return save(l, x)
      case 'source.change':
        return sourceChange(l, x)
      case 'schedule.save':
        return savePlan(l, x)
      case 'schedule.change':
        return changePlan(l, x)
      case 'schedule.batch':
        return batch(l, 'schedule', x)
      case 'run.batch':
        return batch(l, 'run', x)
      case 'run.skip': {
        const source = db.source(l, x.sourceId)
        guard(source, x)
        runner.review(source, x.reviewed, true)
        resumeFromNow(source.id)
        return { id: source.id }
      }
      case 'run.start': {
        const plan = x.scheduleId ? db.schedule(l, x.scheduleId) : undefined
        const source = db.source(l, plan?.sourceId || x.sourceId)
        if (x.expectedRevision !== undefined) guard(plan || source, x)
        if (x.reviewed) {
          ensure(!plan, '请从知识源核对脚本')
          guard(source, x)
          runner.review(source, x.reviewed, false)
          resumeFromNow(source.id)
        }
        return runner.enqueue(
          source,
          'manual',
          plan,
          undefined,
          x.retryErrors === true ? { retryErrors: true } : undefined,
        )
      }
      case 'run.retry':
        return retry(l, x)
      case 'run.cancel':
        return runner.cancel(l, x.id)
      default:
        throw new SyncFailure('未知同步操作')
    }
  }

  async function call(op: string, x: Row, signal?: AbortSignal) {
    const controller = new AbortController()
    const abort = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    let complete!: () => void
    requests.set(
      controller,
      new Promise<void>((resolve) => {
        complete = resolve
      }),
    )
    try {
      abort.throwIfAborted()
      ensure(!closed, '同步服务已退出')
      const global =
        !x.libraryId &&
        !x.id &&
        x.scope === 'type' &&
        (op === 'source.preferences' || op === 'source.preference')
      const l = global ? '' : idField.parse(x.libraryId)
      ensure(global || env.hasLibrary(l), '知识库不可用')
      const view = op.split('.')[0] as View
      checkView(view)
      if (writes.has(op)) {
        const requestId = idField.parse(x.requestId)
        const hash = digest(JSON.stringify([op, x]))
        return db.tx(() => {
          const prev = db.one(
            'SELECT hash,result FROM sync_requests WHERE libraryId=? AND id=?',
            l,
            requestId,
          )
          if (prev) {
            ensure(prev.hash === hash, '请求 ID 已用于另一操作')
            return JSON.parse(prev.result)
          }
          const result = write(op, l, x)
          db.run(
            'INSERT INTO sync_requests VALUES(?,?,?,?,?)',
            l,
            requestId,
            hash,
            JSON.stringify(result),
            Date.now(),
          )
          return result
        })
      }
      switch (op) {
        case 'source.freeze': {
          const targets = sourceTargets(l, x)
          return { token: issue(l, 'source', { targets }), count: targets.length }
        }
        case 'source.summary':
          return batchSummary(l, idField.parse(x.id))
        case 'source.preferences':
          return readPreferences(db, l, x)
        case 'source.removed':
          return {
            items: env.undoSource
              ? db.rows(
                  `SELECT r.id,r.name,r.removed,s.kind FROM kb_removed_sources r JOIN sync_sources s USING(id,libraryId)
                   WHERE r.libraryId=? AND r.removed>? ORDER BY r.removed DESC`,
                  l,
                  Date.now() - undoWindow,
                )
              : [],
          }
        case 'source.list': {
          if (!x.batchId) return db.list(view, x)
          const batchId = idField.parse(x.batchId)
          // A terminal summary must describe the same revision the panel
          // will use to submit its next filtered batch.
          return db.tx(() => ({ ...db.list(view, x), batchId, summary: batchSummary(l, batchId) }))
        }
        case 'schedule.list':
        case 'run.list':
        case 'run.history':
          return db.list(view, x)
        case 'source.revision':
          return { revision: db.sequence(l) }
        case 'source.stage': {
          // Validate all inputs before the first potentially slow source
          // check. Invalid locations stay in the form, never in storage.
          ensure(Array.isArray(x.entries), '请选择来源')
          return db.tx(() =>
            x.entries.map((row: Row) => {
              try {
                const { input } = intakeEntry(row.input)
                env.intakeResult?.(l, idField.parse(row.key), input, '', x.paused ? 'paused' : 'pending')
                return {}
              } catch (e) {
                return { error: describeFailure(e) }
              }
            }),
          )
        }
        case 'source.intake': {
          ensure(x.intake && !x.id, '请检查来源')
          const { config, input } = intakeEntry(x.intake)
          if (!x.entryId) return await preview(l, x, abort, config)
          const entryId = idField.parse(x.entryId)
          let result
          try {
            result = await preview(l, x, abort, config)
          } catch (err) {
            if (!abort.aborted && env.hasLibrary(l)) {
              // Only a transient Git network failure qualifies for a single
              // reconnect attempt. Leave rate limits and user decisions alone.
              const offline =
                config.kind === 'git' &&
                !x.reconnecting &&
                err instanceof SyncFailure &&
                err.retry &&
                !err.retryAfter
              env.intakeResult?.(l, entryId, input, describeFailure(err), offline ? 'offline' : 'failed')
            }
            throw err
          }
          if ('review' in result && result.review) env.intakeResult?.(l, entryId, input, '', 'review')
          else env.intakeResult?.(l, entryId, input)
          return result
        }
        case 'source.preview':
          return await preview(l, { ...x, intake: undefined }, abort)
        case 'source.test': {
          const ticket = lookup(l, x.token, 'config')
          const source = ticket.source as Source
          ensure(!ticket.attempted, '已发起过试运行，请先核对外部记录')
          ensure(!db.one('SELECT 1 FROM sync_holds WHERE sourceId=?', source.id), '请先核对上次脚本执行结果')
          ensure(source.config.kind === 'wiki' && x.confirmed === true, '请先确认执行脚本')
          ticket.attempted = true
          const credential = source.config.credential
            ? await env.resolveCredential(source.config.credential)
            : undefined
          ensure(!source.config.credential || credential, '请先配置拉取脚本凭据')
          const data = await pullWiki({ source, credential, signal: abort, ...(await storage(env, l)) })
          return { count: data.rows.length, examples: data.rows.slice(0, 5).map((r) => r.title) }
        }
        case 'source.files':
          return sourceFiles(db, l, x)
        case 'source.ocrStatus':
          return await ocrStatus(abort)
        case 'source.wordStatus':
          return await wordStatus(abort)
        case 'source.ocr':
          return await recognizeDocument(db, env, l, x, abort)
        case 'source.open':
          return await openDocument(db, env, l, x, abort)
        case 'source.inspect':
          return await inspectLocal(db, env, l, x, abort)
        case 'run.files':
          return runFiles(db, l, x)
        case 'source.get': {
          const s = db.source(l, x.id)
          return {
            id: s.id,
            revision: s.revision,
            config: s.config,
            enabled: s.enabled,
            verified: !!s.proof,
            held: db.one(
              "SELECT h.runId FROM sync_holds h JOIN sync_runs r ON r.id=h.runId WHERE h.sourceId=? AND r.status<>'running'",
              s.id,
            )?.runId,
            reconnect: s.reconnect,
            documents: db.one(
              "SELECT count(*) AS n FROM sync_docs WHERE sourceId=? AND status<>'deleted'",
              x.id,
            )?.n,
            ...db.one(
              'SELECT ' +
                ['error', 'waiting', 'queued', 'running', 'paused', 'blank']
                  .map(
                    (state) =>
                      "count(*) FILTER(WHERE displayStatus='" +
                      state +
                      "') AS " +
                      (state === 'error' ? 'errors' : state),
                  )
                  .join(',') +
                ' FROM ' +
                db.mediaDocs() +
                ' WHERE sourceId=?',
              x.id,
            ),
            plans: db.one('SELECT count(*) AS n FROM sync_schedules WHERE sourceId=?', x.id)?.n,
          }
        }
        case 'schedule.preview':
          return { next: upcoming(timing.parse(x.rule), Date.now()) }
        case 'schedule.get': {
          const p = db.schedule(l, x.id)
          return {
            ...p,
            afterDeletion: afterDeletion(l, p),
            next: p.nextAt ? [p.nextAt, ...upcoming(p.rule, p.nextAt, 2)] : [],
            sourceName: db.source(l, p.sourceId).config.name,
          }
        }
        case 'schedule.freeze':
        case 'run.freeze':
          return freeze(l, view, x)
        case 'run.get':
          return db.job(l, x.id)
        default:
          throw new SyncFailure('未知同步操作')
      }
    } catch (err) {
      if (err instanceof z.ZodError) throw new SyncFailure('请检查输入 · ' + err.issues[0].path.join('.'))
      throw new SyncFailure(describeFailure(err))
    } finally {
      requests.delete(controller)
      complete()
    }
  }
  return {
    call,
    reinclude: (l: string, id: string) => runner.reinclude(l, id),
    checkedFile: (l: string, x: Row, signal: AbortSignal, candidate?: Row) =>
      checkedDocument(db, env, l, x, signal, candidate),
    bump: (l: string) => db.bump(l),
    busy: () => requests.size > 0 || runner.busy(),
    start: () => {
      if (!closed) runner.start()
    },
    async close() {
      closed = true
      tickets.clear()
      for (const request of requests.keys()) request.abort()
      await Promise.all([runner.close(), ...requests.values()])
    },
    removeLibrary(l: string) {
      db.tx(() => {
        for (const s of db.rows('SELECT id FROM sync_sources WHERE libraryId=?', l)) runner.stopSource(s.id)
        db.run('UPDATE sync_sources SET deleted=1,enabled=0,lease=lease+1 WHERE libraryId=?', l)
        db.run('DELETE FROM sync_schedules WHERE libraryId=?', l)
        db.bump(l)
      })
    },
  }
}
