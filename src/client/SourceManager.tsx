import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react'
import {
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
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
import { Btn, Input, Menu, Modal } from '../ui'

type Row = Record<string, any>
type Call = (op: string, input?: Row, signal?: AbortSignal) => Promise<any>
type Props = {
  libraryId: string
  libraryName: string
  call: Call
  pickDirectory: () => Promise<string | undefined>
  notify: (message: string) => void
  onFiles: (sourceId?: string) => void
}
const types = {
  local: ['本地目录', FolderOpen],
  wiki: ['Wiki 脚本', FileCode2],
  git: ['Git 仓库', GitBranch],
} as const
const statuses: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  failed: '失败',
  success: '成功',
  canceled: '已取消',
}
const triggers: Record<string, string> = {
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
function Picker({
  call,
  source = false,
  value,
  name,
  change,
}: {
  call: Call
  source?: boolean
  value: string
  name?: string
  change: (id: string) => void
}) {
  const [query, type] = useState('')
  const [page, show] = useState<Row>({ items: [] })
  const [error, report] = useState('')
  const title = source ? '所属知识源' : '目标分类'
  useEffect(() => {
    const ctrl = new AbortController()
    const timer = setTimeout(
      () => {
        call(
          source ? 'source.list' : 'folder.list',
          { query, limit: 50, ...(source ? { status: 'enabled' } : {}) },
          ctrl.signal,
        )
          .then((r) => {
            if (!ctrl.signal.aborted) {
              show(r)
              report('')
            }
          })
          .catch((e) => {
            if (!ctrl.signal.aborted) report(failure(e))
          })
      },
      query ? 200 : 0,
    )
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [call, source, query])
  const choices: Record<string, string> = { '': source ? '请选择来源' : '未分类' }
  if (value) choices[value] = name || '保留当前分类'
  for (const row of page.items) choices[row.id] = row.path || row.name
  return (
    <div className="sync-field">
      <span>{title}</span>
      <div className="sync-line">
        {(query || page.nextCursor) && (
          <Input
            aria-label={'搜索' + title}
            value={query}
            onChange={(e) => type(e.target.value)}
            placeholder="搜索…"
          />
        )}
        <Select label={title} options={choices} value={value} change={change} />
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

const baseConfig: Row = {
  name: '',
  kind: 'local',
  location: '',
  recursive: true,
  include: '',
  exclude: '',
  folderId: '',
  keep: false,
  maxMB: 10,
  timeout: 60,
  mode: 'full',
  credential: '',
  interpreter: 'node',
  cwd: '',
  branch: 'main',
  subdir: '',
  args: [],
}
const defaultRule: Row = {
  kind: 'interval',
  minutes: 60,
  cron: '0 9 * * 1-5',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  catchUp: true,
  retries: 2,
}
type EditorProps = {
  row: Row
  call: Call
  close: () => void
  done: (id: string, run?: boolean) => void
  pick: Props['pickDirectory']
}
function SourceForm({ row, call, close, done, pick }: EditorProps) {
  const [c, set] = useState<Row>(row.config || baseConfig)
  const [args, type] = useState((row.config?.args || []).join('\n'))
  const [authorized, authorize] = useState(false)
  const [check, review] = useState<Row>()
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const token = check?.token
  const script = c.kind === 'wiki',
    local = c.kind === 'local'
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
    if (key === 'kind') {
      set({ ...baseConfig, kind: value, name: c.name, folderId: c.folderId })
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
        readOnly={!!row.id && key === 'location'}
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
        const config = { ...c, args: args.trim() ? args.split('\n') : [] }
        review(
          await call('source.preview', { config, id: row.id, expectedRevision: row.revision }, handle.signal),
        )
      } else if (action === 'test') {
        const test = await call('source.test', { token, confirmed: authorized }, handle.signal)
        review({ ...check, test })
      } else {
        const result = await call(
          'source.save',
          { token, confirmed: authorized, enabled: row.enabled !== 0, requestId: uid() },
          handle.signal,
        )
        done(result.id, action === 'start')
      }
    } catch (e) {
      report(failure(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      className="sync-form"
      title={row.id ? '配置知识源' : '新增知识源'}
      description={
        row.id
          ? '更换根地址请新建来源。保存将停止该来源尚未结束的同步。'
          : '检查可访问范围后再保存。定时任务可在来源保存后单独添加。'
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
          {field(
            'name',
            '来源名称',
            local ? '例如，研究笔记' : script ? '例如，团队 Wiki' : '例如，开发规范',
          )}
          <div className="sync-line">
            {field(
              'location',
              local ? '目录或文件绝对路径' : script ? '脚本绝对路径' : '仓库地址',
              local ? '/path/to/docs' : script ? '/path/to/fetch.mjs' : 'HTTPS、SSH 或本机仓库路径',
            )}
            {local && !row.id && (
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
                  <Select
                    label="同步模式"
                    value={c.mode}
                    options={{ full: '全量快照', delta: '增量变更' }}
                    change={(v) => change('mode', v)}
                  />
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
                  {field('branch', '分支或引用')}
                  {field('subdir', '子目录', '留空读取整库')}
                </div>
              )}
              <div className="sync-pair">
                {field('include', '包含规则', '如 *.md,*.pdf')}
                {field('exclude', '排除规则', '如 drafts/**')}
              </div>
              <div className="sync-line">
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
                支持 Markdown、文本、PDF、Word 和 HTML。默认跳过隐藏文件、常见密钥、临时文件及符号链接。
              </p>
            </>
          )}
          {!local &&
            field(
              'credential',
              '凭据引用',
              script ? '例如 WIKI_TOKEN，留空不传令牌' : '仅用于 HTTPS 访问令牌',
            )}
          <div className="sync-pair">
            {field('maxMB', script ? '输出上限 (MiB)' : '单文件上限 (MiB)', '', true)}
            {!local && field('timeout', '超时 (秒)', '', true)}
            {local && <Picker call={call} value={c.folderId} change={(v) => change('folderId', v)} />}
          </div>
          {!local && <Picker call={call} value={c.folderId} change={(v) => change('folderId', v)} />}
          {check && (
            <div className="sync-preview" aria-live="polite" ref={summary}>
              <b>
                {script
                  ? '已核对脚本与解释器'
                  : '匹配 ' + check.count + ' 份资料，跳过 ' + check.skipped + ' 项'}
                {check.plans ? ' · 影响 ' + check.plans + ' 条计划' : ''}
              </b>
              {script && (
                <>
                  <small>SHA-256 · {check.scriptHash}</small>
                  <CheckBox
                    label="同意使用本机账号权限执行此脚本"
                    checked={authorized}
                    change={() => authorize(!authorized)}
                  >
                    我确认此脚本可信，允许使用本机账号权限执行。试运行也可能修改外部数据。
                  </CheckBox>
                  <Btn
                    tip="真实执行脚本并校验输出，不写入知识库"
                    disabled={!authorized}
                    onClick={() => run('test')}
                  >
                    <Play />
                    试运行脚本
                  </Btn>
                  {check.test && <p>校验通过，共 {check.test.count} 条记录</p>}
                </>
              )}
              {(check.test?.examples || check.examples || []).map((v: string, i: number) => (
                <small key={i}>{v}</small>
              ))}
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
            tip={script ? '仅检查脚本配置，不执行脚本' : '检查来源范围与可读资料'}
            onClick={() => run('preview')}
          >
            <Search />
            {busy ? '检查中…' : script ? '检查配置' : '检查来源'}
          </Btn>
        ) : (
          <>
            <Btn
              tip="保存来源，暂不执行同步"
              disabled={busy || (script && !authorized)}
              onClick={() => run('save')}
            >
              仅保存
            </Btn>
            {row.enabled !== 0 && (
              <Btn
                className="primary"
                tip="保存来源并立即同步"
                disabled={busy || (script && !authorized)}
                onClick={() => run('start')}
              >
                <RefreshCw />
                保存并同步
              </Btn>
            )}
          </>
        )}
      </footer>
    </Modal>
  )
}

function PlanForm({ row, call, close, done }: EditorProps) {
  const [rule, set] = useState<Row>(row.rule || defaultRule)
  const [sourceId, choose] = useState(row.sourceId || '')
  const [name, type] = useState(row.name || '')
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
    <Modal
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
          {row.id ? (
            <p>来源 · {row.sourceName}</p>
          ) : (
            <Picker call={call} source value={sourceId} name={row.sourceName} change={choose} />
          )}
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
            <Select
              label="网络错误自动重试次数"
              value={String(rule.retries)}
              options={{ 0: '不自动重试', 1: '重试 1 次', 2: '重试 2 次', 3: '重试 3 次' }}
              change={(v) => edit('retries', Number(v))}
            />
          </div>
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
          disabled={!preview.length || !name.trim() || !sourceId || busy}
          onClick={save}
        >
          <Check />
          保存
        </Btn>
      </footer>
    </Modal>
  )
}

type Target = { view: Tab; row: Row; history?: Row[] }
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
function Manager({ libraryId, libraryName, call: remote, pickDirectory, notify, onFiles }: Props) {
  const call: Call = useCallback(
    (op, input = {}, signal) => remote(op, { ...input, libraryId }, signal),
    [libraryId, remote],
  )
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [narrow, resize] = useState(false)
  const [tab, to] = useState<Tab>('source')
  const [filters, filter] = useState<Filters>(blank)
  const [query, type] = useState('')
  const [composing, compose] = useState(false)
  const [limit, size] = useState(50)
  const [pages, turn] = useState<string[]>([])
  const [version, refresh] = useState(0)
  const [result, show] = useState<Row>({ items: [] })
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [pending, updates] = useState(0)
  const [detail, inspect] = useState<Target>()
  const [form, edit] = useState<Target>()
  const [selected, select] = useState<string[]>([])
  const [global, all] = useState(false)
  const [prompt, confirm] = useState<{ title: string; body: string; ok: string; run: () => Promise<void> }>()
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
    const observer = new ResizeObserver(([item]) => resize(item.contentRect.width < 1120))
    observer.observe(root.current!)
    return () => {
      observer.disconnect()
      mounted.current = false
      stop.current = true
    }
  }, [])
  useEffect(() => {
    if (composing || query === filters.query) return
    const handle = setTimeout(() => {
      filter((old) => ({ ...old, query }))
      first()
    }, 200)
    return () => clearTimeout(handle)
  }, [query, filters.query, composing, first])
  useEffect(() => {
    const ctrl = new AbortController()
    wait(true)
    report('')
    call(tab + '.list', { ...filters, limit, cursor: pages.at(-1) }, ctrl.signal)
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
  }, [call, tab, filters, limit, pages, version])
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
          if (pages.length || global || selected.length || scroller.current?.scrollTop)
            updates(next.revision - result.revision)
          else load()
        } catch (e) {
          if (!ctrl.signal.aborted) report(failure(e))
        }
      },
      result.items.some(active) ? 1250 : 5000,
    )
    return () => {
      ctrl.abort()
      clearInterval(timer)
    }
  }, [call, result, pages, global, selected, busy, form, prompt, bulk, load])
  const isSelected = (id: string) => global !== selected.includes(id)
  const checked = result.items.length > 0 && result.items.every((r: Row) => isSelected(r.id))
  function choose(id: string) {
    select((v) => (v.includes(id) ? v.filter((n) => n !== id) : [...v, id]))
  }
  function navigate(view: Tab, extra: Partial<Filters> = {}) {
    request.current++
    if (extra.focus) back.current = { tab, filters, pages, detail, scroll: scroller.current?.scrollTop || 0 }
    else back.current = undefined
    if (tab !== view) show({ items: [] })
    anchor.current = 0
    to(view)
    type('')
    filter({ ...blank, ...extra })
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
    navigate('run', {
      ...(view === 'schedule' ? { scheduleId: row.id } : { sourceId: row.id }),
      focus: row.name,
    })
  }
  function dismiss() {
    request.current++
    inspect(undefined)
    requestAnimationFrame(() => focus.current?.focus({ preventScroll: true }))
  }
  async function open(view: Tab, row: Row, editing = false) {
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
      if (mounted.current && seq === request.current)
        (editing ? edit : inspect)({ view, row: current, history })
    } catch (e) {
      if (seq === request.current) {
        inspect(undefined)
        report(failure(e))
      }
    }
  }
  useEffect(() => {
    if (detail && result.revision) void open(detail.view, detail.row)
  }, [result.revision])
  function add(view: Tab, values: Row = {}) {
    edit({ view, row: values })
  }
  async function action(op: string, x: Row, note: string) {
    const key = op + JSON.stringify(x)
    if (buttons.current.has(key)) return
    buttons.current.add(key)
    try {
      const data = await call(op, { ...x, requestId: uid() })
      if (mounted.current) {
        notify(data?.merged ? '已合并到排队中的同步' : note)
        if (x.action === 'delete') inspect(undefined)
        reset()
        turn([])
        load()
      }
      return data
    } catch (e) {
      report(failure(e))
      notify(failure(e))
    } finally {
      buttons.current.delete(key)
    }
  }
  function start(view: Tab, r: Row) {
    return action(
      'run.start',
      { [view === 'source' ? 'sourceId' : 'scheduleId']: r.id, expectedRevision: r.revision },
      '同步已加入队列',
    )
  }
  function toggle(view: Tab, r: Row) {
    const change = view === 'schedule' ? (r.enabled ? 'pause' : 'resume') : r.enabled ? 'disable' : 'enable'
    const apply = async () => {
      await action(
        view + '.change',
        { id: r.id, expectedRevision: r.revision, action: change },
        r.enabled ? '已暂停' : '已启用',
      )
    }
    if (change === 'disable')
      confirm({
        title: '停用知识源',
        body: '停止该来源正在运行的同步，暂停触发其所有计划。已保存的内容保留。',
        ok: '停用',
        run: apply,
      })
    else void apply()
  }
  function remove(view: Tab, r: Row) {
    confirm({
      title: view === 'source' ? '移除知识源' : '删除定时任务',
      body:
        view === 'source'
          ? '将停止「' +
            r.config.name +
            '」的 ' +
            r.plans +
            ' 条计划，' +
            r.documents +
            ' 份资料退出当前检索。原始文件和已发布知识保留。'
          : '删除「' + r.name + '」后不再触发。进行中的运行和历史仍然保留。',
      ok: view === 'source' ? '确认移除' : '确认删除',
      run: async () => {
        await action(
          view + '.change',
          { id: r.id, expectedRevision: r.revision, action: 'delete', confirmed: true },
          '已移除',
        )
      },
    })
  }
  async function retry(row: Row, link?: boolean) {
    const current = await call('run.get', { id: row.id }).catch((e) => {
      report(failure(e))
    })
    if (!current) return
    const signature = current.diff?.confirmation?.signature
    if (signature && link === undefined) {
      void open('run', row)
      return
    }
    await action('run.retry', { id: row.id, signature, link }, '重试已加入队列')
  }
  async function batch(kind: string) {
    try {
      const ticket = await call(tab + '.freeze', {
        filters,
        action: kind,
        ...(global ? { except: selected } : { ids: selected }),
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
  function finish(id: string, runNow = false) {
    if (!mounted.current) return
    edit(undefined)
    inspect(undefined)
    if (form?.view === 'schedule') navigate('schedule')
    else navigate('source')
    if (runNow) void action('run.start', { sourceId: id }, '来源已保存，正在同步')
    else notify('已保存')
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
  const item = detail?.view
  const special = context?.diff?.confirmation
  const panel = context && item && (
    <div className="sync-detail">
      <div className="sync-cta">
        {item === 'run' ? (
          <>
            {active(context) ? (
              <Btn
                tip="取消本次执行"
                onClick={() => action('run.cancel', { id: context.id }, '已取消本次执行')}
              >
                <Square />
                取消执行
              </Btn>
            ) : (
              context.status !== 'success' &&
              !special && (
                <Btn tip="使用当前来源重试" onClick={() => retry(context)}>
                  <RotateCcw />
                  重试
                </Btn>
              )
            )}
          </>
        ) : (
          <>
            <Btn
              className="primary"
              tip="立即执行一次同步，不修改计划时间"
              disabled={!(item === 'source' ? context.enabled : true)}
              onClick={() => start(item, context)}
            >
              <Play />
              立即执行
            </Btn>
            <Btn tip="编辑配置" onClick={() => open(item, context, true)}>
              <Pencil />
              编辑
            </Btn>
            <Btn
              className="icon"
              tip={item === 'source' ? '移除来源，保留知识与历史' : '删除定时任务'}
              onClick={() => remove(item, context)}
            >
              <Trash2 />
            </Btn>
          </>
        )}
      </div>
      {item === 'source' && (
        <>
          <dl>
            <dt>类型</dt>
            <dd>{types[context.config.kind as Kind][0]}</dd>
            <dt>同步</dt>
            <dd>{context.enabled ? '已启用' : '已停用'}</dd>
            <dt>来源地址</dt>
            <dd>{context.config.location}</dd>
            {context.config.kind === 'git' && (
              <>
                <dt>分支</dt>
                <dd>{context.config.branch}</dd>
              </>
            )}
            <dt>原始资料</dt>
            <dd>{context.documents} 份</dd>
            <dt>计划数</dt>
            <dd>{context.plans}</dd>
          </dl>
          <div className="sync-line">
            <Btn tip="查看该来源的原始资料" onClick={() => onFiles(context.id)}>
              <Files />
              原始资料
            </Btn>
            <Btn
              tip="为此知识源新建计划"
              disabled={!context.enabled}
              onClick={() => add('schedule', { sourceId: context.id, sourceName: context.config.name })}
            >
              <Plus />
              新建任务
            </Btn>
          </div>
        </>
      )}
      {item === 'schedule' && (
        <>
          <dl>
            <dt>来源</dt>
            <dd>
              <Btn tip="查看任务所属来源" onClick={() => open('source', { id: context.sourceId })}>
                {context.sourceName}
              </Btn>
            </dd>
            <dt>状态</dt>
            <dd>{context.enabled ? '已启用' : '已暂停'}</dd>
            <dt>频率</dt>
            <dd>{frequency(context.rule)}</dd>
            <dt>时区</dt>
            <dd>{context.rule.timeZone}</dd>
            <dt>自动重试</dt>
            <dd>{context.rule.retries} 次</dd>
            <dt>最近变更</dt>
            <dd>{datetime(context.updated)}</dd>
            <dt>未来三次</dt>
            <dd>
              {context.next.length
                ? context.next.map((t: number) => <div key={t}>{datetime(t, context.rule.timeZone)}</div>)
                : '已暂停'}
            </dd>
          </dl>
        </>
      )}
      {item !== 'run' ? (
        <>
          <div className="sync-line">
            <b>最近运行</b>
            <Btn
              tip="查看全部运行记录"
              onClick={() => history(item, { ...context, name: context.name || context.config.name })}
            >
              <History />
              全部记录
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
              <span>{statuses[r.status]}</span>
              <ChevronRight />
            </Btn>
          ))}
        </>
      ) : (
        <>
          <dl>
            <dt>状态</dt>
            <dd>{statuses[context.status]}</dd>
            <dt>触发</dt>
            <dd>{triggers[context.reason]}</dd>
            <dt>阶段</dt>
            <dd>{context.phase || '等待同源任务完成'}</dd>
            <dt>提交</dt>
            <dd>{datetime(context.created)}</dd>
            <dt>开始</dt>
            <dd>{datetime(context.started)}</dd>
            <dt>结束</dt>
            <dd>{datetime(context.ended)}</dd>
            <dt>耗时</dt>
            <dd>
              {context.ended && context.started
                ? (Math.max(0, context.ended - context.started) / 1000).toFixed(2) + ' 秒'
                : '—'}
            </dd>
            <dt>尝试</dt>
            <dd>{context.attempt} 次</dd>
            <dt>运行编号</dt>
            <dd>{context.id}</dd>
          </dl>
          <div className="sync-preview">
            <b>{context.message || statuses[context.status]}</b>
            {context.diff && (
              <span>
                {Object.entries(context.diff.counts)
                  .map(([k, n]) => k + ' ' + n)
                  .join(' · ')}
              </span>
            )}
          </div>
          {special && (
            <div className="sync-preview">
              {special.reasons.map((r: string) => (
                <p key={r}>{r}</p>
              ))}
              <p>请核对差异。确认后将重新拉取，若内容变化需再次确认。</p>
              <Btn tip="确认差异，疑似换件按新资料导入" onClick={() => retry(context, false)}>
                <Check />
                {special.canLink ? '作为新资料' : '确认并同步'}
              </Btn>
              {special.canLink && (
                <Btn tip="确认是同一原件，沿用已有资料标识" onClick={() => retry(context, true)}>
                  沿用原件
                </Btn>
              )}
            </div>
          )}
          {context.diff?.examples?.length > 0 && (
            <>
              <b>变更明细 · 最多 100 项</b>
              {context.diff.examples.map((v: Row, i: number) => (
                <div key={i} className="sync-change">
                  <span>{v.kind}</span>
                  <span>
                    {v.from && v.from !== v.to ? v.from + ' → ' : ''}
                    {v.to}
                    {v.reason && <small>{v.reason}</small>}
                  </span>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </div>
  )
  const heading = item === 'run' ? '运行详情 · ' + context?.name : context?.name || context?.config?.name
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
            r.status !== 'success' && (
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
    return (
      <>
        <Btn
          className="icon"
          tip={'立即同步 ' + r.name}
          disabled={schedule ? !r.sourceEnabled : !r.enabled}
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
            ...(!schedule ? [{ label: '查看原始资料', icon: <Files />, action: () => onFiles(r.id) }] : []),
          ]}
        >
          <Ellipsis />
        </Menu>
      </>
    )
  }
  const update = () => {
    if (error || pending) first()
    load()
  }
  const noResults = !!(filters.query || filters.kind || filters.status || filters.outcome || filters.focus)
  return (
    <div className="sync-root" ref={root}>
      <div className="sync-main">
        <div className="sync-head">
          {(Object.keys(tabs) as Tab[]).map((t) => (
            <Btn
              key={t}
              tip={'查看' + tabs[t]}
              aria-current={t === tab ? 'page' : undefined}
              onClick={() => navigate(t)}
            >
              {tabs[t]}
            </Btn>
          ))}
          <span />
          <Btn className="icon" tip="查看原始资料" onClick={() => onFiles()}>
            <Files />
          </Btn>
          {!run && (
            <Btn className="primary" tip={schedule ? '新建定时任务' : '新增知识源'} onClick={() => add(tab)}>
              <Plus />
              <span>{schedule ? '新建任务' : '新增来源'}</span>
            </Btn>
          )}
        </div>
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
              {!global && result.nextCursor && (
                <Btn
                  tip="扩展为所有页中符合筛选的记录"
                  onClick={() => {
                    select([])
                    all(true)
                  }}
                >
                  全部匹配
                </Btn>
              )}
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
              <Select
                label="筛选来源类型"
                value={filters.kind}
                options={{ '': '全部类型', local: '本地目录', wiki: 'Wiki 脚本', git: 'Git 仓库' }}
                change={(v) => chooseFilter('kind', v)}
              />
              <Select
                label="筛选状态"
                value={filters.status}
                options={
                  run
                    ? { '': '全部状态', ...statuses }
                    : { '': '全部状态', enabled: '已启用', paused: schedule ? '已暂停' : '已停用' }
                }
                change={(v) => chooseFilter('status', v)}
              />
              {!run && (
                <Select
                  label="筛选最近结果"
                  value={filters.outcome}
                  options={{ '': '最近结果', ...statuses }}
                  change={(v) => chooseFilter('outcome', v)}
                />
              )}
            </>
          )}
          <Btn className="icon" tip="刷新当前列表" onClick={update}>
            <RefreshCw />
          </Btn>
        </div>
        {error ? (
          <div className="sync-banner" role="alert">
            <span>{error}</span>
            <Btn tip="重新加载列表" onClick={update}>
              重试
            </Btn>
          </div>
        ) : (
          pending > 0 && (
            <Btn className="sync-banner" tip="刷新查看最新变更" onClick={update}>
              有 {pending} 条更新，刷新查看
            </Btn>
          )
        )}
        <div className="sync-scroll scroll" ref={scroller}>
          <table className={'sync-table sync-' + tab} aria-label={tabs[tab]} aria-busy={busy}>
            <thead>
              <tr>
                {tab !== 'source' && (
                  <th className="sync-mark">
                    <CheckBox
                      label="选择当前页"
                      checked={checked}
                      change={() => {
                        const next = new Set(selected)
                        for (const r of result.items) {
                          if (checked === global) next.add(r.id)
                          else next.delete(r.id)
                        }
                        select([...next])
                      }}
                    />
                  </th>
                )}
                <th className="sync-title">{schedule ? '任务 / 来源' : run ? '来源 / 触发' : '名称'}</th>
                <th className="sync-rate">{schedule ? '频率' : run ? '耗时' : '类型'}</th>
                <th className="sync-when">{schedule ? '下次执行' : run ? '提交时间' : '最近同步'}</th>
                <th className="sync-result">{run ? '运行摘要' : '最近结果'}</th>
                {!schedule && !run && <th className="sync-num">计划</th>}
                <th className="sync-state">状态</th>
                <th className="sync-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((r: Row) => {
                const [kind, Icon] = types[r.kind as Kind]
                const state = run
                  ? statuses[r.status]
                  : !r.enabled
                    ? schedule
                      ? '已暂停'
                      : '已停用'
                    : schedule && !r.sourceEnabled
                      ? '来源停用'
                      : active(r) || r.status === 'failed'
                        ? statuses[r.status]
                        : '已启用'
                const message = r.message || statuses[r.status] || '未执行'
                const when = datetime(schedule ? r.nextAt : run ? r.created : r.ended)
                return (
                  <tr key={r.id} aria-selected={detail?.row.id === r.id || isSelected(r.id)}>
                    {tab !== 'source' && (
                      <td className="sync-mark">
                        <CheckBox
                          label={'选择 ' + r.name}
                          checked={isSelected(r.id)}
                          change={() => choose(r.id)}
                        />
                      </td>
                    )}
                    <td className="sync-title">
                      <Btn tip={'查看' + tabs[tab] + '详情 ' + r.name} onClick={() => open(tab, r)}>
                        <Icon />
                        <span>
                          <strong>{r.name}</strong>
                          {(run || schedule) && <small>{run ? triggers[r.reason] : r.sourceName}</small>}
                          <small className="sync-mobile">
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
                          : kind}
                    </td>
                    <td className="sync-when">{when}</td>
                    <td className="sync-result" data-failed={r.status === 'failed'}>
                      {message}
                    </td>
                    {tab === 'source' && <td className="sync-num">{r.plans}</td>}
                    <td className="sync-state" data-failed={r.status === 'failed'}>
                      {state}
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
                      : '接入本地目录、Wiki 脚本或 Git 仓库'}
              {!busy && noResults && (
                <Btn tip="清除所有筛选条件" onClick={() => navigate(tab)}>
                  清除筛选
                </Btn>
              )}
              {!busy && !run && !noResults && (
                <Btn tip={schedule ? '创建第一条定时任务' : '添加第一个知识源'} onClick={() => add(tab)}>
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
            disabled={!pages.length || busy}
            onClick={() => {
              turn(pages.slice(0, -1))
              anchor.current = 0
              if (!global) reset()
            }}
          >
            <ChevronLeft />
          </Btn>
          <Btn
            className="icon"
            tip="查看下一页"
            disabled={!result.nextCursor || busy}
            onClick={() => {
              turn([...pages, result.nextCursor])
              anchor.current = 0
              if (!global) reset()
            }}
          >
            <ChevronRight />
          </Btn>
        </div>
      </div>
      {panel &&
        (narrow ? (
          <Modal title={heading} close={dismiss} className="sync-form">
            {panel}
          </Modal>
        ) : (
          <div className="sync-aside scroll">
            <div className="sync-line">
              <b>{heading}</b>
              <Btn className="icon" tip="关闭详情" onClick={dismiss}>
                <X />
              </Btn>
            </div>
            {panel}
          </div>
        ))}
      {form && editor && (form.view === 'source' ? <SourceForm {...editor} /> : <PlanForm {...editor} />)}
      {prompt && (
        <Modal
          title={prompt.title}
          description={prompt.body}
          close={() => confirm(undefined)}
          className="sync-form"
        >
          <footer>
            <Btn tip="取消本次操作" onClick={() => confirm(undefined)}>
              取消
            </Btn>
            <Btn
              className="primary"
              tip={prompt.ok}
              onClick={() => {
                confirm(undefined)
                void prompt.run()
              }}
            >
              {prompt.ok}
            </Btn>
          </footer>
        </Modal>
      )}
      {bulk && (
        <Modal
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
              <p>
                成功 {bulk.success} · 跳过 {bulk.skipped} · 失败 {bulk.failures.length}
              </p>
              {bulk.failures.slice(0, 50).map((r: Row) => (
                <small key={r.id}>
                  {r.id} · {r.error}
                </small>
              ))}
            </>
          ) : (
            <Btn tip="停止后续批次，保留已处理结果" onClick={() => (stop.current = true)}>
              停止剩余操作
            </Btn>
          )}
        </Modal>
      )}
    </div>
  )
}

export default function SourceManager(props: Props) {
  return <Manager key={props.libraryId} {...props} />
}
