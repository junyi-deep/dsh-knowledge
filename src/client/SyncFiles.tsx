import { formatInfo } from './upload'
import { useState, useEffect, useRef } from 'react'
import {
  ArrowLeftRight,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleMinus,
  CirclePause,
  CirclePlus,
  CircleX,
  Clock3,
  FilePenLine,
  FileSymlink,
  FileX2,
  HelpCircle,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ScanText,
  Search,
  SkipForward,
  Unplug,
} from 'lucide-react'
import { Btn, Input } from '../ui'
import { useData, type Call, type Row } from './common'
import { WordHelp } from './Word'

const states: Record<string, [typeof CheckCircle2, string]> = {
  成功: [CheckCircle2, 'ok'],
  自动等待: [Clock3, 'info'],
  已添加: [CirclePlus, 'muted'],
  可用: [CheckCircle2, 'ok'],
  部分可用: [CircleAlert, 'warn'],
  需要处理: [CircleAlert, 'error'],
  正在更新: [LoaderCircle, 'info'],
  已启用: [CheckCircle2, 'ok'],
  已同步: [CheckCircle2, 'ok'],
  运行中: [LoaderCircle, 'info'],
  待识别: [Clock3, 'muted'],
  处理中: [LoaderCircle, 'info'],
  未检测到文字: [CircleMinus, 'muted'],
  排队中: [Clock3, 'info'],
  已取消: [Ban, 'muted'],
  已暂停: [CirclePause, 'warn'],
  待确认: [CircleAlert, 'warn'],
  已停用: [CirclePause, 'muted'],
  来源停用: [CirclePause, 'warn'],
  失败: [CircleX, 'error'],
  有异常: [CircleAlert, 'error'],
  '完成，有异常': [CircleAlert, 'error'],
  重试提取: [RotateCcw, 'info'],
  提取失败: [CircleAlert, 'error'],
  跳过: [SkipForward, 'warn'],
  新增: [CirclePlus, 'ok'],
  恢复: [RotateCcw, 'ok'],
  移动: [FileSymlink, 'info'],
  换件: [ArrowLeftRight, 'info'],
  更新: [FilePenLine, 'info'],
  失联: [Unplug, 'warn'],
  移除: [FileX2, 'muted'],
  未执行: [CircleMinus, 'muted'],
}
export function SyncStatus({ label, count }: { label: string; count?: number }) {
  const [Icon, tone] = states[label] || [HelpCircle, 'muted']
  return (
    <span className="sync-status" data-tone={tone}>
      <Icon aria-hidden />
      {label}
      {count !== undefined && ' ' + count}
    </span>
  )
}

export function SkipReasons({ reasons }: { reasons?: Record<string, number> }) {
  if (!reasons || !Object.keys(reasons).length) return null
  const entries = Object.entries(reasons).sort((a, b) => b[1] - a[1])
  const prefix = '不支持的格式 · '
  const formats = entries.filter(([name]) => name.startsWith(prefix))
  const total = formats.reduce((sum, [, count]) => sum + count, 0)
  return (
    <div className="sync-reasons scroll">
      {entries
        .filter(([name]) => !name.startsWith(prefix))
        .map(([reason, count]) => (
          <span key={reason}>
            {reason.startsWith('未纳入源码')
              ? '未纳入源码 ' + count + ' 份，如需同步请将索引内容改为「自动识别」'
              : reason + ' ' + count}
          </span>
        ))}
      {total > 0 && (
        <span className="sync-formats">
          不支持的格式 {total} ·{' '}
          {formats.map(([name, count]) => name.slice(prefix.length) + ' ' + count).join('、')}
        </span>
      )}
    </div>
  )
}

const labels: Record<string, string> = {
  available: '已同步',
  error: '提取失败',
  blank: '未检测到文字',
  waiting: '待识别',
  queued: '排队中',
  running: '处理中',
  paused: '已暂停',
  missing: '失联',
  deleted: '移除',
}
const limit = 20
export const initialFiles = { page: 1, query: '', filter: '' }
export type FileView = typeof initialFiles
type Props = {
  overrides?: Map<string, boolean>
  decide?: (path: string, value: string) => void
  call: Call
  onOpen?: (target: { id: string; kind: 'doc' }) => void
  row: Row
  run: boolean
  revision: number
  filters: FileView
  set: (value: FileView) => void
  onChange: () => void
}

export function SyncFiles({
  row,
  call,
  run,
  revision,
  filters: history,
  overrides,
  decide,
  set: setHistory,
  onChange,
  onOpen,
}: Props) {
  const [local, setLocal] = useState(initialFiles)
  const [inspection, inspect] = useState<Row>()
  const [current, select] = useState(false)
  const [filters, set] = current ? [local, setLocal] : [history, setHistory]
  const [pending, wait] = useState('')
  const [failure, report] = useState('')
  const [selected, choose] = useState<Row>()
  const [message, inform] = useState('')
  const task = useRef<AbortController | undefined>(undefined)
  const confirm = useRef<HTMLDivElement>(null)
  const ocr = useData(call, selected ? 'source.ocrStatus' : '', {})
  const { page, query, filter } = filters
  const table = useRef<HTMLDivElement>(null)
  const sourceId = run ? row.sourceId : row.id
  const label = current ? '当前跳过项' : run ? '变更明细' : '同步文件'
  const search = current ? '搜索当前跳过项' : run ? '搜索变更文件' : '搜索同步文件'
  const status = run ? '筛选变更类型' : '筛选文件状态'
  const choices = run
    ? {
        ...(row.diff?.confirmation?.total > 0 ? { review: '待核对' } : {}),
        changed: '仅变更',
        skipped: '跳过',
        ...(!row.diff?.confirmation ? { error: '提取失败' } : {}),
      }
    : labels
  const { value, error } = useData(
    call,
    current ? '' : run ? 'run.files' : 'source.files',
    { id: row.id, page, limit, query, [run ? 'kind' : 'status']: filter },
    revision,
  )
  const skipped = current
    ? (inspection?.skippedItems || []).filter((r: Row) =>
        (r.to + ' ' + r.reason).toLowerCase().includes(query.trim().toLowerCase()),
      )
    : undefined
  const items: Row[] = skipped?.slice((page - 1) * limit, page * limit) || value?.items || []
  const total = skipped?.length ?? value?.total
  const last = Math.max(1, Math.ceil((total || 0) / limit))
  useEffect(() => {
    if (table.current) table.current.scrollTop = 0
  }, [filters])
  useEffect(() => {
    if (total !== undefined && page > last) set({ ...filters, page: last })
  }, [total, page, last])
  useEffect(() => () => task.current?.abort(), [])
  useEffect(() => {
    if (selected) confirm.current?.focus()
  }, [selected])
  async function recognize() {
    if (pending || !selected || !ocr.value?.available) return
    const controller = new AbortController()
    task.current = controller
    wait('ocr')
    report('')
    try {
      const result = await call(
        'source.ocr',
        {
          id: sourceId,
          docId: selected.id,
          revision: selected.revision,
          confirmed: true,
        },
        controller.signal,
      )
      if (!controller.signal.aborted) {
        inform(result.queued ? '已加入识别队列，可在「提取与图片」查看进度' : '没有待识别的页面')
        choose(undefined)
        onChange()
      }
    } catch (e) {
      if (!controller.signal.aborted) report(e instanceof Error ? e.message : '本机识别失败，请重试')
    } finally {
      task.current = undefined
      wait('')
    }
  }
  function switchView(now: boolean) {
    setLocal(initialFiles)
    report('')
    select(now)
  }
  async function invoke(docId?: string) {
    if (pending) return
    report('')
    wait(docId || 'inspect')
    try {
      if (docId) {
        await call('source.open', { id: sourceId, docId })
      } else {
        const result = await call('source.inspect', { id: sourceId, runId: row.id })
        inspect(result)
        switchView(!!result.skippedItems?.length)
      }
    } catch (e) {
      report(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      wait('')
    }
  }
  return (
    <section className="sync-files" aria-label={label}>
      {(current || (value?.legacy && row.diff)) && (
        <div className="sync-legacy">
          <span>旧版运行只保留部分变更，未记录逐项跳过原因。</span>
          {row.kind === 'local' && (
            <Btn
              tip="按当前规则重新核对本地目录"
              disabled={!!pending}
              disabledReason="正在处理文件"
              onClick={() => invoke()}
            >
              <RefreshCw /> {pending === 'inspect' ? '核对中…' : '核对当前目录'}
            </Btn>
          )}
        </div>
      )}
      {inspection && (
        <div className="sync-inspection">
          <div className="sync-line">
            <strong>当前目录核对</strong>
            <span>
              匹配 {inspection.matched} · 跳过 {inspection.skipped}
            </span>
            {!!inspection.unchangedErrors && (
              <span className="sync-error">上次提取失败且路径仍匹配 {inspection.unchangedErrors}</span>
            )}
            {!!inspection.skippedItems?.length && (
              <Btn tip={current ? '返回历史变更' : '查看当前跳过项'} onClick={() => switchView(!current)}>
                {current ? '返回历史变更' : '查看当前跳过项'}
              </Btn>
            )}
          </div>
          <SkipReasons reasons={inspection.skipReasons} />
        </div>
      )}
      <div className="sync-tools">
        <h3>
          {label}
          {total !== undefined && ' · ' + total}
          {run && !current && !filter && !!row.diff?.counts?.['跳过'] && row.diff.detailsVersion === 1 && (
            <small>含跳过项</small>
          )}
        </h3>
        <label className="sync-search">
          <Search aria-hidden />
          <Input
            aria-label={search}
            maxLength={256}
            placeholder={search}
            value={query}
            onChange={(e) => set({ ...filters, query: e.target.value, page: 1 })}
          />
        </label>
        {!current && (
          <select
            aria-label={status}
            data-tip={status}
            value={filter}
            onChange={(e) => set({ ...filters, filter: e.target.value, page: 1 })}
          >
            <option value="">全部{run ? '类型' : '状态'}</option>
            {Object.entries(choices).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        )}
      </div>
      {selected && (
        <div ref={confirm} tabIndex={-1} className="sync-inspection sync-recognize">
          <strong>本机文字识别 · {selected.key}</strong>
          <p>{ocr.error || ocr.value?.message || '正在检查本机识别能力…'}</p>
          <div className="sync-line">
            {ocr.value?.available && (
              <Btn
                tip="确认在本机运行 OCR"
                disabled={!!pending}
                disabledReason="正在处理文件"
                onClick={recognize}
              >
                {pending === 'ocr' ? <LoaderCircle /> : <ScanText />}
                {pending === 'ocr' ? '正在识别…' : '确认识别'}
              </Btn>
            )}
            <Btn
              tip="取消本机文字识别"
              onClick={() => {
                task.current?.abort()
                choose(undefined)
                report('')
              }}
            >
              取消
            </Btn>
          </div>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {!current &&
        items.some(
          (r) =>
            (run ? r.reason && r.kind !== '跳过' : r.status === 'error') &&
            formatInfo((run ? r.to : r.key) || '')?.word,
        ) && <WordHelp call={call} format="doc" />}
      {(failure || error) && <p role="alert">{failure || error}</p>}
      <div className="sync-file-scroll scroll" ref={table}>
        <table className="sync-table" aria-label={label} aria-busy={total === undefined && !error}>
          <thead>
            <tr>
              <th>{run ? '变更' : '状态'}</th>
              <th>文件</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            {items.map((r, i) => {
              const path = run ? r.to : r.key
              const docId = run ? r.docId : r.id
              const reason = run ? r.reason : r.error
              const change = run ? r.kind : labels[r.status]
              const failed = run ? !!reason && change !== '跳过' : r.status === 'error'
              const title = !run && row.config.kind === 'wiki' && r.title ? r.title : path
              const origin = run && r.from && r.from !== path ? r.from : title !== path ? path : ''
              const extraction = [
                r.code && '源码',
                r.recoverable && '可修复旧版提取错误',
                r.level === 'sparse' && '正文覆盖率过低',
                r.pageCount && r.textPages + '/' + r.pageCount + ' 页有文字',
                r.visionPages && '图片解析 ' + r.visionPages + ' 页',
                r.repairedChars && !r.recoverable && '已修复异常字符 ' + r.repairedChars + ' 处',
                r.ocrPages && '本机识别 ' + r.ocrPages + ' 页',
                r.emptyPages && r.emptyPages + ' 页没有文字',
              ]
                .filter(Boolean)
                .join('，')
              const description = r.note
                ? [r.note, origin && '原路径 ' + origin].filter(Boolean).join(' · ')
                : r.recoverable || r.level === 'sparse'
                  ? extraction
                  : reason || extraction || (origin ? (run ? '原路径 ' : '') + origin : '')
              const tip = origin ? origin + ' → ' + title : title
              return (
                <tr className="sync-change" key={i}>
                  <td>
                    {run && !current && row.diff?.confirmation?.canLink && r.note && decide ? (
                      <select
                        aria-label={'核对 ' + path}
                        data-tip={'单独指定 ' + path + ' 的资料身份'}
                        value={!overrides?.has(path) ? '' : overrides.get(path) ? 'same' : 'new'}
                        onChange={(e) => decide(path, e.target.value)}
                      >
                        <option value="">批量决定</option>
                        <option value="same">沿用原件</option>
                        <option value="new">作为新资料</option>
                      </select>
                    ) : (
                      <SyncStatus label={change} />
                    )}
                  </td>
                  <td>
                    {(r.code ? onOpen && change !== '移除' && change !== '失联' : r.canOpen) &&
                    docId &&
                    !current ? (
                      <Btn
                        className="sync-open"
                        tip={(r.code ? '查看源码 ' : '用系统应用打开 ') + path}
                        onClick={() => (r.code ? onOpen?.({ id: docId, kind: 'doc' }) : invoke(docId))}
                        disabled={!!pending}
                        disabledReason="正在处理文件"
                      >
                        <span>{title}</span>
                      </Btn>
                    ) : (
                      <span className="sync-path" tabIndex={0} data-tip={tip}>
                        {title}
                      </span>
                    )}
                  </td>
                  <td className={r.ocr ? 'sync-remedy' : ''}>
                    {description && (
                      <span
                        className={failed ? 'sync-error' : r.note ? 'sync-note sync-caution' : 'sync-note'}
                        data-tip={description}
                        tabIndex={0}
                      >
                        {failed && <CircleAlert aria-label="提取失败" />}
                        {!!r.note && <CircleAlert aria-label="待核对" />}
                        <span>{description}</span>
                      </span>
                    )}
                    {!run && r.ocr && (
                      <Btn
                        className="icon"
                        tip={'在本机识别 ' + path}
                        disabled={!!pending}
                        disabledReason="正在处理文件"
                        onClick={() => {
                          report('')
                          inform('')
                          choose(r)
                        }}
                      >
                        <ScanText />
                      </Btn>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!items.length && !error && (
          <p className="sync-files-empty">
            {total === undefined
              ? '正在读取…'
              : query || filter
                ? '没有匹配的文件'
                : run
                  ? '暂无变更明细'
                  : '暂无同步文件'}
          </p>
        )}
      </div>
      <div className="sync-footer">
        <span>
          第 {page} 页{total !== undefined && ' / 共 ' + last + ' 页'}
        </span>
        <Btn
          className="icon"
          tip="上一页文件"
          disabledReason="已是第一页"
          disabled={page <= 1}
          onClick={() => set({ ...filters, page: page - 1 })}
        >
          <ChevronLeft />
        </Btn>
        <Btn
          className="icon"
          tip="下一页文件"
          disabledReason="没有下一页"
          disabled={page >= last}
          onClick={() => set({ ...filters, page: page + 1 })}
        >
          <ChevronRight />
        </Btn>
      </div>
    </section>
  )
}
