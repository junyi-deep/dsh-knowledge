import { undoWindow } from '../shared/retention'
import { Reconnect } from './Reconnect'
import { SourceName } from './SourceName'
import { formats } from '../shared/formats.generated'
import { fileLimitMiB } from '../shared/file-limits'
import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react'
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  LayoutDashboard,
  Settings,
  Ellipsis,
  FileCode2,
  Files,
  FolderOpen,
  GitBranch,
  History,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { Btn, Input, Menu } from '../ui'
import { Preferences, NewPreferences, type NewChoices } from './Preferences'
import { Processing } from './Processing'
import { Filter, useData, usePages, useStableRows, readPage } from './common'
import { CodeProgress } from './CodeGraph'
import { initialFiles, SkipReasons, SyncFiles, SyncStatus, type FileView } from './SyncFiles'

type Row = Record<string, any>
type Call = (op: string, input?: Row, signal?: AbortSignal) => Promise<any>
type Props = {
  initialSource?: string
  libraryId: string
  libraryName: string
  call: Call
  pickDirectory: () => Promise<string | undefined>
  notify: (message: string) => void
  onFiles: (sourceId?: string, content?: 'code', sourceName?: string) => void
  onCosts: () => void
  onCodeSettings: () => void
  onCodeGraph: (sourceId: string) => void
  onOpen?: (target: { id: string; kind: 'doc' }) => void
}
const types = {
  local: ['本地目录', FolderOpen],
  wiki: ['拉取脚本', FileCode2],
  git: ['Git 仓库', GitBranch],
} as const
const statuses: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  failed: '失败',
  success: '成功',
  canceled: '已取消',
}
const statusFilters = { ...statuses, failed: '失败或待确认' }
const triggers: Record<string, string> = {
  initial: '首次同步',
  automatic: '自动更新',
  reinclude: '重新收录',
  batch: '批量同步',
  manual: '手动',
  schedule: '定时',
  catchup: '补跑',
  retry: '重试',
  recovery: '恢复',
}
const tabs = { source: '知识源', schedule: '定时任务', run: '运行记录' }
type Tab = keyof typeof tabs
type Kind = keyof typeof types
const active = (r: Row) => ['queued', 'running'].includes(r.status)
// List rows omit the diff. Older runs also store a confirmation as a failed job.
const awaitingReview = (r: Row) =>
  r.status === 'failed' && (!!r.diff?.confirmation || r.message === '来源变化需要确认，请查看差异')
const hasErrors = (r: Row) =>
  (r.status === 'failed' && !awaitingReview(r)) ||
  /提取失败|上次失败未重试/.test(r.message) ||
  !!(r.diff?.counts?.['提取失败'] || r.diff?.unchangedErrors)
const waiting = (r: Row) => r.status === 'queued' && r.message?.startsWith('自动等待')
const outcome = (r: Row) =>
  waiting(r)
    ? '自动等待'
    : awaitingReview(r)
      ? '待确认'
      : r.status === 'success' && hasErrors(r)
        ? '完成，有异常'
        : statuses[r.status] || '未执行'
const runMessage = (r: Row) =>
  awaitingReview(r) ? '本次变更尚未写入' : r.message || statuses[r.status] || '未执行'
const datetime = (v: number, zone?: string) => {
  if (!v) return '—'
  return new Date(v).toLocaleString('zh-CN', {
    timeZone: zone || undefined,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
function sourceState(row: Row) {
  if (row.reconnect != null) return '待连接'
  if (row.held) return '待核对'
  if (!row.enabled) return '已停用'
  if (awaitingReview(row)) return '待确认'
  if (waiting(row)) return '自动等待'
  if (active(row)) return row.readable ? '正在更新' : '处理中'
  if (row.status === 'failed') return '需要处理'
  if (row.readable) return row.readable === row.documents && !hasErrors(row) ? '可用' : '部分可用'
  if (hasErrors(row)) return '需要处理'
  return '已添加'
}
function frequency(rule: Row) {
  return rule.kind === 'cron'
    ? rule.cron
    : rule.minutes % 60 === 0
      ? '每 ' + rule.minutes / 60 + ' 小时'
      : '每 ' + rule.minutes + ' 分钟'
}
function failure(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请重试'
}
const uid = () => crypto.randomUUID()

function Subpage({
  title,
  close,
  description,
  className,
  children,
  actions,
  hidden,
}: {
  title: string
  close: () => void
  description?: string
  className: string
  children: ReactNode
  actions?: ReactNode
  hidden?: boolean
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!hidden) heading.current?.focus({ preventScroll: true })
  }, [hidden])
  return (
    <section className={'sync-page ' + className} hidden={hidden} aria-label={title}>
      <div className="sync-page-header">
        <Btn className="icon" tip="返回上一级" onClick={close}>
          <ChevronLeft />
        </Btn>
        <h2 ref={heading} tabIndex={-1} data-tip={title}>
          {title}
        </h2>
        {actions && <div className="sync-cta">{actions}</div>}
      </div>
      {description && <p className="sync-description">{description}</p>}
      {children}
    </section>
  )
}

function Facts({ values }: { values: Record<string, ReactNode> }) {
  return (
    <dl className="sync-facts">
      {Object.entries(values).map(([label, value]) =>
        value == null ? null : (
          <div
            key={label}
            className={['运行编号', '来源地址', '未来三次'].includes(label) ? 'sync-wide' : ''}
          >
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ),
      )}
    </dl>
  )
}

function RunToggle({
  label,
  expanded,
  toggle,
}: {
  label: string
  expanded: boolean
  toggle: (value: boolean) => void
}) {
  return (
    <Btn
      className="sync-toggle"
      tip={(expanded ? '收起' : '展开') + label}
      aria-expanded={expanded}
      onClick={() => toggle(!expanded)}
    >
      {label} <ChevronDown />
    </Btn>
  )
}

function RunReview({
  review,
  retry,
  showFiles,
  exceptions,
}: {
  exceptions: number
  review: Row
  retry: (link: boolean) => Promise<void>
  showFiles: () => void
}) {
  const [expanded, expand] = useState(false)
  const [pending, wait] = useState(false)
  const files: string[] = []
  const notices: string[] = []
  let same = false
  let moved = false
  for (const reason of review.reasons || []) {
    // Legacy snapshots store identity samples as “path → path”.
    if (reason.startsWith('身份待核对 · ') || reason.startsWith('已关联标签、说明或单份授权，需核对 · ')) {
      const pair = reason.slice(reason.indexOf(' · ') + 3)
      const [before, after, extra] = pair.split(' → ')
      if (!after || (before === after && !extra)) {
        same = true
        files.push(before)
      } else {
        moved = true
        files.push(pair)
      }
    } else notices.push(reason)
  }
  async function apply(link: boolean) {
    if (pending) return
    wait(true)
    try {
      await retry(link)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="sync-review" aria-label="确认来源变化">
      {notices.map((notice, i) => (
        <p key={i}>{notice}</p>
      ))}
      {review.canLink && (
        <>
          <div className="sync-review-title">
            <strong>{review.total == null ? '旧版记录有待核对的文件' : '请确认是否沿用原件'}</strong>
            {review.total > 0 ? (
              <Btn tip="只看需要核对身份的文件" onClick={showFiles}>
                查看 {review.total} 个待核对文件 <ChevronRight />
              </Btn>
            ) : (
              files.length > 0 && <RunToggle label="文件示例" expanded={expanded} toggle={expand} />
            )}
          </div>
          {same && (
            <p>
              路径没变，但系统分配的文件编号和内容都变了。可能是编辑器保存时替换了原文件，也可能换成了另一份同名资料。
            </p>
          )}
          {moved && <p>路径发生变化，无法确定是移动原件还是新增资料。</p>}
          {expanded && (
            <ul className="sync-review-files scroll">
              {files.map((file, i) => (
                <li key={i}>{file}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {review.total == null ? (
        <div className="sync-review-action">
          <p>这是旧版的核对记录。重新同步会按新规则检查文件，有疑问时再确认。</p>
          <Btn
            tip="按当前规则重新检查并同步"
            disabled={pending}
            disabledReason="正在核对来源"
            onClick={() => apply(false)}
          >
            重新同步
          </Btn>
        </div>
      ) : (
        <div className="sync-review-action">
          <p>
            {review.canLink
              ? '沿用原件会保留历史、标签和单份授权。身份不明时建议作为新资料。可在明细逐项指定，其他文件统一处理。' +
                (exceptions ? '已单独指定 ' + exceptions + ' 份。' : '')
              : '确认后重新核对并同步。若来源再次变化，需重新确认。'}
          </p>
          <div className="sync-cta">
            {review.canLink && (
              <Btn
                tip={exceptions ? '其余文件沿用原件并同步' : '确认是同一原件，沿用已有资料标识并同步'}
                disabled={pending}
                disabledReason="正在核对来源"
                onClick={() => apply(true)}
              >
                {exceptions ? '其余沿用原件' : '沿用原件'}
              </Btn>
            )}
            <Btn
              tip={review.canLink ? '采用建议并同步' : '确认以上变化并重新同步'}
              disabled={pending}
              disabledReason="正在核对来源"
              onClick={() => apply(false)}
            >
              {review.canLink ? '采用建议并同步' : '确认并同步'}
            </Btn>
          </div>
        </div>
      )}
    </section>
  )
}

function RunOverview({
  row,
  retry,
  setFiles,
  exceptions,
}: {
  exceptions: number
  row: Row
  retry: (link: boolean) => Promise<void>
  setFiles: (files: FileView) => void
}) {
  const [info, showInfo] = useState(false)
  const [skips, showSkips] = useState(false)
  const { diff, started, ended, created, phase, message } = row
  const committed = row.status === 'success'
  const review = awaitingReview(row) && diff?.confirmation
  const duration = started && ended ? (Math.max(0, ended - started) / 1000).toFixed(2) : null
  const content = diff?.content
  const breakdown = Object.keys(diff?.skipReasons || {}).length > 0
  return (
    <section className="sync-overview" aria-label="运行摘要">
      <div className="sync-summary sync-metadata">
        <SyncStatus label={outcome(row)} />
        <span>
          {triggers[row.reason]} · {datetime(started || created)}
        </span>
        {duration && (
          <span>
            <span className="sync-duration-label">耗时 </span>
            {duration} 秒
          </span>
        )}
        {active(row) && <span>{phase || '等待同源任务完成'}</span>}
        <RunToggle label="运行信息" expanded={info} toggle={showInfo} />
      </div>
      {info && (
        <Facts
          values={{
            阶段: phase || '等待同源任务完成',
            开始: datetime(started),
            结束: datetime(ended),
            尝试: row.attempt != null ? row.attempt + ' 次' : null,
            匹配: diff?.matched,
            文档: content?.documents,
            图片: content?.images,
            源码: content?.code,
            运行编号: row.id,
          }}
        />
      )}
      {message && !review && (!committed || !diff) && (
        <p className={hasErrors(row) ? 'sync-error' : ''}>{message}</p>
      )}
      {diff && (
        <>
          <div className="sync-summary">
            {!committed ? (
              <strong>预计变更 · 尚未写入</strong>
            ) : (
              diff.matched != null && <span>匹配 {diff.matched}</span>
            )}
            {Object.entries(diff.counts || {}).map(([key, count]) =>
              (key === '跳过' || key === '提取失败') && diff.detailsVersion === 1 ? (
                <Btn
                  key={key}
                  tip={'查看本次' + key + '的文件'}
                  onClick={() => setFiles({ ...initialFiles, filter: key === '跳过' ? 'skipped' : 'error' })}
                >
                  <SyncStatus label={key} count={Number(count)} />
                </Btn>
              ) : (
                <SyncStatus key={key} label={key} count={Number(count)} />
              ),
            )}
            {!!diff.unchanged && <span>未变化 {diff.unchanged}</span>}
            {!!diff.autoLinked && (
              <span>
                {committed ? '已' : '将'}自动沿用同路径原件 {diff.autoLinked} 份
              </span>
            )}
            {breakdown && <RunToggle label="跳过原因" expanded={skips} toggle={showSkips} />}
          </div>
          {!!diff.unchangedErrors && (
            <p className="sync-error">未变化的文件中，{diff.unchangedErrors} 份上次提取失败，本次未重试</p>
          )}
          {skips && <SkipReasons reasons={diff.skipReasons} />}
          {review && (
            <RunReview
              review={review}
              retry={retry}
              exceptions={exceptions}
              showFiles={() => setFiles({ ...initialFiles, filter: 'review' })}
            />
          )}
        </>
      )}
    </section>
  )
}

function Select({
  label,
  value,
  options,
  change,
}: {
  label: string
  value: string
  options: Record<string, string>
  change: (v: string) => void
}) {
  return (
    <select aria-label={label} data-tip={label} value={value} onChange={(e) => change(e.target.value)}>
      {Object.entries(options).map(([value, name]) => (
        <option key={value} value={value}>
          {name}
        </option>
      ))}
    </select>
  )
}
function CheckBox({
  label,
  checked,
  change,
  children,
}: {
  label: string
  checked: boolean
  change: () => void
  children?: ReactNode
}) {
  return (
    <label className="sync-check">
      <input type="checkbox" data-tip={label} aria-label={label} checked={checked} onChange={change} />
      {children}
    </label>
  )
}
function PlanFilter({
  sourceId,
  call,
  value,
  name,
  change,
}: {
  call: Call
  value: string
  name?: string
  sourceId: string
  change: (id: string) => void
}) {
  const [query, type] = useState('')
  const title = '筛选计划'
  const {
    items,
    value: result,
    pager,
    page,
  } = usePages(call, 'schedule.list', { sourceId, query, limit: 25 })
  const [chosen, remember] = useState<{ id: string; name: string }>()
  const choices: Record<string, string> = { '': '全部计划' }
  if (value) choices[value] = chosen?.id === value ? chosen.name : name || '当前计划'
  for (const row of items) choices[row.id] = row.path || row.name
  return (
    <div className="sync-field">
      <span>{title}</span>
      <div className="sync-line">
        {(query || page > 0 || result?.nextCursor) && (
          <Input
            aria-label={'搜索' + title}
            value={query}
            onChange={(e) => type(e.target.value)}
            placeholder="搜索…"
          />
        )}
        <Select
          label={title}
          options={choices}
          value={value}
          change={(id) => {
            remember({ id, name: choices[id] })
            change(id)
          }}
        />
      </div>
      {pager}
    </div>
  )
}

const contentNames: Record<string, string> = {
  auto: '自动识别',
  docs: '文档和图片',
  documents: '仅文档',
  code: '仅源码',
  images: '仅图片',
}
function ContentPreview({ content }: { content: Row }) {
  const languages = Object.entries(content.languages || {}).sort((a, b) => Number(b[1]) - Number(a[1]))
  return (
    <>
      <span>
        {[content.code, content.documents, content.images].filter(Boolean).length > 1
          ? '混合内容'
          : content.code
            ? '纯代码'
            : content.documents
              ? '纯文档'
              : content.images
                ? '纯图片'
                : '未匹配到可读资料'}
        · 文档 {content.documents} · 代码 {content.code} · 图片 {content.images || 0}
      </span>
      {!!languages.length && (
        <small>
          {languages
            .slice(0, 6)
            .map(([name, count]) => name + ' ' + count)
            .join(' · ')}
          {languages.length > 6 ? ' 等' : ''}
        </small>
      )}
      {!!content.code && content.samples?.slice(0, 3).map((p: string) => <small key={p}>{p}</small>)}
    </>
  )
}
const baseConfig: Row = {
  name: '',
  kind: 'local',
  location: '',
  recursive: true,
  include: '',
  exclude: '',
  gitignore: true,
  keep: false,
  trustTextPath: true,
  maxMB: fileLimitMiB,
  timeout: 60,
  mode: 'full',
  credential: '',
  interpreter: 'node',
  cwd: '',
  branch: '',
  subdir: '',
  args: [],
  content: 'auto',
  codeGraph: true,
  codeSemantic: true,
}
const defaultRule: Row = {
  kind: 'interval',
  minutes: 60,
  cron: '0 9 * * 1-5',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  catchUp: true,
  retries: 3,
}
type EditorProps = {
  row: Row
  call: Call
  close: () => void
  done: (id: string, run?: boolean, existing?: boolean) => void
  pick: Props['pickDirectory']
}
export function SourceForm({ row, call, close, done, pick }: EditorProps) {
  const [c, set] = useState<Row>(
    row.config ? { content: 'docs', codeGraph: true, codeSemantic: false, ...row.config } : baseConfig,
  )
  const [prefs, setPrefs] = useState<NewChoices>({})
  const [args, type] = useState((row.config?.args || []).join('\n'))
  const [authorized, authorize] = useState(false)
  const [allowScript, permit] = useState(false)
  const [check, review] = useState<Row>()
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const token = check?.token
  const script = c.kind === 'wiki',
    local = c.kind === 'local'
  const withCode = !script && ['auto', 'code'].includes(c.content) && check?.content?.code > 0
  const emptyCode = c.content === 'code' && check && !withCode
  const blocked =
    busy ||
    (check?.requiresScheduleConsent && !allowScript) ||
    !!emptyCode ||
    (((script && check?.requiresExecutionConsent) || withCode) && !authorized)
  const graph = useData(call, withCode && c.codeGraph ? 'codegraph.status' : '', {})
  const controller = useRef<AbortController | null>(null)
  const summary = useRef<HTMLDivElement | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (check) summary.current?.scrollIntoView({ block: 'nearest' })
  }, [check])
  const change = (key: string, value: any) => {
    review(undefined)
    report('')
    authorize(false)
    permit(false)
    if (key === 'kind') {
      setPrefs({})
      set({ ...baseConfig, kind: value, name: c.name })
      type('')
    } else set({ ...c, [key]: value })
  }
  const field = (key: string, label: string, placeholder = '', numeric = false) => (
    <label className="sync-field">
      {label}
      <Input
        aria-label={label}
        value={c[key]}
        type={numeric ? 'number' : 'text'}
        min={numeric ? 1 : undefined}
        readOnly={!!row.id && row.reconnect == null && key === 'location'}
        placeholder={placeholder}
        onChange={(e) => change(key, numeric ? Number(e.target.value) : e.target.value)}
      />
    </label>
  )
  async function run(action: 'choose' | 'preview' | 'test' | 'save' | 'start') {
    if (busy) return
    report('')
    wait(true)
    const handle = new AbortController()
    controller.current = handle
    try {
      if (action === 'choose') {
        const file = await pick()
        if (file) change('location', file)
        return
      }
      if (action === 'preview') {
        const config: Row = { ...c, args: args.trim() ? args.split('\n') : [] }
        if (script) {
          delete config.maxMB
          delete config.content
          delete config.codeGraph
          delete config.codeSemantic
        }
        review(
          await call('source.preview', { config, id: row.id, expectedRevision: row.revision }, handle.signal),
        )
      } else if (action === 'test') {
        const test = await call(
          'source.test',
          { token, confirmed: authorized || !check?.requiresExecutionConsent },
          handle.signal,
        )
        review({ ...check, test })
      } else {
        const result = await call(
          'source.save',
          {
            token,
            start: action === 'start',
            preferences: prefs,
            confirmed: script && authorized,
            allowScript,
            ...(withCode && authorized ? { codeConfirmed: true } : {}),
            enabled: (row.reconnect ?? row.enabled) !== 0,
            requestId: uid(),
          },
          handle.signal,
        )
        if (result.existing) return done(result.existing.id, false, true)
        done(result.id, action === 'start')
      }
    } catch (e) {
      report(failure(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Subpage
      className="sync-form"
      title={row.id ? '配置知识源' : '新增知识源'}
      description={
        row.id
          ? row.reconnect != null
            ? '请核对同一来源的新位置和收录范围。原凭据、脚本参数与授权未迁移。' +
              (row.reconnect === 0 ? '此来源将保持停用。' : '')
            : '更换根地址请新建来源。只改名称会保留同步和识别进度。'
          : script
            ? '检查配置不会执行脚本。定时执行需另建任务。'
            : '按收录范围自动更新。可在「更新与识别」改为仅手动。'
      }
      close={close}
    >
      <div className="sync-fields">
        <fieldset disabled={busy}>
          {!row.id && (
            <div className="sync-choices">
              {(Object.keys(types) as Kind[]).map((k) => {
                const [text, Icon] = types[k]
                return (
                  <Btn
                    key={k}
                    tip={'接入' + text}
                    aria-pressed={c.kind === k}
                    onClick={() => change('kind', k)}
                  >
                    <Icon />
                    {text}
                  </Btn>
                )
              })}
            </div>
          )}
          {field('name', '来源名称', local ? '例如，研究笔记' : script ? '例如，团队文档' : '例如，开发规范')}
          <div className="sync-line">
            {field(
              'location',
              local ? '目录或文件绝对路径' : script ? '脚本绝对路径' : '仓库地址',
              local ? '/path/to/docs' : script ? '/path/to/fetch.mjs' : 'HTTPS、SSH 或本机仓库路径',
            )}
            {local && (!row.id || row.reconnect != null) && (
              <Btn className="icon" tip="在宿主中选择来源目录" onClick={() => run('choose')}>
                <FolderOpen />
              </Btn>
            )}
          </div>
          {script ? (
            <>
              <div className="sync-pair">
                {field('interpreter', '解释器', 'node 或 python3')}
                <div className="sync-field">
                  <span>同步模式</span>
                  {row.id ? (
                    <span>
                      {c.mode === 'delta' ? '增量变更' : '全量快照'} · 如需更改同步模式，请添加新来源
                    </span>
                  ) : (
                    <Select
                      label="同步模式"
                      value={c.mode}
                      options={{ full: '全量快照', delta: '增量变更' }}
                      change={(v) => change('mode', v)}
                    />
                  )}
                </div>
              </div>
              {field('cwd', '工作目录', '默认使用脚本所在目录')}
              <label className="sync-field">
                参数，每行一个
                <textarea
                  aria-label="脚本参数"
                  rows={2}
                  value={args}
                  placeholder="请勿填写密钥"
                  onChange={(e) => {
                    type(e.target.value)
                    change('args', [])
                  }}
                />
              </label>
              <p className="hint">
                标准输入传入 JSON 的 mode、sourceId 和 cursor。标准输出按 NDJSON v1 写 begin、upsert 或
                delete、end。令牌经 DSH_KNOWLEDGE_TOKEN 传入。
              </p>
            </>
          ) : (
            <>
              {!local && (
                <div className="sync-pair">
                  {field('branch', '分支或引用', '自动识别默认分支')}
                  {field('subdir', '子目录', '留空读取整库')}
                </div>
              )}
              <div className="sync-pair">
                {field('include', '包含规则', '如 *.md,*.pdf')}
                {field('exclude', '排除规则', '如 drafts/,**/*.test.ts,cache')}
              </div>
              <div className="sync-pair">
                <div className="sync-field">
                  <span>索引内容</span>
                  <Select
                    label="索引内容"
                    value={c.content}
                    options={contentNames}
                    change={(v) => change('content', v)}
                  />
                </div>
                {field('maxMB', '单文件上限 (MiB)', '', true)}
              </div>
              <div className="sync-line">
                <CheckBox
                  label="遵循 .gitignore"
                  checked={c.gitignore !== false}
                  change={() => change('gitignore', c.gitignore === false)}
                >
                  遵循 .gitignore
                </CheckBox>
                <CheckBox
                  label="递归扫描子目录"
                  checked={c.recursive}
                  change={() => change('recursive', !c.recursive)}
                >
                  包含子目录
                </CheckBox>
                {local && (
                  <CheckBox
                    label="在知识库保留原件副本"
                    checked={c.keep}
                    change={() => change('keep', !c.keep)}
                  >
                    保留原件副本
                  </CheckBox>
                )}
              </div>
              <p className="hint">
                {c.content === 'auto'
                  ? '自动识别文档、图片与源码，源码需单独确认。'
                  : c.content === 'images'
                    ? '仅同步静态图片（' +
                      formats
                        .filter((f) => f.image)
                        .flatMap((f) => f.extensions)
                        .join('、') +
                      '）。'
                    : c.content === 'documents'
                      ? '跳过独立图片和源码，保留 PDF 等文档。'
                      : c.content === 'docs'
                        ? '同步文档和图片，跳过源码。'
                        : '仅同步源码，跳过文档和图片。'}
                默认跳过隐藏文件、依赖、构建产物、常见密钥、临时文件和符号链接。排除规则用英文逗号分隔。
              </p>
              {local && (
                <>
                  <CheckBox
                    label="同路径文本大幅改写时自动沿用原件"
                    checked={!!c.trustTextPath}
                    change={() => change('trustTextPath', !c.trustTextPath)}
                  >
                    同路径文本大幅改写时自动沿用原件
                  </CheckBox>
                  <p className="hint">
                    {c.trustTextPath
                      ? '默认开启，适用于 1 MiB 内的 UTF-8 文本和源码。有关联标签、人工摘要或单份授权时仍需核对。同名替换可能被记成原件的新版本，常复用文件名的目录建议关闭。'
                      : '常规修订会自动同步。文件编号和内容都改变且无法判断是否为原稿修订时，需要核对。'}
                  </p>
                </>
              )}
              {['auto', 'code'].includes(c.content) && (
                <details className="sync-code-options">
                  <summary data-tip="配置本机代码图谱和语义检索">源码索引选项</summary>
                  <CheckBox
                    label="使用 CodeGraph 建立代码关系"
                    checked={!!c.codeGraph}
                    change={() => change('codeGraph', !c.codeGraph)}
                  >
                    使用 CodeGraph 建立代码关系
                  </CheckBox>
                  <CheckBox
                    label="使用本机 XERJ 索引源码"
                    checked={!!c.codeSemantic}
                    change={() => change('codeSemantic', !c.codeSemantic)}
                  >
                    使用本机 XERJ 索引源码
                  </CheckBox>
                  <p className="hint">本机 XERJ 可用时按需建立语义索引。源码不会发送到自填检索地址。</p>
                </details>
              )}
            </>
          )}
          {!local &&
            field(
              'credential',
              '凭据引用',
              script ? '例如 DOCS_TOKEN，留空不传令牌' : '仅用于 HTTPS 访问令牌',
            )}
          {!row.id && <NewPreferences call={call} kind={c.kind} value={prefs} change={setPrefs} />}
          {!local && field('timeout', '超时 (秒)', '', true)}
          {check && (
            <div className="sync-preview" aria-live="polite" ref={summary}>
              <b>
                {script
                  ? '已核对脚本与解释器'
                  : '匹配 ' + check.count + ' 份资料，跳过 ' + check.skipped + ' 项'}
                {check.plans ? ' · 影响 ' + check.plans + ' 条计划' : ''}
              </b>
              {check.notice && <p className="k-scope-alert">{check.notice}</p>}
              {check.branch && <small>分支 · {check.branch}</small>}
              {check.content && !script && <ContentPreview content={check.content} />}
              {!script &&
                (check.examples || [])
                  .filter((v: string) => !check.content?.samples?.includes(v))
                  .slice(0, 5)
                  .map((v: string, i: number) => <small key={i}>{v}</small>)}
              {emptyCode && <p role="alert">当前范围没有匹配的源码，请调整来源或索引内容后重新检查。</p>}
              {c.content === 'auto' && check.content && !withCode && (
                <p className="hint">本次只纳入文档和图片。后续新增源码时，请编辑来源并确认范围。</p>
              )}
              <SkipReasons reasons={check.skipReasons} />
              {withCode && (
                <>
                  <p className="hint">
                    {c.codeGraph
                      ? graph.value?.available
                        ? '已检测到 CodeGraph，将在本机建立调用关系。'
                        : graph.value || graph.error
                          ? '可先检索源码全文。请在「库设置 → CodeGraph」检查或安装组件以查看调用关系。'
                          : '正在检测 CodeGraph…'
                      : '未启用代码关系，可检索源码全文。'}
                    {c.codeSemantic && '已选择本机语义索引。'}
                  </p>
                  <CheckBox
                    label="确认将源码加入知识库"
                    checked={authorized}
                    change={() => authorize(!authorized)}
                  >
                    确认将源码加入知识库，含此范围后续同步的源文件。获授权的会话和 MCP 连接可读取代码片段。
                  </CheckBox>
                </>
              )}
              {script && (
                <>
                  <small>SHA-256 · {check.scriptHash}</small>
                  {check.requiresScheduleConsent && (
                    <CheckBox
                      label="允许现有定时任务执行此脚本"
                      checked={allowScript}
                      change={() => permit(!allowScript)}
                    >
                      允许现有定时任务使用本机账号执行此脚本。已暂停的计划仍会暂停。
                    </CheckBox>
                  )}
                  {check.requiresExecutionConsent ? (
                    <CheckBox
                      label="同意使用本机账号权限执行此脚本"
                      checked={authorized}
                      change={() => authorize(!authorized)}
                    >
                      我确认此脚本可信，允许使用本机账号权限执行。试运行也可能修改外部数据。
                    </CheckBox>
                  ) : (
                    <p>沿用已确认的脚本执行权限。试运行会真实执行，可能修改外部数据。</p>
                  )}
                  {!check.test && (
                    <Btn
                      tip="真实执行脚本并校验输出，不写入知识库"
                      disabled={check.requiresExecutionConsent && !authorized}
                      disabledReason="请先允许执行脚本"
                      onClick={() => run('test')}
                    >
                      <Play />
                      试运行脚本
                    </Btn>
                  )}
                  {check.test && <p>校验通过，共 {check.test.count} 条记录</p>}
                </>
              )}
              {script &&
                (check.test?.examples || check.examples || [])
                  .slice(0, 5)
                  .map((v: string, i: number) => <small key={i}>{v}</small>)}
            </div>
          )}
        </fieldset>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <Btn tip="取消来源配置" onClick={close}>
          取消
        </Btn>
        {!token ? (
          <Btn
            className="primary"
            disabled={busy}
            disabledReason="正在核对来源"
            tip={script ? '仅检查脚本配置，不执行脚本' : '检查来源范围与可读资料'}
            onClick={() => run('preview')}
          >
            <Search />
            {busy ? '检查中…' : script ? '检查配置' : '检查来源'}
          </Btn>
        ) : (
          <>
            <Btn
              className={check?.test ? 'primary' : undefined}
              tip="保存来源，暂不执行同步"
              disabled={blocked}
              disabledReason="请先检查来源并核对授权"
              onClick={() => run('save')}
            >
              仅保存
            </Btn>
            {!check?.test && (row.reconnect ?? row.enabled) !== 0 && (
              <Btn
                className="primary"
                tip="保存来源并立即同步"
                disabled={blocked}
                disabledReason="请先检查来源并核对授权"
                onClick={() => run('start')}
              >
                <RefreshCw />
                保存并同步
              </Btn>
            )}
          </>
        )}
      </footer>
    </Subpage>
  )
}

function PlanForm({ row, call, close, done }: EditorProps) {
  const [rule, set] = useState<Row>(row.rule || defaultRule)
  const sourceId = row.sourceId
  const { value: source, error: sourceError } = useData(call, !row.id && sourceId ? 'source.get' : '', {
    id: sourceId,
  })
  const [approved, allow] = useState('')
  const permission = source?.config.kind === 'wiki' && !source.plans
  const allowScript = permission && approved === sourceId
  const [draft, type] = useState<string | undefined>(row.name)
  const name = draft ?? frequency(rule) + '同步'
  const [preview, show] = useState<number[]>([])
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const edit = (key: string, v: any) => set({ ...rule, [key]: v })
  useEffect(() => {
    const controller = new AbortController()
    show([])
    report('')
    const timer = setTimeout(
      () =>
        call('schedule.preview', { rule }, controller.signal)
          .then((r) => {
            if (!controller.signal.aborted) show(r.next)
          })
          .catch((e) => {
            if (!controller.signal.aborted) report(failure(e))
          }),
      200,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [rule, call])
  async function save() {
    if (busy) return
    wait(true)
    try {
      const p = await call('schedule.save', {
        id: row.id,
        expectedRevision: row.revision,
        enabled: row.enabled !== 0,
        allowScript,
        expectedSourceRevision: source?.revision,
        name,
        sourceId,
        rule,
        requestId: uid(),
      })
      done(p.id)
    } catch (e) {
      report(failure(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Subpage
      className="sync-form"
      title={row.id ? '编辑定时任务' : '新建定时任务'}
      close={close}
      description="任务由宿主运行。关闭面板不影响同步，退出宿主后暂停。"
    >
      <div className="sync-fields">
        <fieldset disabled={busy}>
          <label className="sync-field">
            任务名称
            <Input
              value={name}
              aria-label="任务名称"
              onChange={(e) => type(e.target.value)}
              placeholder="例如，每日同步开发规范"
            />
          </label>
          <p>来源 · {row.sourceName}</p>
          {sourceError && <p role="alert">{sourceError}</p>}
          {permission && (
            <CheckBox
              label="允许按计划执行此脚本"
              checked={allowScript}
              change={() => allow(allowScript ? '' : sourceId)}
            >
              允许使用本机账号定时执行「{source.config.name}」。脚本可能访问文件和网络。
            </CheckBox>
          )}
          <div className="sync-choices">
            {[15, 60, 360, 1440].map((minutes) => (
              <Btn
                key={minutes}
                tip={
                  '每' +
                  (minutes === 1440 ? '天' : minutes >= 60 ? minutes / 60 + ' 小时' : minutes + ' 分钟') +
                  '同步一次'
                }
                aria-pressed={rule.kind === 'interval' && rule.minutes === minutes}
                onClick={() => set({ ...rule, kind: 'interval', minutes })}
              >
                {minutes === 1440 ? '每天' : frequency({ kind: 'interval', minutes })}
              </Btn>
            ))}
          </div>
          <details className="sync-code-options" open={row.rule?.kind === 'cron' || undefined}>
            <summary data-tip="设置自定义间隔、Cron、时区和补跑规则">高级选项</summary>
            <div className="sync-choices">
              <Btn
                tip="按固定间隔执行"
                aria-pressed={rule.kind === 'interval'}
                onClick={() => edit('kind', 'interval')}
              >
                <Clock3 />
                固定间隔
              </Btn>
              <Btn
                tip="使用五字段 Cron 表达式"
                aria-pressed={rule.kind === 'cron'}
                onClick={() => edit('kind', 'cron')}
              >
                <CalendarClock />
                Cron
              </Btn>
            </div>
            <div className="sync-pair">
              {rule.kind === 'cron' ? (
                <label className="sync-field">
                  Cron · 分 时 日 月 星期
                  <Input
                    aria-label="Cron 表达式"
                    value={rule.cron}
                    onChange={(e) => edit('cron', e.target.value)}
                  />
                </label>
              ) : (
                <label className="sync-field">
                  间隔（分钟）
                  <Input
                    type="number"
                    min={1}
                    aria-label="间隔分钟"
                    value={rule.minutes}
                    onChange={(e) => edit('minutes', Number(e.target.value))}
                  />
                </label>
              )}
              <label className="sync-field">
                时区
                <Input
                  aria-label="计划时区"
                  value={rule.timeZone}
                  onChange={(e) => edit('timeZone', e.target.value)}
                />
              </label>
            </div>
            <div className="sync-line">
              <CheckBox
                label="宿主恢复时补跑一次"
                checked={rule.catchUp}
                change={() => edit('catchUp', !rule.catchUp)}
              >
                停机后补跑一次
              </CheckBox>
            </div>
          </details>
          <div className="sync-preview">
            <b>未来三次 · {rule.timeZone}</b>
            <p>{preview.map((t) => datetime(t, rule.timeZone)).join(' · ')}</p>
          </div>
        </fieldset>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <Btn tip="放弃任务修改" onClick={close}>
          取消
        </Btn>
        <Btn
          className="primary"
          tip="保存定时任务"
          disabled={
            !preview.length ||
            !name.trim() ||
            !sourceId ||
            busy ||
            (!row.id && !source) ||
            (permission && !allowScript)
          }
          disabledReason={
            busy
              ? '正在保存任务'
              : !name.trim()
                ? '请填写任务名称'
                : !sourceId || (!row.id && !source)
                  ? '请选择知识源'
                  : permission && !allowScript
                    ? '请先授权计划执行脚本'
                    : '请核对执行时间'
          }
          onClick={save}
        >
          <Check />
          保存
        </Btn>
      </footer>
    </Subpage>
  )
}

type Target = {
  view: Tab
  row: Row
  history?: Row[]
  parent?: Target
  files?: FileView
  overrides?: Map<string, boolean>
}
type Filters = {
  query: string
  kind: string
  status: string
  outcome: string
  sourceId?: string
  scheduleId?: string
  focus?: string
}
const blank: Filters = { query: '', kind: '', status: '', outcome: '' }
function CodeFiles({
  call,
  sourceId,
  onOpen,
  version,
}: {
  call: Call
  sourceId: string
  onOpen: Props['onOpen']
  version: number
}) {
  const [query, search] = useState('')
  const { items, pager, page, loading, error } = usePages(
    call,
    'browse.list',
    { kind: 'doc', sourceId, content: 'code', query, limit: 30 },
    version,
  )
  const dirs = new Map<string, Row[]>()
  for (const row of items) {
    const path = row.code?.path || row.title
    const dir = path.slice(0, path.lastIndexOf('/') + 1) || './'
    if (!dirs.has(dir)) dirs.set(dir, [])
    dirs.get(dir)!.push(row)
  }
  return (
    <div className="sync-code-tree">
      <Filter hint="搜索源码路径或内容" query={query} set={search} />
      <div className="scroll" key={page + ':' + query}>
        {Array.from(dirs.keys())
          .sort()
          .map((dir) => (
            <details key={dir} open>
              <summary data-tip={'展开或收起 ' + dir}>{dir}</summary>
              {dirs.get(dir)!.map((row) => (
                <Btn
                  key={row.id}
                  tip={'查看源码 ' + (row.code?.path || row.title)}
                  onClick={() => onOpen?.({ id: row.id, kind: 'doc' })}
                >
                  <FileCode2 />
                  <span className="k-truncate">{row.code?.path?.split('/').pop() || row.title}</span>
                  <small className="ml-auto">{row.code?.language}</small>
                </Btn>
              ))}
            </details>
          ))}
        {!items.length && !error && <p className="hint">{loading ? '正在读取…' : '没有匹配的源码'}</p>}
      </div>
      {pager}
    </div>
  )
}

function Manager({
  initialSource,
  libraryId,
  libraryName,
  call: remote,
  pickDirectory,
  notify,
  onFiles,
  onOpen,
  onCosts,
  onCodeSettings,
  onCodeGraph,
}: Props) {
  const call: Call = useCallback(
    (op, input = {}, signal) => remote(op, { ...input, libraryId }, signal),
    [libraryId, remote],
  )
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [tab, to] = useState<Tab>('source')
  const [scope, setScope] = useState<Row>()
  const sourceList = useRef<
    | { filters: Filters; pages: string[]; limit: number; scroll: number; focus: HTMLElement | null }
    | undefined
  >(undefined)
  const [filters, filter] = useState<Filters>(blank)
  const [query, type] = useState('')
  const [composing, compose] = useState(false)
  const [limit, size] = useState(50)
  const [pages, turn] = useState<string[]>([])
  const [version, refresh] = useState(0)
  const [result, show] = useState<Row>({ items: [] })
  const stable = useStableRows(JSON.stringify([tab, filters, limit, pages.length]), result.items)
  const records: Row[] = []
  if (tab === 'run')
    for (const r of stable.rows) {
      const last = records.at(-1)
      if (
        last &&
        last.sourceId === r.sourceId &&
        r.status === 'failed' &&
        last.status === r.status &&
        !awaitingReview(r) &&
        r.message === last.message &&
        r.scheduleId === last.scheduleId &&
        r.reason === last.reason
      )
        last.repeats = (last.repeats || 1) + 1
      else records.push({ ...r })
    }
  const removed = useData(call, 'source.removed', {}, result.revision)
  const [now, time] = useState(() => Date.now())
  useEffect(() => {
    const expires = removed.value?.items?.filter((r: Row) => r.removed + undoWindow > now).at(-1)?.removed
    if (!expires) return
    const timer = setTimeout(() => time(Date.now()), Math.max(0, expires + undoWindow + 1 - Date.now()))
    return () => clearTimeout(timer)
  }, [removed.value, now])
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [issue, problem] = useState<{ message: string; retry: () => void }>()
  const feedback = issue && (
    <div className="sync-banner" role="alert">
      <span>{issue.message}</span>
      <Btn tip="重新执行失败的操作" onClick={issue.retry}>
        重试
      </Btn>
      <Btn tip="关闭操作提醒" className="icon" onClick={() => problem(undefined)}>
        <X />
      </Btn>
    </div>
  )
  const [pending, updates] = useState(0)
  const [detail, inspect] = useState<Target>()
  const [processing, setProcessing] = useState<string>()
  const [form, edit] = useState<Target>()
  const [selected, select] = useState<string[]>([])
  const [global, all] = useState(false)
  const [batchId, setBatchId] = useState('')
  // A successful list refresh does not mean the submitted batch was accepted.
  const [syncError, setSyncError] = useState('')
  const summary = batchId && result.batchId === batchId ? result.summary : undefined
  const [submitting, setSubmitting] = useState(false)
  const snapshot = useRef<Row | undefined>(undefined)
  const selectionEpoch = useRef(0)
  const stamps = useRef(new Map<string, number>())
  const named = useRef(new Map<string, number>())
  const [prompt, confirm] = useState<{
    title: string
    body: string
    ok: string
    run: () => Promise<void>
    skip?: () => void
  }>()
  const [bulk, progress] = useState<Row>()
  const stop = useRef(false)
  const mounted = useRef(true)
  const focus = useRef<HTMLElement | null>(null)
  const request = useRef(0)
  const schedule = tab === 'schedule',
    run = tab === 'run'
  const selectedCount = global
    ? '全部匹配，排除 ' + selected.length + ' 条'
    : '选中 ' + selected.length + ' 条'
  const reset = useCallback(() => {
    selectionEpoch.current++
    snapshot.current = undefined
    stamps.current.clear()
    named.current.clear()
    all(false)
    select([])
  }, [])
  const first = useCallback(() => {
    turn([])
    reset()
    updates(0)
  }, [reset])
  const load = useCallback(() => {
    refresh((n) => n + 1)
    updates(0)
  }, [])
  const back = useRef<
    { tab: Tab; filters: Filters; pages: string[]; detail?: Target; scroll: number } | undefined
  >(undefined)
  const anchor = useRef<number | undefined>(undefined)
  const buttons = useRef(new Set<string>())
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stop.current = true
    }
  }, [])
  useEffect(() => {
    if (composing || query === filters.query) return
    const handle = setTimeout(
      () => {
        filter((old) => ({ ...old, query }))
        first()
      },
      schedule ? 80 : 200,
    )
    return () => clearTimeout(handle)
  }, [query, filters.query, composing, first, schedule])
  useEffect(() => {
    const ctrl = new AbortController()
    wait(true)
    report('')
    readPage(
      call,
      tab + '.list',
      { ...filters, limit, count: tab === 'source', batchId: (tab === 'source' && batchId) || undefined },
      pages.at(-1),
      pages.length,
      turn,
      ctrl.signal,
    )
      .then((page) => {
        if (ctrl.signal.aborted) return
        show(page)
        updates(0)
        if (anchor.current !== undefined) {
          const value = anchor.current
          anchor.current = undefined
          requestAnimationFrame(() => {
            if (scroller.current) scroller.current.scrollTop = value
          })
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) report(failure(e))
      })
      .finally(() => {
        if (!ctrl.signal.aborted) wait(false)
      })
    return () => ctrl.abort()
  }, [call, tab, filters, limit, pages, version, batchId])
  useEffect(() => {
    const ctrl = new AbortController()
    const timer = setInterval(
      async () => {
        if (
          document.hidden ||
          !root.current?.getClientRects().length ||
          busy ||
          form ||
          prompt ||
          bulk ||
          !result.revision
        )
          return
        try {
          const next = await call('source.revision', {}, ctrl.signal)
          if (ctrl.signal.aborted || next.revision === result.revision) return
          if (!detail && (global || selected.length)) updates(next.revision - result.revision)
          else load()
        } catch (e) {
          if (!ctrl.signal.aborted) report(failure(e))
        }
      },
      result.items.some(active) || (detail && (active(detail.row) || detail.history?.some(active)))
        ? 1250
        : 5000,
    )
    return () => {
      ctrl.abort()
      clearInterval(timer)
    }
  }, [call, result, pages, global, selected, busy, form, prompt, bulk, load, detail])
  const isSelected = (id: string) => global !== selected.includes(id)
  const pageRows = run ? records : result.items
  const checked = pageRows.length > 0 && pageRows.every((r: Row) => isSelected(r.id))
  function choose(r: Row) {
    const { id } = r
    if (isSelected(id)) named.current.delete(id)
    else {
      named.current.set(id, r.revision)
      stamps.current.set(id, r.revision)
    }
    select((v) => (v.includes(id) ? v.filter((n) => n !== id) : [...v, id]))
  }
  async function selectAll() {
    try {
      setSubmitting(true)
      const epoch = selectionEpoch.current
      const frozen = await call(tab + '.freeze', { filters, revision: result.revision, selection: true })
      if (epoch !== selectionEpoch.current) return
      snapshot.current = frozen
      select([])
      all(true)
    } catch (e) {
      report(failure(e))
    } finally {
      setSubmitting(false)
    }
  }
  async function submitSources() {
    if (submitting) return
    setSubmitting(true)
    const epoch = selectionEpoch.current
    const target = global
      ? { token: snapshot.current!.token, except: selected }
      : selected.length
        ? { selected: selected.map((id) => ({ id, stamp: stamps.current.get(id) })) }
        : { filters, revision: result.revision }
    try {
      const requestId = uid()
      const next = await call('source.sync', {
        ...target,
        named: Array.from(named.current, ([id, stamp]) => ({ id, stamp })),
        requestId,
      })
      setSyncError('')
      setBatchId(next.id)
      if (epoch === selectionEpoch.current) reset()
    } catch (e) {
      setSyncError(failure(e))
    } finally {
      setSubmitting(false)
    }
  }
  function saveList() {
    if (tab === 'source' && !sourceList.current)
      sourceList.current = {
        filters,
        pages,
        limit,
        scroll: scroller.current?.scrollTop || 0,
        focus: document.activeElement as HTMLElement,
      }
  }
  function home() {
    const prev = sourceList.current
    sourceList.current = undefined
    request.current++
    setScope(undefined)
    inspect(undefined)
    edit(undefined)
    back.current = undefined
    if (tab !== 'source') {
      to('source')
      show({ items: [] })
      reset()
      filter(prev?.filters || blank)
      type(prev?.filters.query || '')
      turn(prev?.pages || [])
      size(prev?.limit || 50)
    }
    anchor.current = prev?.scroll || 0
    load()
    requestAnimationFrame(() => prev?.focus?.focus({ preventScroll: true }))
  }
  function navigate(view: Tab, extra: Partial<Filters> = {}) {
    if (view !== 'source') saveList()
    request.current++
    if (extra.focus) back.current = { tab, filters, pages, detail, scroll: scroller.current?.scrollTop || 0 }
    else back.current = undefined
    if (tab !== view) show({ items: [] })
    anchor.current = 0
    to(view)
    type('')
    filter({ ...blank, ...(scope && view !== 'source' ? { sourceId: scope.id } : {}), ...extra })
    first()
    inspect(undefined)
  }
  function restore() {
    const old = back.current
    if (!old) return
    back.current = undefined
    request.current++
    to(old.tab)
    show({ items: [] })
    type(old.filters.query)
    filter(old.filters)
    turn(old.pages)
    reset()
    inspect(old.detail)
    anchor.current = old.scroll
  }
  function chooseFilter(key: string, value: string) {
    filter((old) => ({ ...old, [key]: value }))
    first()
    anchor.current = 0
  }
  function history(view: Tab, row: Row) {
    if (view === 'source' && !scope) setScope({ id: row.id, config: { name: row.name } })
    navigate('run', {
      ...(view === 'schedule'
        ? { scheduleId: row.id, sourceId: row.sourceId, focus: row.name }
        : { sourceId: row.id }),
    })
  }
  function dismiss() {
    if (detail?.view === 'source' && !detail.parent) return home()
    request.current++
    inspect(detail?.parent)
    if (!detail?.parent) requestAnimationFrame(() => focus.current?.focus({ preventScroll: true }))
  }
  async function open(view: Tab, row: Row, editing = false, updating = false) {
    const seq = ++request.current
    if (!editing && !detail) focus.current = document.activeElement as HTMLElement
    try {
      const current = await call(view + '.get', { id: row.id })
      let history
      if (view !== 'run' && !editing)
        history = (
          await call('run.list', {
            limit: 5,
            ...(view === 'schedule' ? { scheduleId: row.id } : { sourceId: row.id }),
          })
        ).items
      if (mounted.current && seq === request.current) {
        if (view === 'source' && !editing && (scope || tab === 'source')) {
          saveList()
          setScope(current)
        }
        const display = editing ? edit : inspect
        display({
          view,
          row: current,
          history,
          parent: updating ? detail?.parent : view === 'source' && scope ? undefined : detail,
          files: updating ? detail?.files : undefined,
        })
      }
    } catch (e) {
      if (seq === request.current) {
        problem({
          message: failure(e),
          retry: () => {
            problem(undefined)
            void open(view, row, editing, updating)
          },
        })
      }
    }
  }
  useEffect(() => {
    if (detail && result.revision) void open(detail.view, detail.row, false, true)
  }, [result])
  useEffect(() => {
    if (initialSource === 'new') add('source')
    else if (initialSource) void open('source', { id: initialSource })
  }, [initialSource])
  function add(view: Tab, values: Row = {}) {
    edit({
      view,
      row: view === 'schedule' && scope ? { sourceId: scope.id, sourceName: scope.config.name } : values,
    })
  }
  async function action(op: string, x: Row, note: string, requestId = uid()) {
    const key = op + JSON.stringify(x)
    if (buttons.current.has(key)) return
    buttons.current.add(key)
    try {
      const data = await call(op, { ...x, requestId })
      if (mounted.current) {
        problem(undefined)
        if (data?.removal) {
          const { name, signature, message } = data.removal
          confirm({
            title: '移除知识源',
            body: '「' + name + '」' + message,
            ok: '确认移除来源',
            run: async () => {
              await action(op, { ...x, reviewed: signature }, note)
            },
          })
          return
        }
        if (op === 'source.change' && x.action === 'delete' && scope) home()
        if (x.action === 'delete') {
          inspect(undefined)
          reset()
        }
        load()
      }
      return data
    } catch (e) {
      problem({ message: failure(e), retry: () => void action(op, x, note, requestId) })
    } finally {
      buttons.current.delete(key)
    }
  }
  function start(view: Tab, r: Row) {
    if (r.held) {
      confirm({
        title: '核对脚本执行结果',
        body: '上次执行结果不明，重新执行可能重复写入。请先核对外部记录，确认可以安全再执行一次。',
        ok: '已核对，重新执行',
        skip: () =>
          void action('run.skip', { sourceId: r.id, expectedRevision: r.revision, reviewed: r.held }, ''),
        run: async () => {
          await action(
            'run.start',
            { sourceId: r.id, expectedRevision: r.revision, reviewed: r.held },
            '已加入队列',
          )
        },
      })
      return
    }
    return action(
      'run.start',
      { [view === 'source' ? 'sourceId' : 'scheduleId']: r.id, expectedRevision: r.revision },
      '同步已加入队列',
    )
  }
  function toggle(view: Tab, r: Row) {
    const change = view === 'schedule' ? (r.enabled ? 'pause' : 'resume') : r.enabled ? 'disable' : 'enable'
    void action(
      view + '.change',
      { id: r.id, expectedRevision: r.revision, action: change },
      r.enabled ? '已暂停' : '已启用',
    )
  }
  function remove(view: Tab, r: Row) {
    const run = async () => {
      await action(
        view + '.change',
        {
          id: r.id,
          expectedRevision: r.revision,
          action: 'delete',
          confirmed: true,
          afterDeletion: r.afterDeletion,
        },
        '已移除',
      )
    }
    if (view === 'source') return void run()
    confirm({
      title: '删除定时任务',
      body:
        '删除「' +
        r.name +
        '」后不再触发。' +
        (r.afterDeletion
          ? '最后一条计划删除后，来源将' +
            (r.afterDeletion === '仅手动' ? '改为仅手动。' : '恢复' + r.afterDeletion + '。')
          : '') +
        '进行中的运行和历史仍然保留。',
      ok: '确认删除',
      run,
    })
  }
  async function retry(row: Row, link?: boolean, overrides?: Map<string, boolean>) {
    if (row.kind === 'wiki' && row.message?.includes('执行结果不明')) {
      try {
        const source = await call('source.get', { id: row.sourceId })
        if (source.held === row.id) start('source', source)
        else load()
      } catch (e) {
        report(failure(e))
      }
      return
    }
    if (awaitingReview(row) && link === undefined) {
      void open('run', row)
      return
    }
    // Confirm only the exact snapshot shown, never a newer signature fetched in the background.
    const signature = row.diff?.confirmation?.signature
    const legacy = signature && row.diff.confirmation.total == null
    const next = legacy
      ? await action(
          'run.start',
          { sourceId: row.sourceId, expectedRevision: row.configRev },
          '正在按当前规则重新同步',
        )
      : await action(
          'run.retry',
          { id: row.id, signature, link, overrides: overrides && Array.from(overrides) },
          '重试已加入队列',
        )
    if (next?.id && mounted.current) {
      inspect((current) => {
        if (current?.view !== 'run' || current.row.id !== row.id) return current
        return {
          view: 'run',
          parent: current.parent,
          row: {
            id: next.id,
            name: row.name,
            sourceId: row.sourceId,
            kind: row.kind,
            status: 'queued',
            reason: legacy ? 'manual' : 'retry',
          },
        }
      })
    }
  }
  async function batch(kind: string) {
    try {
      const ticket = await call(tab + '.freeze', {
        filters,
        action: kind,
        ...(global ? { token: snapshot.current!.token, except: selected } : { ids: selected }),
      })
      const verb = kind === 'pause' ? '暂停' : kind === 'resume' ? '恢复' : '重试'
      confirm({
        title: '批量' + verb,
        body:
          libraryName +
          ' · ' +
          selectedCount +
          '，将' +
          verb +
          ' ' +
          ticket.count +
          ' 条。提交前会再次核对来源与版本。',
        ok: '确认' + verb,
        run: async () => {
          let offset = 0,
            success = 0,
            skipped = 0
          const failures: Row[] = []
          stop.current = false
          progress({ offset, total: ticket.count })
          try {
            do {
              const page = await call(tab + '.batch', { token: ticket.token, offset, requestId: uid() })
              for (const item of page.results) {
                if (item.ok) success++
                else if (item.skipped) skipped++
                else failures.push(item)
              }
              offset += page.results.length
              progress({ offset, total: ticket.count })
              if (!page.next) break
            } while (!stop.current)
          } catch (e) {
            failures.push({ id: '中断', error: failure(e) })
          }
          progress({ done: true, success, skipped, failures, offset, total: ticket.count })
          first()
          load()
        },
      })
    } catch (e) {
      report(failure(e))
    }
  }
  function finish(id: string, runNow = false, existing = false) {
    if (!mounted.current) return
    edit(undefined)
    if (form?.view === 'schedule') {
      if (!scope && tab === 'source') {
        setScope({ id: form.row.sourceId, config: { name: form.row.sourceName } })
        navigate('schedule', { sourceId: form.row.sourceId })
      } else navigate('schedule')
    } else if (!scope) navigate('source')
    else void open('source', { id }, false, true)
    problem(undefined)
    if (existing) {
      notify('已定位已有来源，保留原设置')
      void open('source', { id })
    }
    load()
  }

  const editor = form && {
    call,
    row: form.row,
    done: finish,
    pick: pickDirectory,
    close: () => edit(undefined),
  }
  const context = detail?.row
  const [tree, openTree] = useState('')
  const setFiles = (files: FileView) => inspect((old) => old && { ...old, files })
  const item = detail?.view
  const special = context?.diff?.confirmation
  const heading = item === 'run' ? '运行详情 · ' + context?.name : context?.name || context?.config?.name
  const panel = context && item && (
    <Subpage
      className="sync-detail"
      key={item + context.id}
      title={heading}
      close={dismiss}
      hidden={!!(prompt || form || bulk || processing)}
      actions={
        <>
          {item === 'run' ? (
            active(context) ? (
              <Btn
                tip="取消本次执行"
                onClick={() => action('run.cancel', { id: context.id }, '已取消本次执行')}
              >
                <Square /> 取消执行
              </Btn>
            ) : context.status !== 'success' && !special ? (
              <Btn tip="使用当前来源重试" onClick={() => retry(context)}>
                <RotateCcw /> 重试
              </Btn>
            ) : null
          ) : (
            <>
              <Btn
                className="primary"
                tip={context.held ? '核对脚本执行结果' : '立即执行一次同步，不修改计划时间'}
                disabled={item === 'source' && !context.enabled}
                disabledReason="请先启用知识源"
                onClick={() => start(item, context)}
              >
                <Play /> {context.held ? '核对结果' : '立即执行'}
              </Btn>
              {!(item === 'source' && scope) && (
                <Btn tip="编辑配置" onClick={() => open(item, context, true)}>
                  <Pencil /> 编辑
                </Btn>
              )}
              <Btn
                className="icon"
                tip={
                  context.enabled
                    ? item === 'source'
                      ? '停用来源'
                      : '暂停计划'
                    : item === 'source'
                      ? '启用来源'
                      : '恢复计划'
                }
                onClick={() => toggle(item, context)}
              >
                {context.enabled ? <Pause /> : <Check />}
              </Btn>
              <Btn
                className="icon"
                tip={item === 'source' ? '移除知识源' : '删除定时任务'}
                onClick={() => remove(item, context)}
              >
                <Trash2 />
              </Btn>
            </>
          )}
        </>
      }
    >
      <div className="sync-body scroll">
        {feedback || (error && <p role="alert">{error}</p>)}
        {item === 'source' && (
          <>
            <Facts
              values={{
                类型: types[context.config.kind as Kind][0],
                同步: <SyncStatus label={context.enabled ? '已启用' : '已停用'} />,
                原始资料: context.documents + ' 份',
                索引内容:
                  context.config.kind === 'wiki' ? null : contentNames[context.config.content || 'docs'],
                计划数: context.plans,
                同路径文本:
                  context.config.kind === 'local'
                    ? context.config.trustTextPath
                      ? '大幅改写也沿用原件'
                      : '自动识别修订'
                    : null,
                分支: context.config.kind === 'git' ? context.config.branch : null,
                来源地址: context.config.location,
                已排除重叠范围: context.config.omitPaths?.join('、'),
              }}
            />
            <p>
              移除会停止跟踪并让资料退出检索，原件保留。5 分钟内可撤销。
              {context.config.kind === 'wiki' &&
                context.config.mode === 'delta' &&
                '托管资料进入回收站，保留 30 天。'}
            </p>
            <SourceName
              key={context.id}
              call={call}
              id={context.id}
              name={context.config.name}
              refresh={load}
            />
            <Preferences call={call} version={version} kind={context.config.kind} sourceId={context.id} />
            {context.config.kind !== 'wiki' &&
              context.config.content &&
              ['auto', 'code'].includes(context.config.content) && (
                <>
                  <CodeProgress
                    call={call}
                    epoch={version}
                    sourceId={context.id}
                    settings={onCodeSettings}
                    enabled={context.config.codeGraph !== false}
                  />
                  <div className="sync-cta">
                    <Btn
                      tip="按目录查看本页源文件"
                      aria-expanded={tree === context.id}
                      onClick={() => openTree(tree === context.id ? '' : context.id)}
                    >
                      <FolderOpen />
                      {tree === context.id ? '收起源码' : '浏览源码'}
                    </Btn>
                    <Btn tip="查看该来源的代码关系" onClick={() => onCodeGraph(context.id)}>
                      <GitBranch />
                      代码关系
                    </Btn>
                    <Btn
                      tip="在资料列表筛选该来源的源码"
                      onClick={() => onFiles(context.id, 'code', context.config.name)}
                    >
                      <FileCode2 />
                      全部代码
                    </Btn>
                  </div>
                  {tree === context.id && (
                    <CodeFiles call={call} sourceId={context.id} version={version} onOpen={onOpen} />
                  )}
                </>
              )}
            <div className="sync-cta">
              <Btn tip="查看提取质量、处理图片和补建图谱" onClick={() => setProcessing(context.id)}>
                <FileCode2 /> 提取与图片
              </Btn>
              <Btn
                tip="为此知识源新建计划"
                disabled={!context.enabled}
                disabledReason="请先启用知识源"
                onClick={() => add('schedule', { sourceId: context.id, sourceName: context.config.name })}
              >
                <Plus /> 新建任务
              </Btn>
            </div>
            <div className="sync-line">
              {Object.entries({
                blank: '未检测到文字',
                waiting: '待识别',
                queued: '排队中',
                running: '处理中',
                paused: '已暂停',
              }).map(([filter, label]) =>
                context[filter] > 0 ? (
                  <Btn
                    key={filter}
                    tip={'只看' + label + '的文件'}
                    onClick={() => setFiles({ ...initialFiles, filter })}
                  >
                    <SyncStatus label={label} count={context[filter]} />
                  </Btn>
                ) : null,
              )}
            </div>
            {(context.errors > 0 || context.waiting > 0) && (
              <div className="sync-retry">
                {context.errors > 0 && (
                  <Btn
                    tip="只看提取失败的文件"
                    onClick={() => setFiles({ ...initialFiles, filter: 'error' })}
                  >
                    <SyncStatus label="提取失败" count={context.errors} />
                  </Btn>
                )}
                <span>
                  同步并重试失败文件，待识别图片将使用本机 OCR。已有任务沿用原授权与进度，暂停的任务不会恢复。
                  {context.config.kind === 'wiki' &&
                    context.config.mode === 'delta' &&
                    '增量脚本仅处理本次返回的记录。'}
                </span>
                <Btn
                  tip="重新提取上次失败的文件"
                  disabled={!context.enabled}
                  disabledReason="请先启用知识源"
                  onClick={() =>
                    action(
                      'run.start',
                      { sourceId: context.id, expectedRevision: context.revision, retryErrors: true },
                      '同步与重新提取已加入队列',
                    )
                  }
                >
                  <RotateCcw /> 同步并重试
                </Btn>
              </div>
            )}
          </>
        )}
        {item === 'schedule' && (
          <Facts
            values={{
              来源: (
                <Btn tip="查看任务所属来源" onClick={() => open('source', { id: context.sourceId })}>
                  {context.sourceName}
                </Btn>
              ),
              状态: <SyncStatus label={context.enabled ? '已启用' : '已暂停'} />,
              频率: frequency(context.rule),
              时区: context.rule.timeZone,
              自动重试: context.rule.retries + ' 次',
              最近变更: datetime(context.updated),
              未来三次: context.next.length
                ? context.next.map((t: number) => datetime(t, context.rule.timeZone)).join(' · ')
                : '已暂停',
            }}
          />
        )}
        {item === 'run' && (
          <RunOverview
            row={context}
            exceptions={detail.overrides?.size || 0}
            retry={(link) => retry(context, link, detail.overrides)}
            setFiles={setFiles}
          />
        )}
        {item !== 'schedule' && (
          <SyncFiles
            onOpen={onOpen}
            call={call}
            row={context}
            overrides={detail.overrides}
            decide={(path, value) =>
              inspect((old) => {
                if (!old || old.row.id !== context.id) return old
                const overrides = new Map(old.overrides)
                if (!value) overrides.delete(path)
                else overrides.set(path, value === 'same')
                return { ...old, overrides }
              })
            }
            run={item === 'run'}
            revision={version}
            filters={detail.files || initialFiles}
            set={setFiles}
            onChange={load}
          />
        )}
        {item !== 'run' && (
          <section className="sync-recent">
            <div className="sync-line">
              <b>最近运行</b>
              <Btn
                tip="查看全部运行记录"
                onClick={() => history(item, { ...context, name: context.name || context.config.name })}
              >
                <History /> 全部记录
              </Btn>
            </div>
            {!detail.history?.length && <small>还没有运行记录</small>}
            {detail.history?.map((r) => (
              <Btn
                key={r.id}
                className="sync-small"
                tip={'查看运行 ' + datetime(r.created)}
                onClick={() => open('run', r)}
              >
                <span>{datetime(r.created)}</span>
                <span>{triggers[r.reason]}</span>
                <SyncStatus label={outcome(r)} />
                <span className={hasErrors(r) ? 'sync-error' : ''}>{runMessage(r)}</span>
                <ChevronRight />
              </Btn>
            ))}
          </section>
        )}
      </div>
    </Subpage>
  )
  function rowActions(r: Row) {
    if (run)
      return (
        <>
          {active(r) ? (
            <Btn
              className="icon"
              tip={'取消运行 ' + r.name}
              onClick={() => action('run.cancel', { id: r.id }, '已取消')}
            >
              <Square />
            </Btn>
          ) : (
            r.status !== 'success' &&
            !awaitingReview(r) && (
              <Btn className="icon" tip={'重试运行 ' + r.name} onClick={() => retry(r)}>
                <RotateCcw />
              </Btn>
            )
          )}
          <Btn className="icon" tip={'查看运行明细 ' + r.name} onClick={() => open('run', r)}>
            <ChevronRight />
          </Btn>
        </>
      )
    if (!schedule && r.reconnect != null)
      return (
        <Btn tip={'重新连接 ' + r.name} onClick={() => open(tab, r, true)}>
          重新连接
        </Btn>
      )
    return (
      <>
        <Btn
          className="icon"
          tip={'立即同步 ' + r.name}
          disabled={schedule ? !r.sourceEnabled : !r.enabled}
          disabledReason="知识源已停用，请先启用"
          onClick={() => start(tab, r)}
        >
          <Play />
        </Btn>
        <Btn
          className="icon"
          tip={
            (schedule ? (r.enabled ? '暂停计划 ' : '恢复计划 ') : r.enabled ? '停用来源 ' : '启用来源 ') +
            r.name
          }
          onClick={() => toggle(tab, r)}
        >
          {r.enabled ? <Pause /> : <Check />}
        </Btn>
        <Menu
          className="icon"
          align="end"
          tip={'更多操作 ' + r.name}
          items={[
            { label: '查看详情', icon: <Files />, action: () => void open(tab, r) },
            { label: '编辑配置', icon: <Pencil />, action: () => void open(tab, r, true) },
            ...(!schedule && r.enabled
              ? [
                  {
                    label: '新建定时任务',
                    icon: <CalendarClock />,
                    action: () => add('schedule', { sourceId: r.id, sourceName: r.name }),
                  },
                ]
              : []),
            { label: '查看运行记录', icon: <History />, action: () => history(tab, r) },
            ...(!schedule
              ? [{ label: '查看原始资料', icon: <Files />, action: () => onFiles(r.id, undefined, r.name) }]
              : []),
          ]}
        >
          <Ellipsis />
        </Menu>
      </>
    )
  }
  const update = () => {
    if (pending || global) reset()
    load()
  }
  const listError = error || (tab === 'source' && syncError)
  const noResults = !!(
    filters.query ||
    filters.kind ||
    filters.status ||
    filters.outcome ||
    filters.scheduleId
  )
  const sourceCount = global ? Math.max(0, (snapshot.current?.count || 0) - selected.length) : selected.length
  const syncLabel =
    global || selected.length
      ? '同步所选（' + sourceCount + '）'
      : noResults
        ? '同步筛选结果（' + (result.total || 0) + '）'
        : '同步全部'
  return (
    <div className="sync-root" ref={root}>
      {scope && !(prompt || form || bulk || processing) && (
        <nav className="sync-scope scroll" aria-label="当前知识源">
          <Btn tip="返回全部知识源" onClick={home}>
            <ChevronLeft />
            <span>全部知识源</span>
          </Btn>
          <strong data-tip={scope.config.name} tabIndex={0}>
            {scope.config.name}
          </strong>
          <Btn
            tip="查看来源概览"
            aria-current={item === 'source' ? 'page' : undefined}
            onClick={() => open('source', scope)}
          >
            <LayoutDashboard />
            <span>概览</span>
          </Btn>
          <Btn tip="查看已收录资料" onClick={() => onFiles(scope.id, undefined, scope.config.name)}>
            <Files />
            <span>已收录资料</span>
          </Btn>
          <Btn
            tip="查看定时任务"
            aria-current={schedule && item !== 'source' ? 'page' : undefined}
            onClick={() => navigate('schedule')}
          >
            <CalendarClock />
            <span>定时任务</span>
          </Btn>
          <Btn
            tip="查看运行记录"
            aria-current={run && item !== 'source' ? 'page' : undefined}
            onClick={() => navigate('run')}
          >
            <History />
            <span>运行记录</span>
          </Btn>
          <Btn tip="来源设置" onClick={() => open('source', scope, true)}>
            <Settings />
            <span>来源设置</span>
          </Btn>
        </nav>
      )}
      <div className="sync-main" hidden={!!(detail || form || prompt || bulk)}>
        <div className="sync-head">
          {!scope && tab !== 'source' && (
            <Btn tip="返回全部知识源" onClick={home}>
              <ChevronLeft />
              全部知识源
            </Btn>
          )}
          {tab !== 'source' && <b>{tabs[tab]}</b>}
          <span />
          {tab === 'source' && (!!result.total || global || !!selected.length) && (
            <Btn
              tip={syncLabel}
              disabled={busy || submitting || query !== filters.query || (global && !sourceCount)}
              disabledReason="请等待列表更新或选择来源"
              onClick={submitSources}
            >
              <RefreshCw />
              {syncLabel}
            </Btn>
          )}
          {tab === 'source' && !!result.total && (
            <Menu
              tip="知识源列表更多操作"
              className="icon"
              align="end"
              items={[
                { label: '跨来源管理定时任务', icon: <CalendarClock />, action: () => navigate('schedule') },
              ]}
            >
              <Ellipsis />
            </Menu>
          )}
          {!run && (!schedule || scope) && (!!result.items.length || noResults) && (
            <Btn className="primary" tip={schedule ? '新建定时任务' : '新增知识源'} onClick={() => add(tab)}>
              <Plus />
              <span>{schedule ? '新建任务' : '新增来源'}</span>
            </Btn>
          )}
        </div>
        {!run &&
          !schedule &&
          removed.value?.items
            ?.filter((r: Row) => r.removed + undoWindow > now)
            .map((r: Row) => (
              <div className="sync-line" key={r.id}>
                已停止跟踪「{r.name}」，5 分钟内可撤销。已撤销的权限不会恢复。
                {r.kind === 'wiki' && '脚本需重新授权。'}
                <Btn
                  tip={'撤销移除「' + r.name + '」'}
                  onClick={() =>
                    action('source.change', { id: r.id, removed: r.removed, action: 'undo' }, '已恢复知识源')
                  }
                >
                  撤销移除
                </Btn>
              </div>
            ))}
        {tab === 'source' && <Reconnect rows={result.items} call={call} refresh={load} />}
        {tab === 'source' && summary?.total > 0 && (
          <div className="sync-banner" role="status">
            <span>
              同步完成 {summary.completed} / {summary.total} · 跳过 {summary.skipped} 个来源
              {summary.reasons && '（' + summary.reasons + '）'}
              {summary.failed > 0 && ' · 失败或取消 ' + summary.failed + ' 个，见来源状态'}
            </span>
            <Btn className="icon" tip="收起本次同步结果" onClick={() => setBatchId('')}>
              <X />
            </Btn>
          </div>
        )}
        {filters.focus && (
          <div className="sync-back">
            <Btn tip="返回上一列表" onClick={restore}>
              <ChevronLeft />
              {filters.focus}
            </Btn>
          </div>
        )}
        <div className="sync-tools">
          {global || selected.length ? (
            <>
              <span>{selectedCount}</span>
              {!global && (result.nextCursor || pages.length > 0) && (
                <Btn
                  tip="扩展为所有页中符合筛选的记录"
                  onClick={selectAll}
                  disabled={submitting}
                  disabledReason="正在核对范围"
                >
                  全部匹配
                </Btn>
              )}
              {tab === 'source' ? (
                <small>脚本和已暂停来源需逐项勾选</small>
              ) : (
                <Menu
                  align="end"
                  tip="批量操作"
                  items={
                    schedule
                      ? [
                          { label: '批量暂停', icon: <Pause />, action: () => void batch('pause') },
                          { label: '批量恢复', icon: <Play />, action: () => void batch('resume') },
                        ]
                      : [{ label: '批量重试', icon: <RotateCcw />, action: () => void batch('retry') }]
                  }
                >
                  <Ellipsis />
                  操作
                </Menu>
              )}
              <Btn className="icon" tip="取消全部选择" onClick={reset}>
                <X />
              </Btn>
            </>
          ) : (
            <>
              <label className="sync-search">
                <Search />
                <Input
                  value={query}
                  aria-label={'搜索' + tabs[tab]}
                  placeholder={'搜索' + tabs[tab]}
                  onCompositionStart={() => compose(true)}
                  onCompositionEnd={() => compose(false)}
                  onChange={(e) => type(e.target.value)}
                />
              </label>
              {run && scope && (
                <PlanFilter
                  call={call}
                  sourceId={scope.id}
                  value={filters.scheduleId || ''}
                  name={filters.focus}
                  change={(v) => chooseFilter('scheduleId', v)}
                />
              )}
              {!scope && (
                <Select
                  label="筛选来源类型"
                  value={filters.kind}
                  options={{ '': '全部类型', local: '本地目录', wiki: '拉取脚本', git: 'Git 仓库' }}
                  change={(v) => chooseFilter('kind', v)}
                />
              )}
              <Select
                label="筛选状态"
                value={filters.status}
                options={
                  run
                    ? { '': '全部状态', ...statusFilters }
                    : { '': '全部状态', enabled: '已启用', paused: schedule ? '已暂停' : '已停用' }
                }
                change={(v) => chooseFilter('status', v)}
              />
              {!run && (
                <Select
                  label="筛选最近结果"
                  value={filters.outcome}
                  options={{ '': '最近结果', ...statusFilters }}
                  change={(v) => chooseFilter('outcome', v)}
                />
              )}
            </>
          )}
        </div>
        {feedback ||
          (listError ? (
            <div className="sync-banner" role="alert">
              <span>{listError}</span>
              <Btn tip="重新加载列表" onClick={update}>
                重新加载
              </Btn>
              {!error && (
                <Btn className="icon" tip="关闭同步提醒" onClick={() => setSyncError('')}>
                  <X />
                </Btn>
              )}
            </div>
          ) : (
            pending > 0 && (
              <Btn className="sync-banner" tip="刷新查看最新变更" onClick={update}>
                有 {pending} 条更新，刷新查看
              </Btn>
            )
          ))}
        <div className="sync-scroll scroll" ref={scroller} {...stable.events}>
          <table className={'sync-table sync-' + tab} aria-label={tabs[tab]} aria-busy={busy}>
            <thead>
              <tr>
                <th className="sync-mark">
                  <CheckBox
                    label="选择当前页"
                    checked={checked}
                    change={() => {
                      const next = new Set(selected)
                      for (const r of pageRows) {
                        if (checked) named.current.delete(r.id)
                        else if (!isSelected(r.id)) stamps.current.set(r.id, r.revision)
                        if (checked === global) next.add(r.id)
                        else next.delete(r.id)
                      }
                      select([...next])
                    }}
                  />
                </th>
                <th className="sync-title">{schedule ? '任务 / 来源' : run ? '来源 / 触发' : '名称'}</th>
                <th className="sync-rate">{schedule ? '频率' : run ? '耗时' : '资料'}</th>
                <th className="sync-when">{schedule ? '下次执行' : run ? '执行时间' : '上次成功'}</th>
                <th className="sync-result">{run ? '运行摘要' : '最近结果'}</th>

                <th className="sync-state">状态</th>
                <th className="sync-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {(run ? records : stable.rows).map((r: Row) => {
                const [, Icon] = types[r.kind as Kind]
                const state =
                  tab === 'source'
                    ? sourceState(r)
                    : run
                      ? outcome(r)
                      : !r.enabled
                        ? '已暂停'
                        : !r.sourceEnabled
                          ? '来源停用'
                          : active(r) || hasErrors(r) || awaitingReview(r)
                            ? outcome(r)
                            : '已启用'
                const retryable =
                  tab === 'source' &&
                  r.enabled &&
                  r.reconnect == null &&
                  (r.held || waiting(r) || hasErrors(r))
                const message = r.repeats
                  ? r.repeats + ' 次 · ' + runMessage(r)
                  : run && r.counts && r.status === 'success'
                    ? ['新增', '更新', '移除', '跳过']
                        .map((key) => key + ' ' + (r.counts[key] || 0))
                        .join(' · ') + (hasErrors(r) ? ' · ' + runMessage(r) : '')
                    : runMessage(r)
                const when = datetime(schedule ? r.nextAt : run ? r.started || r.created : r.lastSuccess)
                return (
                  <tr key={r.id} aria-selected={detail?.row.id === r.id || isSelected(r.id)}>
                    <td className="sync-mark">
                      <CheckBox
                        label={'选择 ' + r.name}
                        checked={isSelected(r.id)}
                        change={() => choose(r)}
                      />
                    </td>
                    <td className="sync-title">
                      <Btn tip={'查看' + tabs[tab] + '详情 ' + r.name} onClick={() => open(tab, r)}>
                        <Icon />
                        <span>
                          <strong>{r.name}</strong>
                          {tab === 'source' && (
                            <small className="sync-location" data-tip={r.location}>
                              {r.branch && r.branch + ' · '}
                              {r.location}
                            </small>
                          )}
                          {(run || schedule) && <small>{run ? triggers[r.reason] : r.sourceName}</small>}
                          <small className="sync-mobile" data-failed={hasErrors(r)}>
                            {tab === 'source'
                              ? r.documents + ' 份 · '
                              : run
                                ? triggers[r.reason] + ' · '
                                : ''}
                            {when} · {message}
                          </small>
                        </span>
                      </Btn>
                    </td>
                    <td className="sync-rate">
                      {schedule
                        ? frequency(r.rule)
                        : run
                          ? r.started && r.ended
                            ? (Math.max(0, r.ended - r.started) / 1000).toFixed(1) + ' 秒'
                            : '—'
                          : r.documents + ' 份'}
                    </td>
                    <td className="sync-when">{when}</td>
                    <td className="sync-result" data-failed={hasErrors(r)} data-tip={message} tabIndex={0}>
                      {message}
                    </td>

                    <td className="sync-state">
                      {retryable ? (
                        <Btn
                          className="sync-review-link"
                          tip={(r.held ? '核对脚本结果 ' : '重试同步 ') + r.name}
                          onClick={() => {
                            if (r.status === 'success')
                              void action(
                                'run.start',
                                { sourceId: r.id, expectedRevision: r.revision, retryErrors: true },
                                '同步并重试',
                              )
                            else void start('source', r)
                          }}
                        >
                          <RotateCcw />
                          {state}
                        </Btn>
                      ) : !run && state === '待确认' && r.runId ? (
                        <Btn
                          className="sync-review-link"
                          tip={'查看待确认差异 ' + r.name}
                          onClick={() => open('run', { id: r.runId })}
                        >
                          <SyncStatus label={state} />
                          <ChevronRight />
                        </Btn>
                      ) : (
                        <SyncStatus label={state} />
                      )}
                    </td>
                    <td className="sync-actions">{rowActions(r)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!result.items.length && !error && (
            <div className="sync-empty">
              {busy
                ? '正在加载…'
                : noResults
                  ? '没有匹配的内容'
                  : schedule
                    ? '还没有定时任务'
                    : run
                      ? '同步开始后，运行记录会出现在这里'
                      : '接入本地目录、拉取脚本或 Git 仓库'}
              {!busy && noResults && (
                <Btn tip="清除所有筛选条件" onClick={() => navigate(tab)}>
                  清除筛选
                </Btn>
              )}
              {!busy && !run && !noResults && (!schedule || scope) && (
                <Btn tip={schedule ? '新建定时任务' : '新增知识源'} onClick={() => add(tab)}>
                  <Plus />
                  {schedule ? '新建任务' : '新增知识源'}
                </Btn>
              )}
            </div>
          )}
        </div>
        <div className="sync-footer">
          <span>
            第 {pages.length + 1} 页 · {result.items.length} 条
          </span>
          <Select
            label="选择每页数量"
            value={String(limit)}
            options={{ 25: '25 条 / 页', 50: '50 条 / 页', 100: '100 条 / 页' }}
            change={(v) => {
              size(Number(v))
              first()
            }}
          />
          <Btn
            className="icon"
            tip="返回上一页"
            disabledReason="已是第一页"
            disabled={!pages.length || busy}
            onClick={() => {
              turn(pages.slice(0, -1))
              anchor.current = 0
              if (!global && tab !== 'source') reset()
            }}
          >
            <ChevronLeft />
          </Btn>
          <Btn
            className="icon"
            tip="查看下一页"
            disabledReason="没有下一页"
            disabled={!result.nextCursor || busy}
            onClick={() => {
              turn([...pages, result.nextCursor])
              anchor.current = 0
              if (!global && tab !== 'source') reset()
            }}
          >
            <ChevronRight />
          </Btn>
        </div>
      </div>
      {panel}
      {processing && (
        <Subpage
          title={'提取与图片 · ' + heading}
          className="sync-detail"
          close={() => {
            setProcessing(undefined)
            load()
            if (context) void open('source', context, false, true)
          }}
        >
          <div className="sync-body scroll">
            <Processing call={call} sourceId={processing} onOpen={onOpen} costs={onCosts} />
          </div>
        </Subpage>
      )}
      {form && editor && (form.view === 'source' ? <SourceForm {...editor} /> : <PlanForm {...editor} />)}
      {prompt && (
        <Subpage
          title={prompt.title}
          description={prompt.body}
          close={() => confirm(undefined)}
          className="sync-form"
        >
          <footer>
            <Btn tip="取消本次操作" onClick={() => confirm(undefined)}>
              取消
            </Btn>
            {prompt.skip && (
              <Btn
                className="primary"
                tip="已核对，跳过本次并恢复后续计划"
                onClick={() => {
                  confirm(undefined)
                  prompt.skip?.()
                }}
              >
                跳过本次，恢复后续计划
              </Btn>
            )}
            <Btn
              className={prompt.skip ? undefined : 'primary'}
              tip={prompt.ok}
              onClick={() => {
                confirm(undefined)
                void prompt.run()
              }}
            >
              {prompt.ok}
            </Btn>
          </footer>
        </Subpage>
      )}
      {bulk && (
        <Subpage
          title={bulk.done ? '批量操作结果' : '正在处理'}
          close={() => {
            if (bulk.done) progress(undefined)
            else stop.current = true
          }}
          className="sync-form"
        >
          <p>
            已处理 {bulk.offset} / {bulk.total} 条
          </p>
          {bulk.done ? (
            <>
              <div className="sync-summary">
                <SyncStatus label="成功" count={bulk.success} />
                <SyncStatus label="跳过" count={bulk.skipped} />
                <SyncStatus label="失败" count={bulk.failures.length} />
              </div>
              {bulk.failures.slice(0, 50).map((r: Row) => (
                <small key={r.id} className="sync-error">
                  {r.id} · {r.error}
                </small>
              ))}
            </>
          ) : (
            <Btn tip="停止后续批次，保留已处理结果" onClick={() => (stop.current = true)}>
              停止剩余操作
            </Btn>
          )}
        </Subpage>
      )}
    </div>
  )
}

export default function SourceManager(props: Props) {
  return <Manager key={props.libraryId} {...props} />
}
