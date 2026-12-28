import {
  aggregate,
  contradicts,
  relationConflict,
  normalized,
  readTopics,
  subject,
  synthesize,
  topicParts,
  type TopicResult,
} from './topics.ts'
import { indexConcepts } from './concepts.ts'
import { z } from 'zod'
import type { Catalog } from './catalog.ts'
import { fail, hash, required, uid, type Row, type Store } from './store.ts'
import type { Item } from '../sync/types.ts'
import { compose, type Suggestion, detectConflicts } from './publication-evidence.ts'

const configuration = z.strictObject({
  mode: z.enum(['collect', 'review', 'auto']).default('collect'),
  fusion: z.boolean().default(false),
  model: z.literal('dsh-default').default('dsh-default'),
  rules: z.string().trim().max(2000).default(''),
  folderId: z.string().max(128).default(''),
  target: z.string().max(128).default(''),
  limit: z.int().min(500).max(60000).default(6000),
  daily: z.int().min(500).max(5000000).default(30000),
})
type Config = z.infer<typeof configuration>
const schema = `
CREATE TABLE IF NOT EXISTS kb_pub_policy(libraryId TEXT,sourceId TEXT,version INTEGER,enabled INTEGER,
  config TEXT,PRIMARY KEY(libraryId,sourceId));
CREATE TABLE IF NOT EXISTS kb_pub_inputs(libraryId TEXT,doc TEXT,rev TEXT,hash TEXT,chars INTEGER,
  warning TEXT,PRIMARY KEY(libraryId,doc));
CREATE TABLE IF NOT EXISTS kb_pub_tasks(id TEXT PRIMARY KEY,batchId TEXT,libraryId TEXT,sourceId TEXT,
  doc TEXT,rev TEXT,policyVersion INTEGER,config TEXT,trial INTEGER,state TEXT,reason TEXT DEFAULT '',
  created INTEGER,updated INTEGER,draft TEXT,page TEXT,published TEXT,previous TEXT,preview TEXT,
  UNIQUE(libraryId,doc,rev,policyVersion,trial,config));
CREATE INDEX IF NOT EXISTS pub_by_state ON kb_pub_tasks(state,created);
CREATE INDEX IF NOT EXISTS pub_by_batch ON kb_pub_tasks(libraryId,batchId,created);
CREATE INDEX IF NOT EXISTS pub_by_source ON kb_pub_tasks(libraryId,sourceId,created DESC);
CREATE UNIQUE INDEX IF NOT EXISTS pub_by_draft ON kb_pub_tasks(draft) WHERE draft IS NOT NULL;
CREATE TABLE IF NOT EXISTS kb_pub_drafts(draft TEXT PRIMARY KEY,base TEXT,conflicts TEXT DEFAULT '[]');
CREATE TABLE IF NOT EXISTS kb_pub_history(libraryId TEXT,page TEXT,revision TEXT,mode TEXT,
  batchId TEXT,policyVersion INTEGER,at INTEGER,folderId TEXT,version INTEGER,draft TEXT,
  PRIMARY KEY(libraryId,page,revision));
CREATE TABLE IF NOT EXISTS kb_topic_keys(libraryId TEXT,key TEXT,page TEXT,PRIMARY KEY(libraryId,key),UNIQUE(libraryId,page));
CREATE TABLE IF NOT EXISTS kb_topic_parts(task TEXT,part INTEGER,digest TEXT,result TEXT,PRIMARY KEY(task,part));
CREATE TABLE IF NOT EXISTS kb_pub_spend(libraryId TEXT,sourceId TEXT,day TEXT,chars INTEGER,
  PRIMARY KEY(libraryId,sourceId,day));
CREATE TRIGGER IF NOT EXISTS pub_source_change AFTER UPDATE OF enabled,deleted,config ON sync_sources
 WHEN NEW.enabled=0 OR NEW.deleted=1 OR OLD.config<>NEW.config BEGIN
  UPDATE kb_pub_policy SET enabled=0,version=version+1 WHERE libraryId=NEW.libraryId AND sourceId=NEW.id AND enabled=1;
  UPDATE kb_pub_tasks SET state='canceled',reason='来源或授权已变化' WHERE libraryId=NEW.libraryId AND sourceId=NEW.id AND state IN ('running','queued','paused');
 END;
`
const now = () => Date.now()
const day = () => new Date().toLocaleDateString('sv-SE')
const offset = (i: Row) => (Number.isSafeInteger(i.offset) && i.offset > 0 ? i.offset : 0)
const byDocument = ` FROM kb_items d LEFT JOIN kb_pub_inputs x ON x.libraryId=d.libraryId AND x.doc=d.id
 LEFT JOIN kb_pub_tasks j ON j.id=(SELECT t.id FROM kb_pub_tasks t WHERE t.libraryId=d.libraryId AND t.doc=d.id AND t.trial=0 ORDER BY t.created DESC,t.rowid DESC LIMIT 1)
 WHERE d.libraryId=? AND d.sourceId=? AND d.kind='doc'`

// Collection and the durable queue share the caller's transaction. No model
// call happens until after COMMIT and the source authorization is checked again.
export class Publisher {
  readonly s: Store
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false
  private running = false
  private approving?: string
  private restoring?: string
  private interrupt?: () => void
  constructor(
    readonly catalog: Catalog,
    readonly model: (prompt: string) => Promise<string | undefined>,
  ) {
    this.s = catalog.s
    this.s.tx(() => {
      this.s.db.exec(schema)
      this.s.run(
        "UPDATE kb_pub_tasks SET state='queued',reason='上次处理被中断，已恢复' WHERE state='running'",
      )
    })
    catalog.publisher = this
  }
  start() {
    this.wake()
  }
  busy() {
    return this.running
  }
  close() {
    this.stopped = true
    clearTimeout(this.timer)
    this.interrupt?.()
  }
  private wake() {
    if (this.stopped || this.timer || this.running) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.process().catch(() => {
        /* a disconnected store is retried after reopening */
      })
    }, 30)
  }
  private source(l: string, id: string): Row {
    if (id === 'manual') return { id, name: '手动添加', enabled: 1 }
    return (
      this.s.one(
        'SELECT id,name,enabled FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0',
        l,
        id,
      ) || fail('知识源已移除')
    )
  }
  private policy(l: string, id: string) {
    const row = this.s.one(
      'SELECT version,enabled,config FROM kb_pub_policy WHERE libraryId=? AND sourceId=?',
      l,
      id,
    )
    return {
      version: row?.version || 0,
      enabled: !!row?.enabled,
      config: configuration.parse(row ? JSON.parse(row.config) : {}),
    }
  }
  private enqueue(
    l: string,
    sourceId: string,
    doc: string,
    rev: string,
    version: number,
    cfg: Config,
    batchId: string,
    trial: boolean,
  ) {
    const ts = now()
    const changed = this.s.run(
      `INSERT OR IGNORE INTO kb_pub_tasks(id,batchId,libraryId,sourceId,doc,rev,policyVersion,config,trial,state,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,'queued',?,?)`,
      uid(),
      batchId,
      l,
      sourceId,
      doc,
      rev,
      version,
      JSON.stringify(cfg),
      Number(trial),
      ts,
      ts,
    ).changes
    if (changed) this.wake()
    return Number(changed)
  }
  record(item: Item & { runId?: string; emptyPages?: number[]; ocrPages?: number[] }, existing?: Row) {
    const { libraryId: l, sourceId, id, revision } = item
    const s = this.s
    // A temporary disconnect can be resolved without creating a new revision.
    // A second missing source must keep a multi-source page under review.
    if ((item.status || 'available') !== 'available') return
    if (existing && existing.status !== 'available')
      s.run(
        `UPDATE kb_items AS p SET review=0 WHERE p.libraryId=? AND p.kind='page' AND p.review=1
      AND EXISTS(SELECT 1 FROM kb_refs r WHERE r.libraryId=p.libraryId AND r.page=p.id AND r.revision=p.revision AND r.doc=?)
      AND NOT EXISTS(SELECT 1 FROM kb_refs r JOIN kb_items d ON d.libraryId=r.libraryId AND d.id=r.doc
        WHERE r.libraryId=p.libraryId AND r.page=p.id AND r.revision=p.revision AND (d.status<>'available' OR d.revision<>r.sourceRev))`,
        l,
        id,
      )
    if (existing?.revision === revision || !item.text.trim()) return
    const old = s.one('SELECT hash FROM kb_pub_inputs WHERE libraryId=? AND doc=?', l, id)
    const digest = hash(item.text)
    const warning =
      item.quality &&
      'visionPages' in item.quality &&
      Array.isArray(item.quality.visionPages) &&
      item.quality.visionPages.length
        ? '含图片模型解析，需对照原图核实'
        : item.quality?.level === 'sparse'
          ? '仅提取少量正文，请核对原件'
          : item.emptyPages?.length
            ? '部分页没有提取到文字'
            : item.ocrPages?.length
              ? '含文字识别结果，请核对原件'
              : ''
    s.run(
      'INSERT OR REPLACE INTO kb_pub_inputs VALUES(?,?,?,?,?,?)',
      l,
      id,
      revision,
      digest,
      item.text.length,
      warning,
    )
    if (old?.hash === digest || (sourceId === 'manual' && item.location.startsWith('MCP · '))) return
    const { version, enabled, config } = this.policy(l, sourceId)
    if (enabled && config.mode !== 'collect')
      this.enqueue(l, sourceId, id, revision, version, config, item.runId || uid(), false)
  }
  info(l: string, page: string, revision: string) {
    return this.s.one(
      'SELECT mode,batchId,policyVersion,at,version,folderId FROM kb_pub_history WHERE libraryId=? AND page=? AND revision=?',
      l,
      page,
      revision,
    )
  }
  restoringSnapshot(draft: string) {
    return this.restoring === draft
  }
  created(id: string, base?: string) {
    this.s.run('INSERT INTO kb_pub_drafts(draft,base) VALUES(?,?)', id, base || '')
  }
  describe(draft: Row, refs: Row[]) {
    const l = draft.libraryId
    const j = this.s.one('SELECT reason,batchId FROM kb_pub_tasks WHERE draft=?', draft.id)
    const meta = this.s.one('SELECT * FROM kb_pub_drafts WHERE draft=?', draft.id)
    return {
      ...j,
      baseline: meta?.base && draft.page ? this.s.version(l, draft.page, meta.base).text : undefined,
      conflicts: (JSON.parse(meta?.conflicts || '[]') as Row[]).map(({ id, revision }) => {
        const v = this.s.version(l, id, revision)
        return {
          id,
          revision,
          title: v.title,
          text: v.text.slice(0, 4000),
          refs: this.s.refs(l, id, revision),
        }
      }),
      refs: refs.map((r) => {
        const doc = this.s.row(l, r.doc)
        if (doc.revision === r.sourceRev && doc.status === 'available') return r
        const v = doc.status === 'available' ? this.s.version(l, doc.id, doc.revision) : undefined
        const at = v?.segments.findIndex((x) => x.location === r.locator) ?? -1
        const quote = (at >= 0 ? v?.segments[at].text : v?.text)?.trim().slice(0, 1000)
        return {
          ...r,
          stale: true,
          current: quote
            ? {
                doc: doc.id,
                sourceRev: doc.revision,
                title: doc.title,
                quote,
                locator: at >= 0 ? v?.segments[at].location : doc.location,
                ...(at >= 0 ? { segment: at } : {}),
              }
            : undefined,
        }
      }),
    }
  }
  decided(old: Row, state: string, id: string, revision: string) {
    if (state === 'pending') return
    const l = old.libraryId
    const task = this.s.one('SELECT * FROM kb_pub_tasks WHERE draft=? AND libraryId=?', old.id, l)
    if (state === 'approved') {
      const page = this.s.row(l, id)
      const mode =
        old.origin === '版本恢复'
          ? 'restore'
          : this.approving === old.id
            ? 'auto'
            : task
              ? 'review'
              : 'manual'
      this.s.run(
        'INSERT INTO kb_pub_history VALUES(?,?,?,?,?,?,?,?,?,?)',
        l,
        id,
        revision,
        mode,
        task?.batchId || '',
        task?.policyVersion || 0,
        now(),
        page.folderId,
        page.version,
        old.id,
      )
      this.s.run('UPDATE kb_drafts SET page=? WHERE id=?', id, old.id)
      if (task) {
        const previous = this.s.one('SELECT base FROM kb_pub_drafts WHERE draft=?', old.id)?.base || ''
        this.s.run(
          "UPDATE kb_pub_tasks SET state='published',page=?,published=?,previous=?,updated=? WHERE id=?",
          id,
          revision,
          previous,
          now(),
          task.id,
        )
      }
    } else if (task)
      this.s.run("UPDATE kb_pub_tasks SET state='rejected',updated=? WHERE id=?", now(), task.id)
  }
  private available(j: Row) {
    const l = j.libraryId
    this.s.lib(l)
    this.s.paths.require('library', l)
    if (!this.source(l, j.sourceId).enabled) fail('来源已停用')
    const current = this.policy(l, j.sourceId)
    if ((!j.trial && !current.enabled) || current.version !== j.policyVersion)
      fail('后台处理授权或规则已变化')
    const doc = this.s.row(l, j.doc)
    if (doc.status !== 'available' || doc.sourceId !== j.sourceId || doc.revision !== j.rev)
      fail('原文版本已变化或不可用，请查看最新资料')
    return doc
  }
  private active(id: string) {
    return !this.stopped && this.s.one('SELECT state FROM kb_pub_tasks WHERE id=?', id)?.state === 'running'
  }
  private async process() {
    if (this.stopped || this.running) return
    const s = this.s
    const j = s.one("SELECT * FROM kb_pub_tasks WHERE state='queued' ORDER BY created,rowid LIMIT 1")
    if (!j) return
    this.running = true
    try {
      const doc = this.available(j)
      const cfg: Config = JSON.parse(j.config)
      const l = j.libraryId
      const target =
        cfg.target ||
        s.one(
          `SELECT t.page FROM kb_pub_tasks t JOIN kb_items p ON p.libraryId=t.libraryId AND p.id=t.page WHERE t.libraryId=? AND t.doc=? AND t.state='published' AND p.status='available' ORDER BY t.updated DESC,t.rowid DESC LIMIT 1`,
          l,
          j.doc,
        )?.page
      const base = target ? s.row(l, target) : undefined
      const v = s.version(l, j.doc, j.rev)
      if (!v.text.trim()) fail('没有可整理的文字')
      if (cfg.fusion && !cfg.target) {
        await this.organize(j, doc, cfg, v)
        return
      }
      const work = compose(v, cfg.rules)
      const chars = work.prompt.length
      if (chars > cfg.limit)
        fail('完整资料和规则共 ' + chars + ' 字符，超过单次上限。请提高预算或改为手动分段整理。')
      s.tx(() => {
        const key = day()
        const used =
          s.one(
            'SELECT chars FROM kb_pub_spend WHERE libraryId=? AND sourceId=? AND day=?',
            l,
            j.sourceId,
            key,
          )?.chars || 0
        if (used + chars > cfg.daily) fail('今日发送预算不足，请调整上限或次日重试')
        s.run(
          'INSERT INTO kb_pub_spend VALUES(?,?,?,?) ON CONFLICT(libraryId,sourceId,day) DO UPDATE SET chars=excluded.chars',
          l,
          j.sourceId,
          key,
          used + chars,
        )
        s.run("UPDATE kb_pub_tasks SET state='running',updated=?,reason='' WHERE id=?", now(), j.id)
      })
      const aborted = new Promise<undefined>((resolve) => {
        this.interrupt = () => resolve(undefined)
      })
      const answer = await Promise.race([this.model(work.prompt), aborted])
      if (!this.active(j.id)) return
      if (!answer) fail('未收到模型回答，请检查 DSH 默认模型和凭据')
      const result = work.read(answer)
      s.tx(() => {
        this.available(j)
        if (j.trial) {
          s.run(
            "UPDATE kb_pub_tasks SET state='trial',preview=?,updated=? WHERE id=?",
            JSON.stringify(result),
            now(),
            j.id,
          )
          return
        }
        this.finish(j, doc, cfg, base, result)
      })
    } catch (e: any) {
      if (!this.stopped)
        this.s.run(
          `UPDATE kb_pub_tasks SET state='failed',updated=?,reason=? WHERE id=? AND state IN ('queued','running')`,
          now(),
          e?.code === 'ERR_SQLITE_ERROR'
            ? '数据库写入失败，请检查存储'
            : String(e?.message || '整理失败').slice(0, 320),
          j.id,
        )
    } finally {
      this.running = false
      this.interrupt = undefined
      if (!this.stopped) this.wake()
    }
  }
  private async organize(j: Row, doc: Row, cfg: Config, v: Row) {
    const s = this.s,
      l = j.libraryId
    const results: TopicResult[] = []
    for (const part of topicParts(v, cfg.rules, cfg.limit)) {
      const n = results.length
      this.available(j)
      const digest = hash(part.prompt)
      const cached = s.one(
        'SELECT result FROM kb_topic_parts WHERE task=? AND part=? AND digest=?',
        j.id,
        n,
        digest,
      )
      if (cached) {
        results.push(JSON.parse(cached.result))
        continue
      }
      const key = day()
      const chars = part.prompt.length
      s.tx(() => {
        const used =
          s.one(
            'SELECT chars FROM kb_pub_spend WHERE libraryId=? AND sourceId=? AND day=?',
            l,
            j.sourceId,
            key,
          )?.chars || 0
        if (chars > cfg.limit || used + chars > cfg.daily)
          fail('本来源今日预算不足，已保留 ' + n + ' 段进度。请次日重试或调整预算。')
        s.run(
          'INSERT INTO kb_pub_spend VALUES(?,?,?,?) ON CONFLICT(libraryId,sourceId,day) DO UPDATE SET chars=excluded.chars',
          l,
          j.sourceId,
          key,
          used + chars,
        )
        s.run(
          "UPDATE kb_pub_tasks SET state='running',updated=?,reason=? WHERE id=?",
          now(),
          '正在整理第 ' + (n + 1) + ' 段',
          j.id,
        )
      })
      const aborted = new Promise<undefined>((resolve) => {
        this.interrupt = () => resolve(undefined)
      })
      const raw = await Promise.race([this.model(part.prompt), aborted])
      if (!this.active(j.id)) return
      this.available(j)
      if (!raw) fail('未收到模型回答，请检查 DSH 默认模型和凭据')
      const result = readTopics(raw, part.parts, v)
      s.run('INSERT OR REPLACE INTO kb_topic_parts VALUES(?,?,?,?)', j.id, n, digest, JSON.stringify(result))
      results.push(result)
    }
    const data = aggregate(results)
    s.tx(() => {
      this.available(j)
      s.run('DELETE FROM kb_topic_parts WHERE task=?', j.id)
      if (j.trial) {
        const preview = {
          title: data.topics.map((t) => t.title).join('、'),
          body: data.topics.map((t) => t.title + '\\n' + t.body).join('\\n\\n'),
          warning: data.topics
            .map((t) => t.warning)
            .filter(Boolean)
            .join('，'),
          refs: data.topics.flatMap((t) => t.refs),
        }
        s.run(
          "UPDATE kb_pub_tasks SET state='trial',preview=?,updated=? WHERE id=?",
          JSON.stringify(preview),
          now(),
          j.id,
        )
        return
      }
      indexConcepts(s, l, doc.id, j.rev, data)
      for (const [n, topic] of data.topics.entries()) {
        // Additional topics are independently reviewable and reversible
        // children of the same run. They never schedule new model requests.
        let job = j
        if (n) {
          job = { ...j, id: uid() }
          s.run(
            `INSERT INTO kb_pub_tasks(id,batchId,libraryId,sourceId,doc,rev,policyVersion,config,trial,state,created,updated)
              VALUES(?,?,?,?,?,?,?,?,0,'running',?,?)`,
            job.id,
            j.batchId,
            l,
            j.sourceId,
            j.doc,
            j.rev,
            j.policyVersion,
            JSON.stringify({ ...cfg, topic: n, parent: j.id }),
            j.created,
            now(),
          )
        }
        const base = subject(s, l, topic.title)
        this.finish(job, doc, cfg, base, topic)
      }
    })
  }
  private finish(j: Row, doc: Row, cfg: Config, base: Row | undefined, result: Suggestion) {
    const { catalog: c, s } = this,
      l = j.libraryId
    const target = base && s.row(l, base.id)
    if (target && (target.status !== 'available' || target.kind !== 'page'))
      fail('目标知识页不可用，请重新选择')
    const history = target && this.info(l, target.id, target.revision)
    const own =
      target &&
      s.one(
        "SELECT 1 FROM kb_pub_tasks WHERE libraryId=? AND doc=? AND published=? AND state='published'",
        l,
        j.doc,
        target.revision,
      )
    const others = target ? s.refs(l, target.id, target.revision).filter((r) => r.doc !== j.doc) : []
    const fusion = cfg.fusion && !cfg.target
    // Only merge into an unmodified, system-maintained topic. A manual edit
    // or a second source with conflicting facts always requires a decision.
    const managed =
      fusion &&
      target &&
      subject(s, l, result.title)?.id === target.id &&
      history?.mode === 'auto' &&
      history?.version === target.version &&
      normalized(target.title) === normalized(result.title)
    const warnings: string[] = []
    if (result.warning) warnings.push(result.warning)
    const current = s.one('SELECT warning FROM kb_pub_inputs WHERE libraryId=? AND doc=?', l, j.doc)
    if (current?.warning) warnings.push(current.warning)
    if (
      target &&
      !managed &&
      (!own ||
        history?.mode !== 'auto' ||
        history.version !== target.version ||
        base?.version !== target.version ||
        others.length)
    )
      warnings.push('目标页包含人工修改、其他来源或更新版本')
    if (fusion && others.some((r) => r.stale)) warnings.push('其他资料版本已变化，请一并核对')
    if (fusion && contradicts(others, result.refs))
      warnings.push('同一主题中的数值可能冲突，请比较引文后采纳')
    if (
      fusion &&
      s.one(
        "SELECT 1 FROM kb_drafts WHERE libraryId=? AND state='pending' AND lower(title)=lower(?)",
        l,
        result.title,
      )
    )
      warnings.push('同名主题尚待审核，请核对避免重复')
    if (
      !fusion &&
      s.one("SELECT 1 FROM kb_pub_tasks WHERE libraryId=? AND doc=? AND state='pending'", l, j.doc)
    )
      warnings.push('此资料还有待审建议，请一并比较')
    const conflicts = detectConflicts(s, l, target?.id, result).filter(
      (r) => !fusion || r.reason !== '存在相同引文',
    )
    if (conflicts.length) warnings.push('现有知识可能重名、重复或与本次依据冲突，请核对适用范围')
    const refs: Row[] = result.refs.map((r) => ({ ...r, doc: j.doc, sourceRev: j.rev }))
    const prior = target ? c.detail(l, target.id) : undefined
    const links = (prior?.links || []).filter(
      (r: Row) =>
        !managed ||
        r.type !== '提及' ||
        [...others, ...refs].some((q) => q.quote.includes(s.row(l, r.target).title)),
    )
    if (fusion) {
      for (const row of s.all(
        `SELECT p.id,p.title FROM kb_topic_keys t JOIN kb_items p ON p.id=t.page AND t.libraryId=p.libraryId
        WHERE p.libraryId=? AND p.status='available' AND p.review=0 AND p.id<>? AND instr(lower(?),lower(p.title))>0 LIMIT 16`,
        l,
        target?.id || '',
        result.body,
      )) {
        if (links.length < 200 && !links.some((e: Row) => e.target === row.id))
          links.push({
            target: row.id,
            type: '提及',
            evidence:
              result.refs
                .find((r) => normalized(r.quote).includes(normalized(row.title)))
                ?.quote.slice(0, 500) || row.title,
          })
      }
    }
    const allRefs = [...others, ...refs]
    if (fusion && relationConflict(s, l, allRefs)) warnings.push('引文中的关系存在冲突，请核对对应原句')
    if (allRefs.length > 64) fail('合并后超过 64 条引文，请拆分主题或精简整理规则')
    for (const hit of conflicts)
      if (links.length < 200 && !links.some((r: Row) => r.target === hit.id))
        links.push({ target: hit.id, type: '待核对', evidence: hit.reason })
    const draft = c.draft(
      {
        libraryId: l,
        pageId: target?.id,
        baseVersion: target?.version,
        title: target?.title || result.title,
        body:
          fusion && (!target || managed)
            ? synthesize(allRefs)
            : (others.length || cfg.target || (target && !own)) && prior
              ? prior.text + '\n\n' + result.body
              : result.body,
        folderId: target?.folderId ?? (cfg.folderId || doc.folderId),
        links,
        refs: allRefs,
      },
      '来源整理',
      true,
    )
    s.run('UPDATE kb_pub_drafts SET conflicts=? WHERE draft=?', JSON.stringify(conflicts), draft.id)
    s.run(
      "UPDATE kb_pub_tasks SET state='pending',draft=?,reason=?,updated=? WHERE id=?",
      draft.id,
      warnings.join('；'),
      now(),
      j.id,
    )
    if (cfg.mode !== 'auto' || warnings.length) return
    this.approving = draft.id
    try {
      const published = c.review('draft.decide', {
        libraryId: l,
        id: draft.id,
        state: 'approved',
        expectedRevision: 1,
      })
      if (fusion && 'pageId' in published && published.pageId) {
        s.run(
          'INSERT OR REPLACE INTO kb_topic_keys VALUES(?,?,?)',
          l,
          normalized(result.title),
          published.pageId,
        )
      }
    } finally {
      this.approving = undefined
    }
  }
  private rollback(j: Row) {
    const s = this.s,
      l = j.libraryId,
      p = s.row(l, j.page)
    const history = this.info(l, p.id, p.revision)
    if (p.revision !== j.published || history?.version !== p.version || p.status !== 'available') {
      s.run("UPDATE kb_pub_tasks SET reason='发布后另有修改，请在历史中核对并恢复' WHERE id=?", j.id)
      return false
    }
    if (j.previous) {
      const d = this.catalog.review('page.revert', {
        libraryId: l,
        id: p.id,
        expectedRevision: p.version,
        revision: j.previous,
      })
      const stale = s.refs(l, p.id, j.previous).some((r) => r.stale)
      if (!('id' in d)) fail('历史版本读取失败')
      // A historical restoration retains historical evidence. An outdated
      // revision is never returned as verified by search, MCP or export.
      try {
        if (stale) this.restoring = d.id
        this.catalog.review('draft.decide', {
          libraryId: l,
          id: d.id,
          expectedRevision: 1,
          state: 'approved',
        })
      } finally {
        this.restoring = undefined
      }
    } else {
      s.run(
        "UPDATE kb_items SET status='withdrawn',updated=?,version=version+1 WHERE libraryId=? AND id=?",
        now(),
        l,
        p.id,
      )
      s.index.enqueue(l, p.id)
      this.catalog.index(l, 'page', p.id)
    }
    s.run("UPDATE kb_pub_tasks SET state='withdrawn',reason='',updated=? WHERE id=?", now(), j.id)
    s.touch(l, 'publish.rollback', p.id)
    return true
  }
  private list(l: string, i: Row) {
    const sourceId = String(i.sourceId || '')
    const query = String(i.query || '').slice(0, 256)
    const args = [l, sourceId, sourceId]
    const s = this.s
    const where = " WHERE t.libraryId=? AND (?='' OR t.sourceId=?)"
    if (i.batchId) {
      const rows = s.all(
        `SELECT t.*,d.title FROM kb_pub_tasks t JOIN kb_items d ON d.libraryId=t.libraryId AND d.id=t.doc` +
          where +
          ' AND t.batchId=? AND instr(lower(d.title),lower(?))>0 ORDER BY t.created,t.rowid LIMIT 31 OFFSET ?',
        ...args,
        i.batchId,
        query,
        offset(i),
      )
      return {
        items: rows
          .slice(0, 30)
          .map(({ preview, config, ...row }) => ({ ...row, preview: JSON.parse(preview || 'null') })),
        more: rows.length > 30,
      }
    }
    const rows = s.all(
      `SELECT t.batchId,t.sourceId,coalesce(s.name,'手动添加') name,t.trial,min(t.created) created,
       count(*) total,sum(t.state='pending') pending,sum(t.state='published') published,sum(t.state='failed') failed,
       sum(t.state='queued' OR t.state='running') active,sum(t.state='paused') paused,sum(t.state='canceled') canceled,
       sum(t.state='trial') tested,sum(t.state='withdrawn') withdrawn,sum(t.state='rejected') rejected
       FROM kb_pub_tasks t LEFT JOIN sync_sources s ON s.libraryId=t.libraryId AND s.id=t.sourceId` +
        where +
        " AND instr(lower(coalesce(s.name,'手动添加')),lower(?))>0 GROUP BY t.batchId ORDER BY created DESC,t.batchId LIMIT 31 OFFSET ?",
      ...args,
      query,
      offset(i),
    )
    return { items: rows.slice(0, 30), more: rows.length > 30 }
  }
  private schedule(i: Row, trial: boolean, save: boolean) {
    const s = this.s,
      l = i.libraryId,
      id = required(i.sourceId)
    const src = this.source(l, id)
    const previous = this.policy(l, id)
    if (previous.version !== i.expectedRevision) fail('策略已变化，请刷新后重试', 'CONFLICT')
    if (trial && save) fail('试跑不会更改策略')
    const cfg = save || trial ? configuration.parse(i.config) : previous.config
    const enabled = trial || (save ? cfg.mode !== 'collect' && i.enabled === true : previous.enabled)
    if (enabled) {
      if (!src.enabled) fail('请先启用来源')
      if (i.authorized !== true || (!trial && cfg.mode === 'auto' && i.confirmed !== true))
        fail('请确认模型发送范围与发布权限')
      if (cfg.target) {
        const p = s.row(l, cfg.target)
        if (p.kind !== 'page' || p.status !== 'available') fail('请选择本库已发布知识页')
      }
      s.folder(l, cfg.folderId)
    }
    const version =
      previous.version +
      Number(
        save && (previous.enabled !== enabled || JSON.stringify(previous.config) !== JSON.stringify(cfg)),
      )
    if (save && version !== previous.version) {
      s.run(
        'INSERT OR REPLACE INTO kb_pub_policy VALUES(?,?,?,?,?)',
        l,
        id,
        version,
        Number(enabled),
        JSON.stringify(cfg),
      )
      s.run(
        "UPDATE kb_pub_tasks SET state='canceled',reason='策略或授权已变化' WHERE libraryId=? AND sourceId=? AND state IN ('queued','running','paused')",
        l,
        id,
      )
      s.touch(l, 'publish.policy', id)
    }
    if (save && (!enabled || !i.include)) return { version, added: 0 }
    if (!enabled) fail('请先授权并启用后台整理')
    const chosen = z
      .array(z.string().min(1).max(512))
      .max(500)
      .parse(i.ids || [])
    if (trial && !chosen.length) fail('请选择要试跑的资料')
    const batchId = uid()
    let added = 0
    const docs = s.all(
      `SELECT d.id,d.revision,j.state,j.rev` +
        byDocument +
        " AND d.status='available' AND (?=0 OR d.id IN (SELECT value FROM json_each(?)))",
      l,
      id,
      chosen.length,
      JSON.stringify(chosen),
    )
    for (const doc of docs) {
      if (
        !chosen.length &&
        doc.rev === doc.revision &&
        ['published', 'pending', 'rejected', 'withdrawn'].includes(doc.state)
      )
        continue
      added += this.enqueue(l, id, doc.id, doc.revision, version, cfg, batchId, trial)
    }
    return { version, added, batchId: added ? batchId : undefined }
  }
  private act(i: Row) {
    const s = this.s,
      l = i.libraryId
    const batch = required(i.batchId)
    const rows = s.all(
      'SELECT * FROM kb_pub_tasks WHERE libraryId=? AND batchId=? AND (? IS NULL OR id=?) ORDER BY rowid DESC',
      l,
      batch,
      i.id || null,
      i.id || null,
    )
    if (!rows.length) fail('找不到该批次')
    let changed = 0,
      skipped = 0
    for (const j of rows) {
      if (i.action === 'rollback' && j.state === 'published') {
        if (i.confirmed !== true) fail('请确认撤回影响')
        if (!this.rollback(j)) skipped++
        else changed++
      } else {
        const state =
          i.action === 'pause' && ['queued', 'running'].includes(j.state)
            ? 'paused'
            : i.action === 'cancel' && ['queued', 'running', 'paused'].includes(j.state)
              ? 'canceled'
              : (i.action === 'resume' && j.state === 'paused') ||
                  (i.action === 'retry' && ['failed', 'canceled'].includes(j.state))
                ? 'queued'
                : ''
        if (!state) continue
        if (state === 'queued') this.available(j)
        s.run("UPDATE kb_pub_tasks SET state=?,reason='',updated=? WHERE id=?", state, now(), j.id)
        changed++
      }
    }
    this.wake()
    return { changed, skipped }
  }
  call(op: string, i: Row): any {
    const l = i.libraryId,
      s = this.s
    if (op === 'publish.sources') {
      const rows = s.all(
        `SELECT d.*,p.config,p.enabled active,p.version,
       (SELECT count(*) FROM kb_items WHERE libraryId=? AND sourceId=d.id AND kind='doc' AND status='available') documents
       FROM (SELECT 'manual' id,'手动添加' name,1 enabled UNION ALL SELECT id,name,enabled FROM sync_sources WHERE libraryId=? AND deleted=0) d
       LEFT JOIN kb_pub_policy p ON p.libraryId=? AND p.sourceId=d.id WHERE instr(lower(d.name),lower(?))>0
       ORDER BY d.id='manual' DESC,d.name,d.id LIMIT 31 OFFSET ?`,
        l,
        l,
        l,
        String(i.query || '').slice(0, 256),
        offset(i),
      )
      return {
        items: rows
          .slice(0, 30)
          .map(({ config, ...r }) => ({ ...r, mode: JSON.parse(config || '{}').mode || 'collect' })),
        more: rows.length > 30,
      }
    }
    if (op === 'publish.policy') {
      const id = required(i.sourceId)
      const source = this.source(l, id),
        policy = this.policy(l, id),
        cfg = policy.config
      const counts = s.one(
        `SELECT count(*) total,sum(CASE WHEN d.status='available' THEN coalesce(x.chars,0) ELSE 0 END) chars,
        count(*) FILTER(WHERE d.status='available' AND x.chars IS NULL) unknown,
        count(*) FILTER(WHERE d.status='available' AND j.id IS NULL) fresh,
        count(*) FILTER(WHERE d.status='available' AND j.rev=d.revision AND j.state='published') current,
        count(*) FILTER(WHERE d.status='available' AND j.rev<>d.revision) outdated,
        count(*) FILTER(WHERE d.status='available' AND j.rev=d.revision AND j.state='rejected') rejected,
        count(*) FILTER(WHERE d.status='available' AND j.rev=d.revision AND j.state='pending') pending,
        count(*) FILTER(WHERE d.status='error') errors` + byDocument,
        l,
        id,
      )
      return {
        source,
        ...policy,
        config: policy.version ? cfg : { ...cfg, fusion: true },
        counts,
        folder: s.path(l, cfg.folderId),
        target: cfg.target ? s.row(l, cfg.target).title : '',
        spent:
          s.one('SELECT chars FROM kb_pub_spend WHERE libraryId=? AND sourceId=? AND day=?', l, id, day())
            ?.chars || 0,
      }
    }
    if (op === 'publish.documents') {
      const rows = s.all(
        'SELECT d.id,d.title,d.revision,x.chars,j.state' +
          byDocument +
          " AND d.status='available' AND instr(lower(d.title),lower(?))>0 ORDER BY d.title,d.id LIMIT 31 OFFSET ?",
        l,
        required(i.sourceId),
        String(i.query || '').slice(0, 256),
        offset(i),
      )
      return { items: rows.slice(0, 30), more: rows.length > 30 }
    }
    if (op === 'publish.list') return this.list(l, i)
    return s.tx(() => {
      if (op === 'publish.action') return this.act(i)
      if (op === 'publish.save' || op === 'publish.run')
        return this.schedule(i, i.trial === true, op === 'publish.save')
      fail('没有这个整理操作')
    })
  }
}
