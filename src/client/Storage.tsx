import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  FolderOpen,
  HardDrive,
  Library,
  RefreshCw,
  RotateCcw,
} from 'lucide-react'
import { Btn, Input, Modal } from '../ui'
import { size, useData, type PanelProps, type Shared } from './common'

type Props = Pick<PanelProps, 'call' | 'pickDirectory'> &
  Pick<Shared, 'notify' | 'refresh' | 'epoch'> & {
    section?: 'plugin' | 'library'
    libraryId?: string
    openLibrary?: (id: string) => void
  }
type Scope = 'root' | 'cache' | 'library'
type Usage = {
  deleted: boolean
  id: string
  name: string
  path: string
  bytes: number
  custom: boolean
  offline: boolean
}
type Status = {
  revision: string
  home: string
  root: string
  cache: string
  backup: string
  custom: Partial<Record<Exclude<Scope, 'library'>, string>>
  libraries: Usage[]
  total: number
  logical: number
  releasable: number
  busy: boolean
  details: {
    library: string
    source: string
    path: string
    kind: string
    bytes: number
    logical: number
    releasable: number
  }[]
  sharedBytes: number
  cacheBytes: number
  backupBytes: number
  freeBytes: number
  issue?: string
}
type Preview = {
  from: string
  to: string
  files: number
  bytes: number
  affected: number
  freeBytes: number
  token: string
}
type Selection = { scope: Scope; reset: boolean; from: string; name?: string }

const fields = {
  root: { label: '全局数据目录', reset: '恢复默认数据目录', Icon: HardDrive },
  cache: { label: '缓存目录', reset: '恢复默认缓存目录', Icon: Database },
  library: { label: '本库目录', reset: '恢复本库跟随全局目录', Icon: Library },
}

function Migration({
  call,
  pickDirectory,
  libraryId,
  selection,
  revision,
  close,
  completed,
  reload,
}: Pick<Props, 'call' | 'pickDirectory' | 'libraryId'> & {
  selection: Selection
  revision?: string
  close: () => void
  completed: (warning?: string) => void
  reload: () => void
}) {
  const { scope, from, name } = selection
  const field = fields[scope]
  const [path, setPath] = useState('')
  const [plan, setPlan] = useState<Preview>()
  const [reset, setReset] = useState(selection.reset)
  const [error, fail] = useState('')
  const [stage, setStage] = useState<'pick' | 'preview' | 'move'>()
  const busy = useRef(false)
  const restoreStarted = useRef(false)
  const target = scope === 'library' ? { libraryId } : {}

  async function run(action: 'pick' | 'preview' | 'move') {
    if (busy.current) return
    busy.current = true
    setStage(action)
    fail('')
    try {
      if (action === 'pick') {
        const chosen = await pickDirectory()
        if (chosen) setPath(chosen)
        return
      }
      if (action === 'preview') {
        previousPath.current = path
        if (!revision) throw new Error('请刷新存储统计后重试。')
        if (!reset && !/^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(path))
          throw new Error('请填写完整的绝对目录，或使用文件夹按钮选择目录。')
        const result: Preview = await call('storage.preview', {
          scope,
          ...target,
          path: reset ? '' : path,
          revision,
        })
        if (!result.token) throw new Error('未能生成迁移预览。')
        setPlan(result)
        return
      }
      if (!plan) return
      const result = await call('storage.move', { token: plan.token, confirmed: true, ...target })
      if (!result?.ok) throw new Error('迁移未完成，请刷新后核对目录。')
      completed(result.warning)
    } catch (e) {
      const message = e instanceof Error ? e.message : '操作失败，请重试。'
      fail(action === 'pick' ? message + ' 也可以手动填写目录。' : message)
      if (action === 'move' || action === 'preview') {
        setPlan(undefined)
        if (action === 'move' && /预览已失效|资料已有变动|存储配置已变化/.test(message)) {
          try {
            const status = await call('storage.status', target)
            setPlan(
              await call('storage.preview', {
                scope,
                ...target,
                path: reset ? '' : path,
                revision: status.revision,
              }),
            )
            fail('已更新迁移预览，请重新核对。')
          } catch (err) {
            fail(err instanceof Error ? err.message : message)
          }
        }
        reload()
      }
    } finally {
      busy.current = false
      setStage(undefined)
    }
  }
  useEffect(() => {
    if (selection.reset && !restoreStarted.current) {
      restoreStarted.current = true
      void run('preview')
    }
  }, [])
  // A completed directory entry can be previewed without a separate click.
  // Leave the editable path in place until the user pauses or presses Enter.
  const previousPath = useRef('')
  useEffect(() => {
    if (stage || reset || plan || !path || !revision || previousPath.current === path) return
    const timer = setTimeout(() => {
      previousPath.current = path
      void run('preview')
    }, 800)
    return () => clearTimeout(timer)
  }, [path, stage, reset, plan, revision])
  function back() {
    previousPath.current = path
    if (busy.current) return
    setPlan(undefined)
    setReset(false)
    fail('')
  }
  const title = reset ? field.reset : '更改' + field.label
  return (
    <Modal
      title={plan ? '确认迁移' : title}
      className="k-move"
      close={() => {
        if (!busy.current) close()
      }}
      description={
        scope === 'library'
          ? '仅迁移「' + name + '」的库文件。共享数据库仍在全局数据目录。'
          : scope === 'root'
            ? '迁移共享数据库和所有跟随全局的目录，独立设置的目录保持原位。'
            : '迁移此配置下所有知识库的缓存文件。'
      }
    >
      <div className="k-move-paths">
        <span>当前位置</span>
        <code>{plan?.from || from}</code>
        {plan && (
          <>
            <span>目标目录</span>
            <code>{plan.to}</code>
          </>
        )}
      </div>
      {plan ? (
        <>
          <div className="k-move-stats">
            <span>
              文件 <strong>{plan.files.toLocaleString('zh-CN')} 个</strong>
            </span>
            <span>
              操作临时峰值约 <strong>{size(plan.bytes)}</strong>
            </span>
            <span>
              涉及 <strong>{plan.affected} 个库</strong>
            </span>
            <span>
              目标可用 <strong>{size(plan.freeBytes)}</strong>
            </span>
          </div>
          {plan.freeBytes >= 0 && plan.bytes > plan.freeBytes && (
            <p className="k-danger" role="alert">
              目标磁盘的可用空间可能不足。
            </p>
          )}
          <p className="k-hint">迁移成功后，文件将从原位置移出。请保持 DSH 运行，等待迁移完成。</p>
        </>
      ) : reset ? (
        <p className="k-hint">
          {stage === 'preview' ? '正在核对默认目录和可用空间…' : '恢复前请先核对目标目录。'}
        </p>
      ) : (
        <div>
          <label htmlFor="k-move-path">目标目录</label>
          <div className="k-inline">
            <Input
              id="k-move-path"
              aria-label="目标目录"
              autoFocus
              value={path}
              autoComplete="off"
              spellCheck={false}
              placeholder="输入绝对路径，或选择文件夹"
              readOnly={!!stage}
              onChange={(e) => {
                setPath(e.target.value)
                fail('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void run('preview')
                }
              }}
            />
            <Btn
              className="icon"
              tip="选择目标目录"
              disabled={!!stage}
              disabledReason="正在处理目录"
              onClick={() => void run('pick')}
            >
              <FolderOpen />
            </Btn>
          </div>
          <p className="k-hint">
            请选择空目录，或在已有父目录下填写新目录。不能使用符号链接、知识源目录或与其他存储目录相互嵌套。
          </p>
        </div>
      )}
      {error && (
        <p className="k-danger" role="alert">
          {error}
        </p>
      )}
      <footer>
        <Btn
          tip={plan ? '返回修改' : '取消迁移'}
          onClick={plan ? back : close}
          disabled={!!stage}
          disabledReason="正在处理目录"
        >
          {plan ? '返回修改' : '取消'}
        </Btn>
        {plan ? (
          <Btn
            key="confirm"
            className="primary"
            tip="确认迁移"
            disabled={!!stage}
            disabledReason="正在处理目录"
            onClick={() => void run('move')}
          >
            {stage === 'move' ? '迁移中…' : '确认迁移'}
          </Btn>
        ) : (
          <Btn
            key="preview"
            className="primary"
            tip="预览迁移"
            disabled={!!stage || !revision}
            disabledReason="正在读取目录信息"
            onClick={() => void run('preview')}
          >
            {stage === 'preview' ? '正在核对…' : '预览迁移'}
          </Btn>
        )}
      </footer>
    </Modal>
  )
}

function LibraryUsage({ libraries }: { libraries: Usage[] }) {
  const [expanded, toggle] = useState(false)
  const [page, setPage] = useState(0)
  const total = Math.ceil(libraries.length / 10)
  const current = Math.max(0, Math.min(page, total - 1))
  if (!libraries.length) return null
  return (
    <div className="k-usage">
      <Btn
        tip={expanded ? '收起各库空间占用' : '查看各库空间占用'}
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
      >
        <ChevronDown />
        各库空间占用 <span className="k-hint">{libraries.length}</span>
      </Btn>
      {expanded && (
        <>
          <div className="k-settings-list scroll" key={current}>
            {libraries.slice(current * 10, current * 10 + 10).map((item) => (
              <div key={item.id} className="k-usage-line">
                <span>
                  {item.name}
                  {item.deleted ? '（已移除）' : ''}
                </span>
                <span className={item.offline ? 'k-danger' : 'k-hint'}>
                  {item.offline ? '目录离线' : item.custom ? '独立目录' : '跟随全局'}
                </span>
                <span>{item.offline ? '—' : size(item.bytes)}</span>
                <code>{item.path}</code>
              </div>
            ))}
          </div>
          {total > 1 && (
            <div className="k-pager">
              <Btn
                className="icon"
                tip="查看上一页空间占用"
                disabled={!current}
                disabledReason="已是第一页"
                onClick={() => setPage(current - 1)}
              >
                <ChevronLeft />
              </Btn>
              <span>
                {current + 1} / {total}
              </span>
              <Btn
                className="icon"
                tip="查看下一页空间占用"
                disabled={current + 1 >= total}
                disabledReason="没有下一页"
                onClick={() => setPage(current + 1)}
              >
                <ChevronRight />
              </Btn>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Details({ status, call, reload }: { status: Status; call: Props['call']; reload: () => void }) {
  const [open, show] = useState(false)
  const [result, report] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, search] = useState('')
  const summary = new Map(
    ['资料原件', '正文与索引', '缓存', '回收站', '组件与模型', '其他'].map((label) => [label, 0]),
  )
  for (const row of status.details) {
    const label =
      row.kind === '托管回收站'
        ? '回收站'
        : row.kind === '原件与离线副本'
          ? '资料原件'
          : row.kind === '组件与模型'
            ? '组件与模型'
            : /正文|索引/.test(row.kind)
              ? '正文与索引'
              : /缓存|暂存/.test(row.kind)
                ? '缓存'
                : '其他'
    summary.set(label, summary.get(label)! + row.bytes)
  }
  const rows = status.details.filter((row) =>
    [row.kind, row.library, row.source, row.path]
      .join(' ')
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  )
  async function clean() {
    setBusy(true)
    try {
      const reply = await call('storage.clean', {})
      report('本次释放 ' + size(reply.released) + (reply.warning ? ' · ' + reply.warning : ''))
      reload()
    } catch (error) {
      report(error instanceof Error ? error.message : '清理失败，请重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="k-usage">
      <dl className="k-storage-summary">
        {[...summary].map(([label, bytes]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{size(bytes)}</dd>
          </div>
        ))}
      </dl>
      <div className="k-storage-label">
        <Btn tip={open ? '收起空间明细' : '查看空间明细'} aria-expanded={open} onClick={() => show(!open)}>
          <ChevronDown />
          空间明细
        </Btn>
        <span>可安全释放 {size(status.releasable)}</span>
        <Btn tip="清理无引用数据" onClick={clean} disabled={busy} disabledReason="正在处理存储操作">
          {busy ? '正在核对…' : '立即清理'}
        </Btn>
      </div>
      {result && (
        <p className="k-hint" role="status">
          {result}
        </p>
      )}
      {status.busy && <p className="k-hint">任务正在使用资料，结束后自动清理。</p>}
      {open && (
        <>
          <p className="k-hint">
            逻辑大小 {size(status.logical)}，实际占用 {size(status.total)}
            。按已分配磁盘块统计，共享文件只计一次。
          </p>
          <Input
            aria-label="筛选空间明细"
            placeholder="筛选库、来源、类型或路径"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <div className="k-settings-list scroll">
            {rows.map((r, i) => (
              <div key={i} className="k-usage-line">
                <span style={{ overflowWrap: 'anywhere' }}>
                  {r.kind}
                  {r.library ? ' · ' + r.library : ''}
                  {r.source ? ' · ' + r.source : ''}
                </span>
                <span className="k-hint">{size(r.logical)}</span>
                <strong>{size(r.bytes)}</strong>
                <code>
                  {r.path}
                  {r.releasable ? ' · 可释放 ' + size(r.releasable) : ''}
                </code>
              </div>
            ))}
            {!rows.length && <p className="k-hint">没有匹配的位置</p>}
          </div>
          <p className="k-hint">
            每行依次为逻辑大小、实际占用。操作临时峰值按迁移或导出预览核对，目录迁移需额外容纳一份所选文件。
          </p>
          <p className="k-hint">
            保留当前资料、手动回退、任务进度和 30
            天内的托管回收站。归属不明、旧版备份、用户导出和外部原件不清理。
          </p>
        </>
      )}
    </section>
  )
}

export function Storage(props: Props) {
  const { call, epoch, libraryId, notify, refresh } = props
  const [locations, reveal] = useState(false)
  const [selection, select] = useState<Selection>()
  const [warning, warn] = useState('')
  const [attempt, increment] = useState(0)
  const reload = () => increment((x) => x + 1)
  const { value, error } = useData(call, 'storage.status', libraryId ? { libraryId } : {}, epoch + attempt)
  const last = useRef<Status | undefined>(undefined)
  if (value) last.current = value
  const status = last.current
  const current = status?.libraries.find((l) => l.id === libraryId)

  function directory(scope: Scope, path: string, bytes: number, custom: boolean, offline = false) {
    const field = fields[scope]
    const open = (reset: boolean) =>
      select({ scope, reset, from: path, name: scope === 'library' ? current?.name : undefined })
    return (
      <div className="k-storage-line" data-storage-scope={scope}>
        <field.Icon aria-hidden />
        <div>
          <div className="k-storage-label">
            <strong>{field.label}</strong>
            <span className="k-hint">{custom ? '独立目录' : scope === 'root' ? '默认目录' : '跟随全局'}</span>
            {offline ? (
              <span className="k-danger">目录离线</span>
            ) : (
              <span>
                {scope === 'root' ? '共享数据 ' : ''}
                {size(bytes)}
              </span>
            )}
          </div>
          <code>{path}</code>
        </div>
        <div className="k-inline">
          {custom && (
            <Btn
              tip={field.reset}
              className="icon"
              disabled={offline}
              disabledReason="请先连接原磁盘"
              onClick={() => open(true)}
            >
              <RotateCcw />
            </Btn>
          )}
          <Btn
            tip={'更改' + field.label}
            disabled={offline}
            disabledReason="请先连接原磁盘"
            onClick={() => open(false)}
          >
            更改
          </Btn>
        </div>
      </div>
    )
  }

  return (
    <div className="k-storage">
      <div className="k-storage-total">
        <div>
          <span>{props.section === 'library' ? '本库目录占用' : '已用空间'}</span>
          <strong>
            {status ? size(props.section === 'library' ? (current?.bytes ?? 0) : status.total) : '—'}
          </strong>
          {status && <span className="k-hint">全局目录所在磁盘可用 {size(status.freeBytes)}</span>}
        </div>
        <Btn tip="刷新存储统计" className="icon" onClick={reload}>
          <RefreshCw />
        </Btn>
      </div>
      {error && (
        <p className="k-danger" role="alert">
          {error}
        </p>
      )}
      {!status && !error && (
        <p className="k-hint" role="status">
          正在统计文件大小…
        </p>
      )}
      {warning && !status?.issue?.includes(warning) && (
        <p className="k-danger" role="alert">
          {warning}
        </p>
      )}
      {status && (
        <>
          {status.issue && (
            <p role="alert" className="k-danger">
              {status.issue}
            </p>
          )}
          {props.section !== 'plugin' && <Transfer {...props} />}
          {props.section !== 'library' && (
            <>
              <Details status={status} call={call} reload={reload} />
              <Btn
                tip={locations ? '收起存储位置' : '查看存储位置与移动目录'}
                aria-expanded={locations}
                onClick={() => reveal(!locations)}
              >
                <ChevronDown />
                存储位置与移动目录
              </Btn>
              {locations && (
                <>
                  <section>
                    <h3>全局存储</h3>
                    {directory('root', status.root, status.sharedBytes, !!status.custom.root)}
                    {directory('cache', status.cache, status.cacheBytes, !!status.custom.cache)}
                    <p className="k-hint">
                      全局数据目录存放共享 SQLite 数据库。新库和缓存默认跟随它迁移。旧版备份留在原位置。
                    </p>
                  </section>
                  {current && (
                    <section>
                      <h3>当前库 · {current.name}</h3>
                      {directory('library', current.path, current.bytes, current.custom, current.offline)}
                      {current.offline ? (
                        <p role="alert" className="k-danger">
                          请重新连接原磁盘。此库暂时离线，其他在线库仍可使用。
                        </p>
                      ) : (
                        <p className="k-hint">库目录存放 Markdown、提取文本、托管原件及本地全文索引。</p>
                      )}
                    </section>
                  )}
                </>
              )}
              <LibraryUsage libraries={status.libraries} />
              <p className="k-hint">
                请等待运行中的任务结束后再迁移。外部 XERJ 索引由对应服务管理，不计入本地占用。
              </p>
              {status.home !== status.root && (
                <p className="k-hint">
                  配置、连接文件和锁仍保留在默认目录 <code>{status.home}</code>
                </p>
              )}
            </>
          )}
        </>
      )}
      {selection && (
        <Migration
          {...props}
          selection={selection}
          revision={status?.revision}
          close={() => select(undefined)}
          reload={reload}
          completed={(message) => {
            select(undefined)
            warn(message || '')
            refresh()
            notify(message || '存储目录已更新')
          }}
        />
      )}
    </div>
  )
}
function Transfer({ call, pickDirectory, libraryId, openLibrary, refresh }: Props) {
  const [imported, showLibraries] = useState<{ id: string; name: string }[]>([])
  const [checked, inspect] = useState<{
    stamp: string
    available: number
    reserve: number
    libraries: { id: string; name: string; bytes: number; documents: number; sources: string[] }[]
  }>()
  const [selected, choose] = useState('')
  const included = checked?.libraries.filter((l) => !selected || selected === l.id) || []
  const requested = included.reduce((n, l) => n + l.bytes, checked?.reserve || 0)
  const insufficient = !!checked && requested >= checked.available
  const [files, offer] = useState<string[]>([])
  const [mode, setMode] = useState('')
  const [attempt, reload] = useState(0)
  const directories = useData(call, 'transfer.directories', {}, attempt)
  const [draft, setPath] = useState<string>()
  const path = draft ?? directories.value?.[mode] ?? ''
  const [all, setAll] = useState(!libraryId)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [result, report] = useState('')
  const scope = { libraryId, all }
  const { value: plan, error: previewError } = useData(
    call,
    mode === 'export' ? 'transfer.estimate' : '',
    { ...scope, path, query: path },
    attempt,
  )
  function start(next: string) {
    setMode(next)
    inspect(undefined)
    choose('')
    offer([])
    fail('')
    setPath(undefined)
    report('')
    showLibraries([])
    setAll(!libraryId)
  }
  async function run(action: string) {
    setBusy(true)
    fail('')
    try {
      if (action === 'forget') {
        setPath('')
        offer([])
        await call('transfer.directories', { reset: mode })
        reload((n) => n + 1)
        return
      }
      if (action === 'pick') {
        const dir = await pickDirectory()
        if (dir) setPath(dir)
        return
      }
      if (action === 'find' || action === 'browse') {
        const dir = action === 'find' ? path : await pickDirectory()
        if (!dir) return
        const names: string[] = await call('transfer.list', { path: dir })
        setPath(dir)
        offer(names)
        if (!names.length) fail('所选目录没有 .dshkb 文件。')
        if (names.length === 1) {
          setPath(names[0])
          inspect(await call('transfer.check', { path: names[0] }))
        }
        return
      }
      if (action === 'check') {
        inspect(await call('transfer.check', { path }))
        return
      }
      if (action === 'import') {
        const reply: { id: string; name: string; sources: string[] }[] = await call('transfer.import', {
          path,
          stamp: checked?.stamp,
          selected,
          confirmed: true,
        })
        reload((n) => n + 1)
        showLibraries(reply)
        refresh()
        const sources = reply.flatMap((r) => r.sources)
        report(
          '已导入 ' +
            reply.map((r) => r.name).join('、') +
            '。' +
            (sources.length
              ? '待连接 ' +
                sources.length +
                ' 个来源（' +
                sources.slice(0, 8).join('、') +
                '）。请在知识源中重新检查后同步。'
              : ''),
        )
        setMode('')
        return
      }
      const value = await call('transfer.export', { ...scope, path, stamp: plan.stamp })
      reload((n) => n + 1)
      report('已导出至 ' + value.path)
      setMode('')
    } catch (e) {
      if (action === 'export') reload((n) => n + 1)
      if (action === 'import') {
        inspect(undefined)
        try {
          const fresh = await call('transfer.check', { path })
          if (selected && !fresh.libraries.some((l: { id: string }) => l.id === selected)) choose('')
          inspect(fresh)
        } catch {
          choose('')
        }
      }
      fail(e instanceof Error ? e.message : '操作未完成，请重试。')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (mode !== 'import' || busy || checked || error || !draft?.endsWith('.dshkb')) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      call('transfer.check', { path: draft }, controller.signal).then(
        (value) => {
          if (!controller.signal.aborted) inspect(value)
        },
        (err) => {
          if (!controller.signal.aborted) fail(err.message)
        },
      )
    }, 800)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [mode, draft, busy, checked, error, call])
  const resetDirectory = directories.value?.[mode] && (
    <Btn
      className="icon"
      tip={'恢复自动选择' + (mode === 'export' ? '导出' : '导入') + '目录'}
      disabled={busy}
      disabledReason="正在处理迁移文件"
      onClick={() => run('forget')}
    >
      <RotateCcw />
    </Btn>
  )
  return (
    <section>
      <h3>导入与导出</h3>
      <div className="k-inline">
        <Btn tip="导入知识库" onClick={() => start('import')}>
          导入知识库
        </Btn>
        {libraryId && (
          <Btn tip="导出知识库" onClick={() => start('export')}>
            导出知识库
          </Btn>
        )}
      </div>
      {result && (
        <p role="status" style={{ overflowWrap: 'anywhere' }}>
          {result}
        </p>
      )}
      {openLibrary && imported.length > 0 && (
        <div className="k-settings-list scroll">
          {imported.map((l) => (
            <Btn key={l.id} tip={'打开导入的知识库 ' + l.name} onClick={() => openLibrary(l.id)}>
              打开「{l.name}」
            </Btn>
          ))}
        </div>
      )}
      {mode === 'import' && (
        <Modal
          title="导入知识库"
          close={() => {
            if (!busy) setMode('')
          }}
          className="k-move"
          description="仅导入可信文件。同名库会另建副本。来源需要重连，脚本、模型和会话权限需重新确认。"
        >
          {checked ? (
            <>
              <p>
                文件校验通过 · 导入预计需 {size(requested)} · 可用 {size(checked.available)}
              </p>
              {insufficient && (
                <p className="k-danger" role="alert">
                  可用空间不足。
                  {checked.libraries.length > 1
                    ? '请选择较小的库，或释放空间后重新检查。'
                    : '请释放空间后重新检查。'}
                </p>
              )}
              {checked.libraries.length > 1 && (
                <label>
                  选择导入范围
                  <select
                    aria-label="选择导入范围"
                    disabled={busy}
                    value={selected}
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="">全部知识库</option>
                    {checked.libraries.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="k-settings-list scroll">
                {included.map((l) => (
                  <p key={l.id}>
                    {l.name} · {l.documents} 份资料 · {l.sources.length} 个来源待连接
                  </p>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="k-inline">
                <Input
                  aria-label="迁移文件路径"
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value)
                    fail('')
                  }}
                  placeholder="填写 .dshkb 路径或选择所在文件夹"
                  readOnly={busy}
                />
                {resetDirectory}
                <Btn
                  className="icon"
                  tip="选择迁移文件所在目录"
                  disabled={busy}
                  disabledReason="正在处理存储操作"
                  onClick={() => run('browse')}
                >
                  <FolderOpen />
                </Btn>
              </div>
              {files.length > 1 && (
                <select
                  aria-label="选择迁移文件"
                  data-tip="选择要导入的迁移文件"
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value)
                    fail('')
                  }}
                >
                  <option value="">选择迁移文件</option>
                  {files.map((file) => (
                    <option key={file} value={file}>
                      {file.split(/[\\/]/).pop()}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
          {error && (
            <p className="k-danger" role="alert">
              {error}
            </p>
          )}
          <footer>
            {checked && (
              <Btn
                tip="重新选择迁移文件"
                disabled={busy}
                disabledReason="正在处理存储操作"
                onClick={() => start('import')}
              >
                重新选择
              </Btn>
            )}
            <Btn
              tip={checked ? '确认导入' : '检查迁移文件'}
              className="primary"
              disabled={busy || !path || insufficient}
              disabledReason={busy ? '正在检查或导入资料' : !path ? '请选择迁移文件' : '可用空间不足'}
              onClick={() => run(checked ? 'import' : path.endsWith('.dshkb') ? 'check' : 'find')}
            >
              {busy ? '正在处理…' : checked ? '确认导入' : '检查迁移文件'}
            </Btn>
          </footer>
        </Modal>
      )}
      {mode === 'export' && (
        <Modal
          title="导出知识库"
          close={() => {
            if (!busy) setMode('')
          }}
          className="k-move"
          description="文件含原文和敏感资料，未加密。每次生成独立文件，请妥善保管。"
        >
          <label>
            <input type="checkbox" disabled={busy} checked={all} onChange={(e) => setAll(e.target.checked)} />
            导出全部知识库
          </label>
          <p>包含配置、人工整理和托管资料。回收站、历史版本、授权和索引不随包。</p>
          {plan && (
            <>
              <p>
                {plan.libraries} 个库 · 预计 {size(plan.bytes)} · 写入时需临时空间 {size(plan.bytes)}
              </p>
              {plan.available != null && <p>目标可用 {size(plan.available)}</p>}
              {plan.dependencies.length > 0 && (
                <p className="k-hint">
                  需重连 {plan.dependencies.length} 个来源（{plan.dependencies.slice(0, 6).join('、')}
                  ）。外部原件丢失后无法从迁移文件找回。脚本参数需重新填写。
                </p>
              )}
            </>
          )}
          <div className="k-inline">
            <Input
              aria-label="导出目录"
              value={path}
              onChange={(e) => {
                setPath(e.target.value)
                fail('')
              }}
              placeholder="选择或填写导出目录"
              readOnly={busy}
            />
            {resetDirectory}
            <Btn
              className="icon"
              tip="选择导出目录"
              disabled={busy}
              disabledReason="正在处理存储操作"
              onClick={() => run('pick')}
            >
              <FolderOpen />
            </Btn>
          </div>
          {(error || previewError) && (
            <p className="k-danger" role="alert">
              {error || previewError}
            </p>
          )}
          <footer>
            <Btn
              tip="生成迁移文件"
              className="primary"
              disabled={busy || !path || !plan}
              disabledReason={busy ? '正在生成迁移文件' : !path ? '请选择导出目录' : '请先核对导出范围'}
              onClick={() => run('export')}
            >
              {busy ? '正在处理…' : '生成迁移文件'}
            </Btn>
          </footer>
        </Modal>
      )}
    </section>
  )
}
