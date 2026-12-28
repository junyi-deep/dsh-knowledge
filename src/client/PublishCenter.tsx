import { useEffect, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Folder,
  History,
  RefreshCw,
  Settings2,
  Check,
  Pause,
  Play,
  Square,
  Undo2,
  RotateCcw,
} from 'lucide-react'
import { Btn, Input, Modal, Textarea } from '../ui'
import { Choose, Filter, Save, date, useData, type Call, type Row } from './common'

type Props = {
  libraryId: string
  call: Call
  notify: (message: string) => void
  open?: (r: { id: string; kind: 'draft' | 'page' | 'doc' }) => void
  sourceId?: string
  close?: () => void
}
const modes: Row = { collect: '仅索引原文', auto: '自动整理知识', review: '整理后审核' }
const labels: Row = {
  queued: '排队中',
  running: '整理中',
  paused: '已暂停',
  pending: '待审核',
  published: '已发布',
  rejected: '已驳回',
  canceled: '已取消',
  trial: '试跑完成',
  failed: '失败',
  withdrawn: '已撤回',
}
const descriptions: Row = {
  published: '已发布',
  pending: '待审核',
  active: '进行中',
  paused: '暂停',
  failed: '失败',
  tested: '试跑完成',
  withdrawn: '已撤回',
  canceled: '取消',
  rejected: '驳回',
}
const summary = (r: Row) =>
  Object.keys(descriptions)
    .filter((k) => r[k])
    .map((k) => r[k] + ' ' + descriptions[k])
    .join(' · ')

function Pager({ offset, change, more }: { offset: number; change: (i: number) => void; more?: boolean }) {
  if (!offset && !more) return null
  return (
    <footer className="pub-bar">
      <Btn className="icon" tip="上一页" disabled={!offset} onClick={() => change(offset - 30)}>
        <ChevronLeft />
      </Btn>
      第 {1 + offset / 30} 页
      <Btn className="icon" tip="下一页" disabled={!more} onClick={() => change(offset + 30)}>
        <ChevronRight />
      </Btn>
    </footer>
  )
}

function Sample({
  call,
  sourceId,
  selected,
  done,
  close,
}: {
  call: Call
  sourceId: string
  selected: Row[]
  done: (v: Row[]) => void
  close: () => void
}) {
  const [query, search] = useState(''),
    [offset, page] = useState(0),
    [docs, select] = useState(selected)
  const { value, error } = useData(call, 'publish.documents', { sourceId, query, offset })
  return (
    <Modal title="选择已有资料" close={close} description="只显示已提取的文档。提交后按当前版本整理。">
      <Filter
        hint="按标题查找"
        query={query}
        set={(v) => {
          search(v)
          page(0)
        }}
      />
      <div className="k-choices scroll">
        {error && <span role="alert">{error}</span>}
        {value && !value.items.length && <p className="k-hint">没有符合条件的可用资料</p>}
        {value?.items.map((r: Row) => {
          const active = docs.some((d) => r.id === d.id)
          return (
            <Btn
              className="nav"
              key={r.id}
              tip={(active ? '取消选择 ' : '选择 ') + r.title}
              aria-pressed={active}
              onClick={() => select(active ? docs.filter((d) => d.id !== r.id) : [...docs, r])}
            >
              <span className="k-truncate">{r.title}</span>
              {r.chars ? r.chars + ' 字符' : ''}
              {active && <Check />}
            </Btn>
          )
        })}
      </div>
      <Pager offset={offset} change={page} more={value?.more} />
      <div className="pub-bar">
        <Btn tip="清空选择" onClick={() => select([])}>
          清空
        </Btn>
        <Btn tip="使用选中的资料" className="primary" disabled={docs.length > 500} onClick={() => done(docs)}>
          选定 {docs.length} 份
        </Btn>
        {docs.length > 500 && '每次最多选 500 份'}
      </div>
    </Modal>
  )
}
type PolicyProps = { info: Row; call: Call; done: (res: Row, trial: boolean) => void }
function Policy({ info, call, done }: PolicyProps) {
  const [cfg, edit] = useState<Row>(info.config),
    [authorized, allow] = useState(!!info.enabled),
    [confirmed, confirm] = useState(false)
  const [include, backfill] = useState(false),
    [sample, select] = useState<Row[]>([])
  const [picker, show] = useState(''),
    [folder, setFolder] = useState(info.folder),
    [target, setTarget] = useState(info.target)
  const { source, counts } = info
  const set = (v: Row) => {
    edit({ ...cfg, ...v })
    confirm(false)
  }
  const auto = cfg.mode === 'auto',
    enabled = cfg.mode !== 'collect'
  const count = sample.length || counts.fresh + counts.outdated
  const estimate = sample.length ? sample.reduce((n, d) => n + (d.chars || 0), 0) : counts.chars
  const unknown = sample.length ? sample.some((d) => !d.chars) : counts.unknown
  const submit = async (trial: boolean, disable = false) => {
    const config = { ...cfg, limit: Number(cfg.limit), daily: Number(cfg.daily) }
    if (
      enabled &&
      (!Number.isInteger(config.limit) ||
        config.limit < 500 ||
        config.limit > 60000 ||
        !Number.isInteger(config.daily) ||
        config.daily < 500 ||
        config.daily > 5000000)
    )
      throw Error('单次上限为 500–60000，每日上限为 500–5000000 字符。')
    if (enabled && !disable && !authorized) throw Error('请先授权向 DSH 默认模型发送资料。')
    if (auto && !disable && !trial && !confirmed) throw Error('请确认发布目标和可见范围。')
    const result = await call(trial ? 'publish.run' : 'publish.save', {
      sourceId: source.id,
      expectedRevision: info.version,
      config,
      trial,
      enabled: enabled && !disable,
      authorized,
      confirmed,
      include: !disable && include,
      ids: sample.map((d) => d.id),
      requestId: crypto.randomUUID(),
    })
    done(result, trial)
  }
  return (
    <>
      <div className="pub-form scroll">
        <p className="k-hint">
          当前为{modes[info.config.mode]}
          {!info.enabled && info.config.mode !== 'collect' ? '（未启用）' : ''} ·
          修改只适用于此来源，已发布内容保留。
        </p>
        <div className="pub-bar" role="group" aria-label="整理策略">
          {Object.keys(modes).map((mode) => (
            <Btn
              key={mode}
              aria-pressed={mode === cfg.mode}
              tip={modes[mode]}
              className={mode === cfg.mode ? 'primary' : ''}
              onClick={() => set({ mode })}
            >
              {modes[mode]}
            </Btn>
          ))}
        </div>
        {!enabled ? (
          <p>只在本机提取关系，不调用整理模型。授权后可直接问原文，无需发布。</p>
        ) : (
          <>
            <p className="k-hint">
              {auto
                ? '证据一致时自动发布，发现冲突或人工编辑会转入待处理。'
                : '先生成草稿，采纳后才对获准读者可见。'}
            </p>
            <label className="pub-check">
              <input
                type="checkbox"
                checked={!!cfg.fusion && !cfg.target}
                onChange={(e) => set({ fusion: e.currentTarget.checked, target: '' })}
              />
              按主题合并多份资料，随原文更新
            </label>
            <h4>主题目录与目标</h4>
            <div className="pub-bar">
              <Btn tip="选择知识主题目录" onClick={() => show('folder')}>
                <Folder />
                {cfg.folderId ? folder : '沿用资料目录'}
              </Btn>
              <Btn tip="指定已有知识主题，变更前始终核对" onClick={() => show('page')}>
                <FileText />
                {cfg.target ? target : cfg.fusion ? '按主题自动归类' : '逐份摘录'}
              </Btn>
              {(cfg.folderId || cfg.target) && (
                <Btn tip="恢复逐份整理和原目录" onClick={() => set({ folderId: '', target: '' })}>
                  恢复默认
                </Btn>
              )}
            </div>
            <label>
              整理规则
              <Textarea
                value={cfg.rules}
                maxLength={2000}
                placeholder="例如，优先摘录操作步骤和适用条件"
                onChange={(e) => set({ rules: e.target.value })}
              />
            </label>
            <p className="k-hint">
              {cfg.target
                ? '只向指定主题提交修改建议，保留原目录。'
                : cfg.fusion
                  ? '同库自动生成的同名主题会合并并注明出处。仅在本机合并，不向模型发送其他资料。'
                  : '每份资料分别摘录原句。'}
            </p>
            <h4>DSH 默认模型</h4>
            <p className="k-hint">
              在 DSH 设置选择模型。仅发送此次来源的标题、提取正文和整理规则。
              {cfg.fusion && !cfg.target
                ? '长文会分段处理，达到每日上限后可次日重试。'
                : '每份完整发送一次，超限暂停该项。'}
              按输入字符限制用量，实际费用由提供方决定。
            </p>
            <div className="pub-limits">
              <label>
                单次上限
                <Input
                  type="number"
                  min={500}
                  max={60000}
                  value={cfg.limit}
                  onChange={(e) => set({ limit: e.target.value })}
                />
              </label>
              <label>
                每日上限
                <Input
                  type="number"
                  min={500}
                  max={5000000}
                  value={cfg.daily}
                  onChange={(e) => set({ daily: e.target.value })}
                />
              </label>
            </div>
            <small>本来源今日已计 {info.spent} 字符，按本地日期重置。</small>
            <label className="pub-check">
              <input type="checkbox" checked={authorized} onChange={(e) => allow(e.target.checked)} />
              允许后台交给 DSH 当前默认模型处理，切换模型会更改接收方。提取的关系会加入本库图谱。
            </label>
            {auto && (
              <label className="pub-check">
                <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
                确认自动发布到本库，已授权读取知识主题的会话和连接可看到正文及引文
              </label>
            )}
            <h4>已有资料</h4>
            <p className="k-hint">
              未整理 {counts.fresh} · 已是最新 {counts.current} · 过期 {counts.outdated} · 已驳回{' '}
              {counts.rejected} · 待审 {counts.pending} · 提取失败 {counts.errors}
            </p>
            <label className="pub-check">
              <input type="checkbox" checked={include} onChange={(e) => backfill(e.target.checked)} />
              同时整理已有的 {count} 份资料
            </label>
            <div className="pub-bar">
              <Btn tip="选择要试跑或补处理的资料" onClick={() => show('docs')}>
                {sample.length ? '已选 ' + sample.length + ' 份' : '选几份试跑'}
              </Btn>
              {sample.length > 0 && (
                <Save className="" tip="本次发送给模型，仅预览结果" run={() => submit(true)}>
                  调用模型试跑
                </Save>
              )}
            </div>
            <small>
              {sample.length ? '已选' : '全部可用'}正文约 {estimate || 0} 字符
              {unknown ? '，部分旧资料字数未知' : ''}。试跑也消耗预算，不会发布或更改策略。
            </small>
            <p className="k-hint">
              {include ? '自动跳过同一规则已处理的版本。' : '默认只处理今后的新增与正文变化。'}
            </p>
          </>
        )}
      </div>
      <footer className="pub-bar">
        {enabled && (
          <Save className="" tip="保存配置并关闭后台处理" run={() => submit(false, true)}>
            仅保存，不启用
          </Save>
        )}
        <Save tip="保存来源发布策略" run={() => submit(false)}>
          {enabled ? '保存并启用' : '保存策略'}
        </Save>
      </footer>
      {picker === 'docs' ? (
        <Sample
          call={call}
          sourceId={source.id}
          selected={sample}
          done={(d) => {
            select(d)
            show('')
          }}
          close={() => show('')}
        />
      ) : (
        picker && (
          <Choose
            title={picker === 'page' ? '选择目标知识主题' : '选择目录'}
            op={picker === 'page' ? 'browse.list' : 'folder.list'}
            input={picker === 'page' ? { kind: 'page', onlyAvailable: true } : {}}
            call={call}
            select={(r) => {
              if (picker === 'page') {
                setTarget(r.title)
                set({ target: r.id })
              } else {
                setFolder(r.path || r.name)
                set({ folderId: r.id })
              }
              show('')
            }}
            close={() => show('')}
          />
        )
      )}
    </>
  )
}
export default function PublishCenter({ libraryId, call, notify, open, sourceId, close }: Props) {
  const [view, show] = useState(sourceId ? 'policy' : 'sources'),
    [source, select] = useState(sourceId || ''),
    [batch, pick] = useState<Row>({})
  const [epoch, refresh] = useState(0),
    [offset, page] = useState(0),
    [query, search] = useState(''),
    [rollback, ask] = useState<Row>()
  const [preview, inspect] = useState<Row>()
  const policy = view === 'policy',
    detail = view === 'batch',
    tasks = view === 'list',
    sources = view === 'sources'
  const { value, error } = useData(
    call,
    policy ? 'publish.policy' : sources ? 'publish.sources' : 'publish.list',
    {
      libraryId,
      sourceId: policy ? source : sourceId,
      batchId: detail ? batch.batchId : undefined,
      query,
      offset,
    },
    epoch,
  )
  const update = () => refresh((n) => n + 1)
  const nav = (name: string) => {
    page(0)
    search('')
    show(name)
  }
  const back = () => {
    if (detail) nav('list')
    else if (sourceId && close) close()
    else nav('sources')
  }
  const working = value?.items?.some((i: Row) => i.active > 0 || ['queued', 'running'].includes(i.state))
  useEffect(() => {
    if (!working || sources) return
    const timer = setTimeout(update, 1800)
    return () => clearTimeout(timer)
  }, [working, sources, epoch])
  const act = async (target: Row, action: string) => {
    try {
      const res = await call('publish.action', {
        batchId: target.batchId,
        id: target.id,
        action,
        confirmed: action === 'rollback',
        requestId: crypto.randomUUID(),
      })
      notify('已处理 ' + res.changed + ' 项' + (res.skipped ? '，' + res.skipped + ' 项需人工核对' : ''))
      update()
    } catch (e: any) {
      notify(e.message)
    }
  }
  const controls = (row: Row) => (
    <>
      {!!row.active && (
        <Btn className="icon" tip="暂停这一批未完成的整理" onClick={() => act(row, 'pause')}>
          <Pause />
        </Btn>
      )}
      {!!row.paused && (
        <Btn className="icon" tip="继续这一批未完成的整理" onClick={() => act(row, 'resume')}>
          <Play />
        </Btn>
      )}
      {!!(row.active || row.paused) && (
        <Btn className="icon" tip="取消这一批未完成的整理" onClick={() => act(row, 'cancel')}>
          <Square />
        </Btn>
      )}
      {!!row.published && (!row.id || row.state === 'published') && (
        <Btn className="icon" tip={row.id ? '撤回此页' : '撤回整批发布'} onClick={() => ask(row)}>
          <Undo2 />
        </Btn>
      )}
    </>
  )
  return (
    <section className="pub-root" aria-label="整理与发布">
      <header className="pub-bar">
        {(policy || detail || close) && (
          <Btn className="icon" tip="返回上一级" onClick={back}>
            <ChevronLeft />
          </Btn>
        )}
        {policy ? (
          <>
            <strong className="k-truncate">{value?.source.name} · 发布策略</strong>
            <Btn tip="查看此来源整理批次" onClick={() => nav('list')}>
              <History />
              批次
            </Btn>
          </>
        ) : detail ? (
          <strong className="k-truncate">{batch.name} · 批次明细</strong>
        ) : (
          <>
            {!sourceId && (
              <Btn tip="按来源设置发布策略" aria-pressed={sources} onClick={() => nav('sources')}>
                发布策略
              </Btn>
            )}
            <Btn tip="查看整理与发布历史" aria-pressed={tasks} onClick={() => nav('list')}>
              整理批次
            </Btn>
          </>
        )}
        {!policy && (
          <Btn className="icon ml-auto" tip="刷新整理记录" onClick={update}>
            <RefreshCw />
          </Btn>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {policy ? (
        value && (
          <Policy
            key={value.source.id + ':' + value.version}
            info={value}
            call={call}
            done={(r, trial) => {
              if (!r.batchId) {
                notify(trial ? '这些版本已试跑，请查看整理批次' : '策略已保存')
                update()
                return
              }
              notify('已加入 ' + r.added + ' 份资料')
              pick({ batchId: r.batchId, name: value.source.name })
              nav('batch')
            }}
          />
        )
      ) : (
        <>
          <div className="pub-bar">
            <Filter
              hint={detail ? '搜索资料标题' : '搜索来源'}
              query={query}
              set={(v) => {
                search(v)
                page(0)
              }}
            />
          </div>
          <div className="pub-rows scroll">
            {value?.items.map((r: Row) =>
              sources ? (
                <div className="pub-row" key={r.id}>
                  <Btn
                    tip={'设置发布策略 ' + r.name}
                    onClick={() => {
                      select(r.id)
                      nav('policy')
                    }}
                  >
                    <span className="k-truncate">{r.name}</span>
                    <small>{r.documents} 份可用</small>
                  </Btn>
                  <span>
                    {modes[r.mode]}
                    {!r.active && r.mode !== 'collect' ? ' · 未启用' : ''}
                  </span>
                  <Btn
                    className="icon"
                    tip={'编辑来源发布策略 ' + r.name}
                    onClick={() => {
                      select(r.id)
                      nav('policy')
                    }}
                  >
                    <Settings2 />
                  </Btn>
                </div>
              ) : tasks ? (
                <div className="pub-row" key={r.batchId}>
                  <Btn
                    tip={'查看整理批次 ' + r.name + ' ' + date(r.created)}
                    onClick={() => {
                      pick(r)
                      nav('batch')
                    }}
                  >
                    <span className="k-truncate">
                      {r.name}
                      {r.trial ? ' · 试跑' : ''}
                    </span>
                    <small>{date(r.created)}</small>
                  </Btn>
                  <span>{summary(r)}</span>
                  {controls(r)}
                </div>
              ) : (
                <div className="pub-row" key={r.id}>
                  <Btn
                    tip={'查看资料 ' + r.title}
                    onClick={() => (open ? open({ id: r.doc, kind: 'doc' }) : inspect(r))}
                  >
                    <span className="k-truncate">{r.title}</span>
                    <small>
                      规则 v{r.policyVersion} · {date(r.updated)}
                    </small>
                  </Btn>
                  <span className={r.state === 'failed' ? 'k-danger' : ''}>{labels[r.state]}</span>
                  {r.preview?.body && (
                    <Btn tip="查看试跑结果" onClick={() => inspect(r)}>
                      预览
                    </Btn>
                  )}
                  {open && r.preview?.restore && (
                    <Btn tip="核对恢复草稿" onClick={() => open({ id: r.preview.restore, kind: 'draft' })}>
                      恢复草稿
                    </Btn>
                  )}
                  {open && r.draft && (
                    <Btn
                      tip={r.state === 'published' ? '查看已发布知识主题' : '查看审核详情'}
                      onClick={() =>
                        r.state === 'published'
                          ? open({ id: r.page, kind: 'page' })
                          : open({ id: r.draft, kind: 'draft' })
                      }
                    >
                      {r.state === 'published' ? '查看' : '核对'}
                    </Btn>
                  )}
                  {['failed', 'canceled'].includes(r.state) && (
                    <Btn className="icon" tip="仅重试此项" onClick={() => act(r, 'retry')}>
                      <RotateCcw />
                    </Btn>
                  )}
                  {controls(r)}
                  {r.reason && <p className="pub-reason">{r.reason}</p>}
                </div>
              ),
            )}
            {value && !value.items.length && (
              <p className="k-hint">
                {query
                  ? '没有匹配项'
                  : detail
                    ? '该批次没有资料'
                    : '还没有整理批次。选择来源并启用整理后，进度会显示在这里。'}
              </p>
            )}
          </div>
          <Pager offset={offset} change={page} more={value?.more} />
        </>
      )}
      {rollback && (
        <Modal
          title={rollback.id ? '撤回此页' : '撤回整批发布'}
          close={() => ask(undefined)}
          description="新增页将退出检索。更新页将恢复上一版，旧引文失效时标为待核对。有后续修改的页会跳过。已进入会话和导出的副本无法收回。"
        >
          <Save
            className="k-danger"
            tip="确认撤回发布"
            run={async () => {
              await act(rollback, 'rollback')
              ask(undefined)
            }}
          >
            确认撤回
          </Save>
        </Modal>
      )}
      {preview && (
        <Modal title={preview.title} close={() => inspect(undefined)}>
          <div className="pub-excerpt scroll">
            {preview.preview?.body || preview.reason || labels[preview.state]}
            {preview.preview?.refs?.map((r: Row, i: number) => (
              <blockquote key={i}>{r.quote}</blockquote>
            ))}
            {preview.preview?.warning}
          </div>
        </Modal>
      )}
    </section>
  )
}
export function DraftChanges({
  seed,
  refs,
  replace,
}: {
  seed: Row
  refs: Row[]
  replace: (rows: Row[]) => void
}) {
  const conflict = seed.current && seed.current.version !== seed.baseVersion
  const refsView = (items: Row[]) =>
    items.map((r, n) => (
      <blockquote key={n}>
        {r.title} · {r.locator}
        <br />
        {r.quote}
      </blockquote>
    ))
  return (
    <>
      {seed.reason && <p className="k-danger">{seed.reason}</p>}
      {seed.current && (
        <details open={!!conflict}>
          <summary data-tip="对照基准、现行版本和草稿">对照当前内容 · v{seed.current.version}</summary>
          <div className="pub-compare">
            {conflict && seed.baseline && (
              <div>
                <b>原基准 v{seed.baseVersion}</b>
                <p>{seed.baseline}</p>
              </div>
            )}
            <div>
              <b>现行 v{seed.current.version}</b>
              <p>{seed.current.text}</p>
              {refsView(seed.current.refs || [])}
            </div>
            <div>
              <b>本次建议</b>
              <p>{seed.body}</p>
              {refsView(refs)}
            </div>
          </div>
        </details>
      )}
      {seed.conflicts?.map((hit: Row) => (
        <div className="pub-compare" key={hit.id}>
          <div>
            <b>已有 · {hit.title}</b>
            <p>{hit.text}</p>
            {refsView(hit.refs)}
          </div>
          <div>
            <b>本次建议</b>
            <p>{seed.body}</p>
            {refsView(refs)}
          </div>
        </div>
      ))}
      {refs.map(
        (r, index) =>
          r.stale && (
            <div key={index} className="pub-compare">
              <div>
                <b className="k-danger">原文版本已变化 · {r.sourceRev.slice(0, 8)}</b>
                {refsView([r])}
              </div>
              <div>
                {r.current ? (
                  <>
                    <b>当前版本 · {r.current.sourceRev.slice(0, 8)}</b>
                    {refsView([r.current])}
                    <Btn
                      tip="用当前段落替换旧引文，正文仍需核对"
                      onClick={() => replace(refs.map((x, i) => (i === index ? r.current : x)))}
                    >
                      采用当前引文
                    </Btn>
                  </>
                ) : (
                  '原文不可用，请移除失效引用并更换依据。'
                )}
              </div>
            </div>
          ),
      )}
    </>
  )
}
