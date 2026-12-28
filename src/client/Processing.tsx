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
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react'
import { Btn, Input } from '../ui'
import { type Row, type Call, useData, Filter, Save } from './common'

const labels: Row = {
  complete: '已收录',
  missing: '待识别',
  sparse: '正文不足',
  partial: '部分收录',
  repair: '可修复',
  unknown: '待检查',
}
const states: Row = { running: '处理中', queued: '排队中', paused: '已暂停', failed: '失败', done: '完成' }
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
function Policy({ scope, data, call, update }: { scope: Row; data: Row; call: Call; update: () => void }) {
  const [draft, change] = useState(data.config),
    [nonce, load] = useState(0)
  const [allow, confirm] = useState(false)
  const models = useData(call, nonce ? 'media.models' : '', {}, nonce)
  const amend = (x: Row) => {
    change({ ...draft, ...x })
    confirm(false)
  }
  const modelKey = (x: Row) => JSON.stringify([x.provider, x.model])
  const items: Row[] = models.value?.items || []
  const configured = !!draft.model && draft.vision !== 'off'
  const local = useData(call, 'source.ocrStatus', {})
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.config)
  return (
    <div className="k-proc-form">
      <strong>新资料和后续更新</strong>
      <Toggle checked={draft.ocr} set={(ocr) => amend({ ocr })}>
        在本机自动识别图片、无文字页和文字稀少的扫描页
      </Toggle>
      <span className="k-hint">{local.value?.message || local.error}</span>
      <div className="k-proc-row">
        <label>
          图片理解
          <select
            aria-label="图片解析范围"
            data-tip="选择允许解析的图片范围"
            value={draft.vision}
            onChange={(e) => {
              amend({ vision: e.target.value })
              if (e.target.value !== 'off') load((v) => v + 1)
            }}
          >
            <option value="off">不使用视觉模型</option>
            <option value="missing">独立图片和疑似扫描页</option>
            <option value="figures">另含有插图的 PDF 页</option>
          </select>
        </label>
        {draft.vision !== 'off' && (
          <Btn tip="读取 DSH 中能接收图片的模型" onClick={() => load((v) => v + 1)}>
            <RefreshCw />
            读取模型
          </Btn>
        )}
      </div>
      {draft.vision !== 'off' && (
        <>
          <label>
            DSH 视觉模型
            <select
              data-tip="仅列出声明支持图片输入的模型"
              aria-label="选择 DSH 视觉模型"
              value={configured ? modelKey(draft) : ''}
              onChange={(e) => {
                const v = items.find((o) => modelKey(o) === e.target.value)
                amend({ provider: v?.provider || '', model: v?.model || '' })
              }}
            >
              <option value="">请选择</option>
              {configured && !items.some((v) => modelKey(v) === modelKey(draft)) && (
                <option value={modelKey(draft)}>
                  {draft.provider} · {draft.model}
                </option>
              )}
              {items.map((v) => (
                <option value={modelKey(v)} key={modelKey(v)}>
                  {v.label} / {v.model}
                </option>
              ))}
            </select>
          </label>
          {nonce > 0 && !items.length && (
            <p className="k-hint">
              {models.error ||
                (models.value
                  ? '没有可用的图片模型。请先在 DSH 模型设置中添加支持图片输入的模型，再点「读取模型」。'
                  : '正在读取模型…')}
            </p>
          )}
          <Toggle checked={draft.autoVision} set={(autoVision) => amend({ autoVision })}>
            同步或手动导入后自动发送上述范围的图片
          </Toggle>
          <label>
            每天最多调用{' '}
            <Input
              type="number"
              min={1}
              max={10000}
              aria-label="每日图片调用上限"
              value={draft.daily}
              onChange={(e) => amend({ daily: Number(e.target.value) })}
            />{' '}
            次 · 今天已用 {data.usage} 次（UTC）
          </label>
          <p className="k-hint">
            模型会收到单张图片或整页预览，DSH
            可能保留附件，提供方可能收费。转写和图像解读将单独标注，并按该资料已有的会话、索引和发布设置使用。请对照原图核实。
          </p>
          {dirty && (
            <Toggle checked={allow} set={confirm}>
              授权当前来源按上述范围使用 {draft.provider} / {draft.model}
            </Toggle>
          )}
        </>
      )}
      {dirty && (
        <div className="k-proc-row">
          {data.active + data.paused + data.failed > 0 && (
            <span className="k-danger">修改设置将取消尚未完成的识别与解析任务。</span>
          )}
          <Save
            key={JSON.stringify([draft, allow])}
            tip="应用此来源的识别与图片设置"
            run={async () => {
              if (draft.vision !== 'off' && (!configured || !allow)) throw Error('请先选择模型并确认图片授权')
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

export function Processing({ call, sourceId, docId, refresh, onOpen }: Props) {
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
  const busy = !!data?.active || !!data?.graph?.pending
  useEffect(() => {
    const c = new AbortController()
    let timer: number | undefined
    async function poll() {
      try {
        const value = await call('media.status', { ...scope, query, offset, issue }, c.signal)
        if (c.signal.aborted) return
        set(value)
        report('')
        if ((changed.current || data?.active) && !value.active) {
          changed.current = false
          refresh?.()
        }
        if (value.active || (!docId && value.graph?.pending)) timer = window.setTimeout(poll, 1100)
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
          {data.config.vision === 'off' ? '图片不发给模型' : data.config.model}
        </summary>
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
      {confirm && (
        <div className="k-proc-form">
          <strong>
            {modes[confirm.mode]} · {confirm.r?.title || '当前来源全部适用的资料（不受列表搜索条件影响）'}{' '}
            {confirm.p ? '第 ' + confirm.p + ' 页' : ''}
          </strong>
          <span>
            {confirm.mode === 'vision'
              ? '将按已保存的范围向 ' +
                data.config.provider +
                ' / ' +
                data.config.model +
                ' 发送图片或完整页面，可能产生费用。'
              : confirm.mode === 'audit'
                ? '仅在本机重新检查文字层，不会重写已有正文。'
                : confirm.mode === 'ocr'
                  ? '仅在本机分批识别图片和缺字页。'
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
            {busy && (
              <span>
                处理中 {data.active} 份 · {data.done}/{data.total} 页次
              </span>
            )}
            {data.active > 0 && manage('pause')}
            {data.paused > 0 && manage('resume')}
            {data.failed > 0 && manage('retry')}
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
                  r.level === 'complete' ? 'k-proc-ok' : r.level === 'partial' ? 'k-proc-note' : 'k-danger'
                }
              >
                {fmt(r)}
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
              {['running', 'queued'].includes(r.state) && manage('pause', r)}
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
          <Btn tip="上一页处理记录" disabled={!offset} onClick={() => turn(offset - 20)}>
            <ChevronLeft />
          </Btn>
          第 {offset / 20 + 1} 页 · 共 {data.matches} 份
          <Btn tip="下一页处理记录" disabled={offset + 20 >= data.matches} onClick={() => turn(offset + 20)}>
            <ChevronRight />
          </Btn>
        </div>
      )}
    </section>
  )
}
