import { useEffect, useState, useRef, type ReactNode } from 'react'
import {
  ScanText,
  ScanEye,
  FileCheck2,
  Pause,
  Play,
  RotateCcw,
  Image as Photo,
  X,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react'
import { Btn, Input, Menu } from '../ui'
import { type Row, type Call, useData, Filter, Save } from './common'

const labels: Row = {
  complete: '已收录',
  missing: '待识别',
  sparse: '正文不足',
  partial: '部分收录',
  repair: '可修复',
  unknown: '待检查',
}
const states: Row = {
  waiting: '自动等待',
  running: '处理中',
  queued: '排队中',
  paused: '已暂停',
  failed: '失败',
  done: '完成',
}
const modes: Row = {
  repair: '修复正文',
  audit: '检查覆盖率',
  ocr: '本机识别',
  vision: '图片解析',
  auto: '自动处理',
}
const actionNames: Row = { pause: '暂停', resume: '继续', retry: '重试', cancel: '取消' }
const glyphs: Row = { pause: Pause, resume: Play, retry: RotateCcw, cancel: X }
const fmt = (d: Row) => (d.restricted ? '限制复制' : labels[d.level] || '待检查')
export function ImagePreview({
  call,
  id,
  libraryId,
  revision,
  locator,
  auto = false,
}: {
  call: Call
  id: string
  libraryId?: string
  revision: string
  locator: string
  auto?: boolean
}) {
  const page = Number(locator?.match(/^(?:第 |图片 )(\d+)/)?.[1])
  const [opened, set] = useState(auto || /图片|视觉解析|模型转写|文字识别|待核对/.test(locator))
  const { value, error } = useData(call, page && opened && id && revision ? 'media.preview' : '', {
    ...(libraryId ? { libraryId } : {}),
    docId: id,
    revision,
    page,
  })
  if (!page || !id || !revision) return null
  return (
    <div className="k-img-proof">
      <Btn tip={opened ? '收起图片证据' : '查看当前版本的图片证据'} onClick={() => set(!opened)}>
        <Photo />
        {opened ? '收起原图' : '查看原图'} · {locator}
      </Btn>
      {opened &&
        (error ? (
          <span role="alert">{error}</span>
        ) : value ? (
          <img
            loading="lazy"
            alt={locator + ' 原图预览'}
            src={'data:' + value.mimeType + ';base64,' + value.data}
          />
        ) : (
          <span className="k-hint">正在核对原件与版本…</span>
        ))}
    </div>
  )
}

type Props = {
  call: Call
  sourceId: string
  docId?: string
  costs?: () => void
  refresh?: () => void
  onOpen?: (target: { id: string; kind: 'doc' }) => void
}
function Toggle({
  checked,
  set,
  children,
}: {
  checked: boolean
  set: (v: boolean) => void
  children: ReactNode
}) {
  return (
    <label className="k-proc-toggle">
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} />
      {children}
    </label>
  )
}
const visionScopes: Record<string, string> = {
  off: '不使用视觉模型',
  missing: '图片和扫描页',
  figures: '图片、扫描页和 PDF 插图页',
}

export function ModelCosts({ call, library }: { call: Call; library: string }) {
  const [epoch, reload] = useState(0)
  const { value, error } = useData(call, 'media.status', { sourceId: 'manual' }, epoch)
  const update = () => reload((n) => n + 1)
  if (error)
    return (
      <div role="alert">
        {error}
        <Btn tip="重新读取模型与费用" onClick={update}>
          重试
        </Btn>
      </div>
    )
  return value ? (
    <>
      <p className="k-hint">
        模型由 DSH 管理。所有知识库共享总额度，下方可单独限制「{library}」。设置额度不会授权外发。
      </p>
      <Limits
        key={value.limits.version}
        data={value.limits}
        call={call}
        scope={{ sourceId: 'manual' }}
        update={update}
      />
    </>
  ) : (
    <span role="status">正在读取额度…</span>
  )
}

function Limits({ data, call, scope, update }: { data: Row; call: Call; scope: Row; update: () => void }) {
  const [total, limit] = useState(String(data.total))
  const [library, cap] = useState(data.library === null ? '' : String(data.library))
  const dirty = Number(total) !== data.total || (library ? Number(library) : null) !== data.library
  return (
    <div className="k-proc-form">
      <strong>每日图片调用额度 · UTC</strong>
      <span>
        全部知识库 {data.totalUsed}/{data.total} 次 · 本库 {data.libraryUsed}/
        {Math.min(data.total, data.library ?? data.total)} 次
      </span>
      <div className="k-proc-row">
        <label>
          全部知识库{' '}
          <Input
            aria-label="全部知识库每日图片调用上限"
            type="number"
            min={1}
            max={10000}
            value={total}
            onChange={(e) => limit(e.target.value)}
          />
        </label>
        <label>
          本库{' '}
          <Input
            aria-label="本库每日图片调用上限"
            type="number"
            min={1}
            max={Number(total)}
            placeholder="沿用总额度"
            value={library}
            onChange={(e) => cap(e.target.value)}
          />
        </label>
        {dirty && (
          <Save
            tip="保存每日图片额度"
            run={async () => {
              await call('media.limits', {
                ...scope,
                version: data.version,
                total: Number(total),
                library: library ? Number(library) : null,
              })
              update()
            }}
          >
            保存额度
          </Save>
        )}
      </div>
      <span className="k-hint">
        所有来源共享总额度。调高额度可能增加费用，已获授权的等待任务会继续。手动暂停不受影响。
      </span>
    </div>
  )
}

function Policy({ scope, data, call, update }: { scope: Row; data: Row; call: Call; update: () => void }) {
  const [draft, change] = useState(data.config),
    [nonce, load] = useState(data.config.vision === 'off' ? 0 : 1)
  const [allow, confirm] = useState(false)
  const models = useData(call, nonce ? 'media.models' : '', {}, nonce)
  const amend = (x: Row) => {
    change({ ...draft, ...x })
    confirm(false)
  }
  const modelKey = (x: Row) => JSON.stringify([x.provider, x.model])
  const items: Row[] = models.value?.items || []
  const configured = !!draft.model && draft.vision !== 'off'
  const choices: Row[] = items.map((m) => ({
    ...m,
    name:
      m.label +
      ' / ' +
      m.model +
      (items.some((other) => other !== m && other.label === m.label && other.model === m.model)
        ? ' · ' + m.provider
        : ''),
  }))
  const selected = choices.find((m) => modelKey(m) === modelKey(draft))
  const local = useData(call, 'source.ocrStatus', {})
  const lastLimit = useRef<number>(data.config.daily ?? 20)
  const onlyLimit = JSON.stringify({ ...data.config, daily: draft.daily }) === JSON.stringify(draft)
  const additional =
    draft.vision !== 'off' &&
    (draft.vision !== data.config.vision ||
      draft.provider !== data.config.provider ||
      draft.model !== data.config.model ||
      (draft.autoVision && !data.config.autoVision))
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.config)
  return (
    <div className="k-proc-form">
      <strong>新资料和后续更新</strong>
      <Toggle checked={draft.ocr} set={(ocr) => amend({ ocr })}>
        在本机自动识别图片、无文字页和文字稀少的扫描页
      </Toggle>
      <span className="k-hint">{local.value?.message || local.error}</span>
      <div className="k-proc-row">
        <span>图片理解</span>
        <Menu
          tip="图片解析范围"
          className="k-proc-select"
          items={Object.entries(visionScopes).map(([vision, label]) => ({
            label,
            selected: draft.vision === vision,
            action: () => {
              if (vision === draft.vision) return
              amend(vision === 'off' ? { vision, autoVision: false } : { vision })
              if (vision !== 'off' && !nonce) load(1)
            },
          }))}
        >
          <span className="k-truncate">{visionScopes[draft.vision]}</span>
          <ChevronDown />
        </Menu>
        {draft.vision !== 'off' && (
          <Btn tip="读取 DSH 中能接收图片的模型" onClick={() => load((v) => v + 1)}>
            <RefreshCw />
            读取模型
          </Btn>
        )}
      </div>
      {draft.vision !== 'off' && (
        <>
          <p className="k-hint">
            {draft.vision === 'missing'
              ? '仅处理独立图片，以及 PDF 中没有文字或疑似扫描的少字页。'
              : '包括独立图片和扫描页，也处理已有正文的 PDF 插图页。同批按页去重。可手动指定漏检的插图页。'}
            {draft.ocr &&
              draft.autoVision &&
              (draft.vision === 'missing'
                ? '本机已识别文字的页面会跳过模型。'
                : '插图模式下，本机识别成功的页面也可能发送给模型。')}
          </p>
          <div className="k-proc-row">
            <span>DSH 视觉模型</span>
            <Menu
              tip="选择 DSH 视觉模型"
              className="k-proc-select"
              items={[
                { label: '请选择', selected: !configured, action: () => amend({ provider: '', model: '' }) },
                ...choices.map((m) => ({
                  label: m.name,
                  selected: m === selected,
                  action: () => {
                    if (m !== selected) amend({ provider: m.provider, model: m.model })
                  },
                })),
              ]}
            >
              <span className="k-truncate">
                {configured ? selected?.name || draft.provider + ' · ' + draft.model : '请选择'}
              </span>
              <ChevronDown />
            </Menu>
          </div>
          {nonce > 0 && !items.length && (
            <p className="k-hint">
              {models.error ||
                (models.value
                  ? '没有可用的图片模型。请先在 DSH 模型设置中添加支持图片输入的模型，再点「读取模型」。'
                  : '正在读取模型…')}
            </p>
          )}
          <Toggle checked={draft.autoVision} set={(autoVision) => amend({ autoVision })}>
            自动解析新增和更新的资料（关闭时需手动发起）
          </Toggle>
          <Toggle
            checked={draft.daily === null}
            set={(unlimited) => {
              if (unlimited && Number.isInteger(draft.daily) && draft.daily >= 1 && draft.daily <= 10000)
                lastLimit.current = draft.daily
              amend({ daily: unlimited ? null : lastLimit.current })
            }}
          >
            来源沿用本库和总额度
          </Toggle>
          <div className="k-proc-row">
            {draft.daily === null ? (
              <span className="k-danger">来源不另设上限，仍受本库和总额度约束。</span>
            ) : (
              <label>
                每天最多调用{' '}
                <Input
                  type="number"
                  min={1}
                  max={10000}
                  aria-label="每日图片调用上限"
                  value={draft.daily}
                  onChange={(e) => amend({ daily: e.target.value === '' ? '' : Number(e.target.value) })}
                />{' '}
                次
              </label>
            )}
            <span>今天已用 {data.usage} 次（UTC）</span>
          </div>
          <p className="k-hint">
            模型接收单张图片或 PDF 整页预览，包含页面上的正文。DSH
            可能保留附件，提供方可能收费。转写和图像解读将单独标注，并按该资料已有的会话和索引设置使用。请对照原图核实。
          </p>
          {dirty && configured && additional && (
            <Toggle checked={allow} set={confirm}>
              授权当前来源按上述范围使用 {draft.provider} / {draft.model}
            </Toggle>
          )}
        </>
      )}
      {dirty && (
        <div className="k-proc-row">
          {data.active + data.paused + data.failed > 0 &&
            (onlyLimit ? (
              <span className="k-hint">只修改额度会保留进度。已暂停的任务需点「继续」恢复。</span>
            ) : (
              <span className="k-danger">已完成页面会保留。超出新授权范围的处理将停止。</span>
            ))}
          <Save
            key={JSON.stringify([draft, allow])}
            tip="应用此来源的识别与图片设置"
            run={async () => {
              if (draft.vision !== 'off' && (!configured || (additional && !allow)))
                throw Error('请先选择模型并确认图片授权')
              if (
                draft.daily !== null &&
                (!Number.isInteger(draft.daily) || draft.daily < 1 || draft.daily > 10000)
              )
                throw Error('请输入 1 至 10000 的整数，或勾选不限制每日图片调用次数')
              await call('media.save', {
                ...scope,
                version: data.version,
                config: draft,
                allowOCR: draft.ocr,
                allowImages: allow,
              })
              update()
            }}
          >
            保存设置
          </Save>
          <Btn tip="放弃本次处理配置改动" onClick={() => amend(data.config)}>
            取消
          </Btn>
        </div>
      )}
    </div>
  )
}

export function Processing({ call, sourceId, docId, refresh, onOpen, costs }: Props) {
  const [data, set] = useState<Row>(),
    [error, report] = useState(''),
    [query, filter] = useState(''),
    [offset, turn] = useState(0)
  const [confirm, ask] = useState<Row>(),
    [epoch, rerun] = useState(0),
    [issue, toggle] = useState(false)
  const [page, pickPage] = useState(1),
    [notice, inform] = useState('')
  const changed = useRef(false)
  const scope = { sourceId, ...(docId ? { docId } : {}) }
  const update = () => rerun((v) => v + 1)
  useEffect(() => {
    const c = new AbortController()
    let timer: number | undefined
    async function poll() {
      try {
        const value = await call('media.status', { ...scope, query, offset, issue }, c.signal)
        if (c.signal.aborted) return
        set(value)
        report('')
        if (value.active) changed.current = true
        if ((changed.current || data?.active) && !value.active) {
          changed.current = false
          refresh?.()
        }
        if (value.active || value.autoWaiting || (!docId && value.graph?.pending))
          timer = window.setTimeout(poll, 1100)
      } catch (e: any) {
        if (!c.signal.aborted) report(e.message)
      }
    }
    timer = window.setTimeout(poll, query ? 160 : 0)
    return () => {
      c.abort()
      clearTimeout(timer)
    }
  }, [call, sourceId, docId, epoch, offset, query, issue])
  if (!data) return <div className="k-hint">{error || '正在读取处理状态…'}</div>
  const single = docId ? data.items[0] : undefined
  if (docId && !single) return <span className="k-hint">未找到可核对的原件，请重新同步。</span>
  const target = (r?: Row) => (r ? { sourceId, docId: r.id, revision: r.revision } : { sourceId })
  const act = async (op: string, input: Row) => {
    const out = await call(op, input)
    if (out.count !== undefined)
      inform(out.count ? '已更新 ' + out.count + ' 份资料的处理任务' : '没有符合条件的资料')
    changed.current = true
    update()
  }
  const manage = (type: string, r?: Row) => {
    const Icon = glyphs[type],
      verb = actionNames[type]
    if (type === 'retry' && r?.message?.includes('模型请求结果不明'))
      return (
        <Btn tip={'核对「' + r.title + '」的模型请求'} onClick={() => ask({ review: r })}>
          <RotateCcw />
          核对账单
        </Btn>
      )
    return (
      <Save
        className=""
        tip={verb + (r ? r.title + ' 的任务' : '该来源的全部处理任务')}
        run={() => act('media.control', { ...target(r), action: type })}
      >
        <Icon />
        {verb}
      </Save>
    )
  }
  const start = (mode: string, r?: Row, p?: number) => {
    const Icon =
      mode === 'repair' ? FileCheck2 : mode === 'ocr' ? ScanText : mode === 'vision' ? ScanEye : RotateCcw
    const title = modes[mode] + (p ? '当前页' : '')
    return (
      <Btn
        tip={title + ' · ' + (r ? r.title : '当前来源')}
        onClick={() => ask({ mode, r, p, version: data.version })}
      >
        <Icon />
        {title}
      </Btn>
    )
  }
  const graph = data.graph
  return (
    <section className="k-proc" aria-label="提取和图片处理">
      {!docId && (
        <>
          <div className="k-proc-line">
            <b>
              可读 {data.readable || 0} / {data.docs}
            </b>
            <span>图片待识别 {data.waiting}</span>
            <span>排队中 {data.queued}</span>
            <span>处理中 {data.running}</span>
            <span>自动等待 {data.autoWaiting}</span>
            <span>已暂停 {data.paused}</span>
            {!!data.blank && <span>未检测到文字 {data.blank}</span>}
            <span className={data.failed ? 'k-danger' : ''}>失败 {data.failed}</span>
            <span>待补文字 {data.missing} 页</span>
            <span>正文不足 {data.sparse} 份</span>
            <span>可修复 {data.ready} 份</span>
          </div>
          <div className="k-proc-line">
            <span>全文索引 {data.pendingIndex ? '待更新 ' + data.pendingIndex + ' 份' : '已就绪'}</span>
            <span>语义索引 {data.semantic ? (data.indexError ? '请检查 XERJ' : '已开启') : '未开启'}</span>
            {graph && (
              <>
                <span>
                  图谱 {graph.percent}% · {graph.documents}/{graph.total} 份
                  {graph.failed ? ' · ' + graph.failed + ' 份失败' : ''}
                </span>
                <Save
                  className=""
                  tip={graph.paused ? '继续该来源建图' : '暂停该来源建图'}
                  run={() => act('concept.pause', { sourceId, paused: !graph.paused })}
                >
                  {graph.paused ? <Play /> : <Pause />}
                  {graph.paused ? '继续建图' : '暂停建图'}
                </Save>
              </>
            )}
          </div>
          {graph?.active && (
            <span className="k-hint">
              {graph.active.title} · {graph.active.locator} · 复用 {graph.active.reused} 段
            </span>
          )}
        </>
      )}
      <details className="k-proc-policy" open={docId ? undefined : true}>
        <summary data-tip="设置此来源的本机识别与视觉模型">
          来源设置 · {data.config.ocr ? '自动识别' : '按需识别'} ·{' '}
          {data.config.vision === 'off'
            ? '图片不发给模型'
            : (data.config.autoVision ? '自动解析' : '手动解析') +
              ' · ' +
              visionScopes[data.config.vision] +
              ' · ' +
              data.config.model +
              ' · ' +
              (data.config.daily === null ? '不限次数' : data.usage + '/' + data.config.daily + ' 次')}
        </summary>
        <p className="k-hint">
          今日已用 · 全部知识库 {data.limits.totalUsed}/{data.limits.total} 次 · 本库{' '}
          {data.limits.libraryUsed}/{Math.min(data.limits.total, data.limits.library ?? data.limits.total)} 次
          {costs && (
            <Btn tip="查看模型与费用" onClick={costs}>
              调整额度
            </Btn>
          )}
        </p>
        <Policy
          key={sourceId + ':' + data.version}
          call={call}
          scope={{ sourceId }}
          data={data}
          update={update}
        />
      </details>
      <div className="k-proc-row">
        <strong>{docId ? '当前资料' : '已有资料'}</strong>
        {data.ready > 0 && start('repair', single)}
        {start('audit', single)}
        {start('ocr', single)}
        {!docId && data.pendingImages > 0 && (
          <Btn
            tip="只在本机识别尚无任务的图片，跳过 PDF"
            onClick={() => ask({ mode: 'ocr', imagesOnly: true, version: data.version })}
          >
            <ScanText />
            仅识别图片 ({data.pendingImages})
          </Btn>
        )}
        {data.config.vision !== 'off' && start('vision', single)}
      </div>
      {single?.pages > 1 && (
        <div className="k-proc-row">
          <label>
            指定 PDF 页{' '}
            <Input
              aria-label="指定图片处理页码"
              type="number"
              value={page}
              min={1}
              max={single.pages}
              onChange={(e) => pickPage(Number(e.target.value))}
            />
          </label>
          {Number.isInteger(page) && page > 0 && page <= single.pages && (
            <ImagePreview
              key={page}
              call={call}
              id={single.id}
              revision={single.revision}
              locator={'第 ' + page + ' 页'}
            />
          )}
          {page > 0 && start('ocr', single, page)}
          {page > 0 && data.config.vision !== 'off' && start('vision', single, page)}
        </div>
      )}
      {confirm?.review && (
        <div className="k-proc-form">
          <span>{confirm.review.title} · 上次模型请求结果不明，再次发送可能重复收费。请核对账单。</span>
          <Save
            tip="已核对，重新请求模型"
            run={async () => {
              await act('media.control', {
                ...target(confirm.review),
                action: 'retry',
                reviewed: confirm.review.token,
              })
              ask(undefined)
            }}
          >
            已核对，重新发送
          </Save>
          <Btn tip="暂不重新发送" onClick={() => ask(undefined)}>
            取消
          </Btn>
        </div>
      )}
      {confirm && !confirm.review && (
        <div className="k-proc-form">
          <strong>
            {modes[confirm.mode]} ·{' '}
            {confirm.imagesOnly
              ? '仅本来源尚无任务的图片'
              : confirm.r?.title || '当前来源全部适用的资料（不受列表搜索条件影响）'}{' '}
            {confirm.p ? '第 ' + confirm.p + ' 页' : ''}
          </strong>
          <span>
            {confirm.mode === 'vision'
              ? (confirm.p && data.config.vision === 'figures'
                  ? '即使未检测到插图，也会将指定的第 ' + confirm.p + ' 页完整预览发送给 '
                  : '将按「' + visionScopes[data.config.vision] + '」范围把图片或整页预览发送给 ') +
                data.config.provider +
                ' / ' +
                data.config.model +
                '，可能产生费用。'
              : confirm.mode === 'audit'
                ? '仅在本机重新检查文字层，不会重写已有正文。'
                : confirm.mode === 'ocr'
                  ? confirm.imagesOnly
                    ? '跳过 PDF 和已有任务，不向模型发送图片。'
                    : '仅在本机分批识别图片和缺字页。'
                  : '只恢复能直接提取出文字的失败项。'}
            {confirm.mode !== 'audit' && '处理成功后建立新版本，沿用既有访问权限及索引、整理策略。'}
          </span>
          <div className="k-proc-row">
            <Save
              tip={'确认' + modes[confirm.mode]}
              run={async () => {
                await act('media.start', {
                  ...target(confirm.r),
                  mode: confirm.mode,
                  imagesOnly: confirm.imagesOnly,
                  page: confirm.p,
                  confirmed: true,
                  allowImages: confirm.mode === 'vision',
                  version: confirm.version,
                })
                ask(undefined)
              }}
            >
              确认{modes[confirm.mode]}
            </Save>
            <Btn tip="取消本次处理" onClick={() => ask(undefined)}>
              取消
            </Btn>
          </div>
        </div>
      )}
      {notice && <span role="status">{notice}</span>}
      {error && <span role="alert">{error}</span>}
      {!docId && (
        <>
          <div className="k-proc-line">
            {data.active > 0 && (
              <span>
                累计进度 {data.done}/{data.total} 页次
              </span>
            )}
            {data.active > 0 && manage('pause')}
            {data.paused > 0 && manage('resume')}
            {data.retryable > 0 && manage('retry')}
            <span className="k-hint">
              已识别 {data.ocr} 页 · 模型已解析 {data.vision} 页
            </span>
          </div>
          <div className="k-proc-line">
            <Filter
              hint="搜索图片与 PDF"
              query={query}
              set={(v) => {
                filter(v)
                turn(0)
              }}
            />
            <Toggle
              checked={issue}
              set={(v) => {
                toggle(v)
                turn(0)
              }}
            >
              只看需要检查的资料
            </Toggle>
          </div>
        </>
      )}
      <div className="k-proc-list scroll">
        {data.items.map((r: Row) => (
          <div key={r.id} className="k-proc-entry">
            <div>
              {onOpen ? (
                <Btn tip={'核对「' + r.title + '」的原文'} onClick={() => onOpen({ id: r.id, kind: 'doc' })}>
                  <span className="k-truncate">{r.title}</span>
                </Btn>
              ) : (
                !docId && <strong>{r.title}</strong>
              )}
              <span
                className={
                  r.image &&
                  r.state !== 'failed' &&
                  r.status === 'error' &&
                  /^图片已(保存|识别)/.test(r.error)
                    ? 'k-hint'
                    : r.level === 'complete'
                      ? 'k-proc-ok'
                      : r.level === 'partial'
                        ? 'k-proc-note'
                        : 'k-danger'
                }
              >
                {r.image && (r.state || r.error?.startsWith('图片已识别')) && r.status === 'error'
                  ? '图片'
                  : fmt(r)}
              </span>{' '}
              {r.pages ? r.textPages + '/' + r.pages + ' 页有文字' : ''}{' '}
              {r.repaired > 0 && ' · ' + r.repaired + ' 处异常字符'}
              {r.state && (
                <div className={r.state === 'failed' ? 'k-danger' : 'k-hint'}>
                  {modes[r.mode]} · {states[r.state]} {r.total > 0 && r.done + '/' + r.total} {r.message}
                </div>
              )}
            </div>
            <div className="k-proc-row">
              {['running', 'queued', 'waiting'].includes(r.state) && manage('pause', r)}
              {r.state === 'paused' && manage('resume', r)}
              {r.state === 'failed' && manage('retry', r)}
              {r.state && r.state !== 'done' && manage('cancel', r)}
            </div>
          </div>
        ))}
        {!data.items.length && <p className="k-hint">没有匹配的图片或 PDF</p>}
      </div>
      {!docId && (offset > 0 || data.matches > 20) && (
        <div className="k-proc-row">
          <Btn
            tip="上一页处理记录"
            disabledReason="已是第一页"
            disabled={!offset}
            onClick={() => turn(offset - 20)}
          >
            <ChevronLeft />
          </Btn>
          第 {offset / 20 + 1} 页 · 共 {data.matches} 份
          <Btn
            tip="下一页处理记录"
            disabledReason="没有下一页"
            disabled={offset + 20 >= data.matches}
            onClick={() => turn(offset + 20)}
          >
            <ChevronRight />
          </Btn>
        </div>
      )}
    </section>
  )
}
