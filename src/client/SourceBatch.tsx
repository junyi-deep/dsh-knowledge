import { useEffect, useState, useRef } from 'react'
import { FolderOpen, Plus, RefreshCw, Undo2, X } from 'lucide-react'
import { Btn, Input } from '../ui'
import { type PanelProps, type Row, Save, Paged } from './common'

type Props = Pick<PanelProps, 'call' | 'pickDirectory'> & {
  libraryId?: string
  hasDraft: (active: boolean) => void
  pendingChanged?: () => void
  ensure: () => Promise<string>
  changed?: () => void
  open: (id: string) => Promise<void>
}
type Entry = {
  key: string
  input: { location: string; commits: boolean; branch: string; subdir: string }
  state: 'paused' | 'checking' | 'decision' | 'failed' | 'saved' | 'undone' | 'existing'
  stage?: string
  docsOnly?: boolean
  check?: Row
  result?: Row
  error?: string
}
export function SourceBatch({
  call,
  libraryId,
  pickDirectory,
  ensure,
  changed,
  pendingChanged,
  hasDraft,
  open,
}: Props) {
  const [draft, type] = useState('')
  const [commits, track] = useState(false)
  const [branch, setBranch] = useState('')
  const [subdir, setSubdir] = useState('')
  const [items, update] = useState<Entry[]>([])
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [progress, completed] = useState('')
  const stop = useRef(false)
  const pause = useRef<(() => void) | undefined>(undefined)
  const [stopping, setStopping] = useState(false)
  const active = useRef(false)
  const known = useRef(new Set<string>())
  useEffect(
    () => hasDraft(!!(items.length || draft || branch || subdir || commits)),
    [hasDraft, items.length, draft, branch, subdir, commits],
  )
  useEffect(() => {
    const c = new AbortController()
    const recover = (online = false) =>
      void call('intake.failures', { libraryId }, c.signal).then(
        ({ items }) => {
          if (c.signal.aborted) return
          if (online) {
            const offline: Entry[] = items.filter(
              (entry: Row) => entry.stage === 'offline' && known.current.has(entry.key),
            )
            if (offline.length) void run(() => process(offline))
            return
          }
          const pending: Entry[] = items
            .filter((entry: Row) => !known.current.has(entry.key))
            .map((entry: Row) => ({
              ...entry,
              state: entry.stage === 'failed' ? 'failed' : entry.stage === 'paused' ? 'paused' : 'checking',
            }))
          if (!pending.length) return
          for (const entry of pending) known.current.add(entry.key)
          update((current) => [...pending, ...current])
          const resume = pending.filter((entry) => entry.state === 'checking')
          if (resume.length) void run(() => process(resume))
        },
        (e) => {
          if (!c.signal.aborted) report(e.message)
        },
      )
    recover()
    const online = () => recover(true)
    window.addEventListener('online', online, { signal: c.signal })
    return () => c.abort()
  }, [call, libraryId])
  function set(entry: Entry) {
    update((old) => old.map((x) => (x.key === entry.key ? entry : x)))
  }
  async function process(list: Entry[], docsOnly?: boolean) {
    const libraryId = await ensure()
    const entries = (rows: Entry[]) => rows.map(({ key, input }) => ({ key, input }))
    const staged = await call('source.stage', { libraryId, entries: entries(list) })
    pendingChanged?.()
    let added = 0,
      existing = 0
    // Persist the unstarted tail immediately, even if Git is still waiting
    // on the current item. Restart must respect an acknowledged stop.
    let paused: Promise<void> | undefined
    async function pauseTail(start: number) {
      const rest = list.slice(start)
      if (!rest.length) return
      await call('source.stage', { libraryId, entries: entries(rest), paused: true })
      const keys = new Set(rest.map((r) => r.key))
      update((rows) => rows.map((r) => (keys.has(r.key) ? { ...r, state: 'paused' } : r)))
      completed('已停止后续 ' + rest.length + ' 项，当前项仍在检查。')
    }
    for (const [index, entry] of list.entries()) {
      if (stop.current) {
        const rest = list.slice(index)
        await (paused ?? pauseTail(index))
        completed(
          '已检查 ' +
            index +
            ' 项 · 新增 ' +
            added +
            ' 项 · 已有 ' +
            existing +
            ' 项 · 已停止 ' +
            rest.length +
            ' 项',
        )
        return
      }
      completed('正在检查 ' + (index + 1) + ' / ' + list.length)
      if (staged[index].error) {
        set({ ...entry, state: 'failed', error: staged[index].error })
        continue
      }
      pause.current = () => {
        paused ??= pauseTail(index + 1)
        void paused.catch((e) => report(e.message))
      }
      const choice = docsOnly ?? entry.docsOnly
      set({ ...entry, state: 'checking' })
      try {
        const result = await call('source.intake', {
          libraryId,
          intake: entry.input,
          entryId: entry.key,
          reconnecting: entry.stage === 'offline',
          review: choice === undefined ? undefined : entry.check?.review,
          codeConfirmed: choice === false,
          documentsOnly: choice === true,
        })
        if (entry.state === 'failed') pendingChanged?.()
        if (result.existing) {
          existing++
          set({ ...entry, state: 'existing', result: result.existing })
          continue
        }
        if (result.review) {
          set({ ...entry, state: 'decision', check: result })
          continue
        }
        added++
        set({ ...entry, state: 'saved', result })
        changed?.()
      } catch (e: any) {
        set({ ...entry, state: 'failed', docsOnly: choice, error: e.message })
        pendingChanged?.()
      }
    }
    completed(
      list.length > 1
        ? '已检查 ' + list.length + ' 项 · 新增 ' + added + ' 项 · 已有 ' + existing + ' 项'
        : '',
    )
    pendingChanged?.()
  }
  async function run(action: () => Promise<void>) {
    if (active.current) return
    active.current = true
    stop.current = false
    wait(true)
    report('')
    try {
      await action()
    } catch (e: any) {
      report(e.message)
    } finally {
      active.current = false
      pause.current = undefined
      setStopping(false)
      wait(false)
    }
  }
  function add(choose = false) {
    return run(async () => {
      const location = choose ? await pickDirectory() : draft
      if (!location) return
      const lines = choose
        ? [location]
        : location
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
      const entries: Entry[] = lines.map((location) => ({
        key: crypto.randomUUID(),
        input: choose
          ? { location, commits: false, branch: '', subdir: '' }
          : { location, commits, branch, subdir },
        state: 'checking',
      }))
      if (!entries.length) return
      await ensure()
      for (const entry of entries) known.current.add(entry.key)
      update((old) => [...old, ...entries])
      if (!choose) type('')
      await process(entries)
    })
  }
  async function undo(item: Entry) {
    const reply = await call('source.change', {
      libraryId: await ensure(),
      id: item.result!.id,
      expectedRevision: item.result!.revision,
      action: 'delete',
      confirmed: true,
      requestId: crypto.randomUUID(),
    })
    if (reply.removal) throw Error('来源授权已变化，请在知识源详情核对后移除。')
    set({ ...item, state: 'undone' })
    changed?.()
  }
  const paused = items.filter((x) => x.state === 'paused')
  const failed = items.filter((x) => x.state === 'failed')
  const groups = new Map<string, Entry[]>()
  for (const item of items) {
    if (item.state !== 'decision') continue
    const { content, notice, scale, overlaps } = item.check!
    const key = JSON.stringify([!!content.code, notice, scale, overlaps])
    const group = groups.get(key) ?? []
    group.push(item)
    groups.set(key, group)
  }
  return (
    <section className="k-source-batch" aria-label="跟随来源更新">
      <label>
        本地路径或 Git 地址
        <textarea
          aria-label="本地路径或 Git 地址"
          rows={2}
          value={draft}
          disabled={busy}
          onChange={(e) => type(e.target.value)}
          placeholder="每行一个文件或目录的绝对路径，也可粘贴 Git 地址"
        />
      </label>
      <div className="k-inline">
        <Btn
          tip="选择目录并添加到知识库"
          onClick={() => add(true)}
          disabled={busy}
          disabledReason="正在检查或添加资料"
        >
          <FolderOpen />
          选择并添加目录
        </Btn>
        <Btn
          tip="添加来源"
          className={draft.trim() ? 'primary' : ''}
          onClick={() => add()}
          disabled={!draft.trim() || busy}
          disabledReason={busy ? '正在检查或添加资料' : '请先填写本地路径或 Git 地址'}
        >
          <Plus />
          {busy ? '检查中…' : '添加来源'}
        </Btn>
      </div>
      <details>
        <summary data-tip="设置本地仓库跟踪方式、Git 分支和子目录">Git 选项</summary>
        <label>
          <input type="checkbox" checked={commits} onChange={(e) => track(e.target.checked)} />{' '}
          本地仓库跟踪提交，忽略未提交修改
        </label>
        <div className="k-inline">
          <Input
            aria-label="Git 分支或引用"
            placeholder="自动识别默认分支"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          />
          <Input
            aria-label="Git 子目录"
            placeholder="整个仓库"
            value={subdir}
            onChange={(e) => setSubdir(e.target.value)}
          />
        </div>
      </details>
      {error && (
        <p role="alert" className="k-danger">
          {error}
        </p>
      )}
      {progress && <span role="status">{progress}</span>}
      {busy && (
        <Btn
          tip="停止检查和添加后续来源"
          disabled={stopping}
          disabledReason="正在停止后续项"
          onClick={() => {
            stop.current = true
            setStopping(true)
            pause.current?.()
          }}
        >
          停止后续项
        </Btn>
      )}
      {!busy && !!paused.length && (
        <Btn tip="继续检查已停止的来源" onClick={() => run(() => process(paused))}>
          继续检查（{paused.length}）
        </Btn>
      )}
      {!!items.length && (
        <div className="scroll k-filequeue" role="status">
          <Paged items={items} size={25} className="k-filequeue">
            {(item) => (
              <div key={item.key} className="k-inline">
                {item.state === 'existing' ? (
                  <>
                    <span>
                      {item.result!.parent
                        ? '已由上级来源「' + item.result!.name + '」覆盖'
                        : '已有来源 · ' + item.result!.name}
                      {!item.result!.enabled && ' · 已停用'}
                    </span>
                    <Save
                      className=""
                      tip={'定位已有来源 ' + item.result!.name}
                      run={() => open(item.result!.id)}
                    >
                      查看来源
                    </Save>
                  </>
                ) : item.state === 'undone' ? (
                  <span>已撤销 · {item.result!.name}</span>
                ) : item.state === 'saved' ? (
                  <>
                    <span>已添加 · {item.result!.name} · 后台同步</span>
                    {item.result!.overlaps?.map((v: Row) => (
                      <span key={v.id}>
                        「{v.name}」已覆盖 {v.count} 份{!v.enabled && ' · 已停用'}，仅添加未覆盖范围。
                      </span>
                    ))}
                    {!!item.result!.oversized && (
                      <span className="k-danger">超出单份上限 {item.result!.oversized} 份，已跳过</span>
                    )}
                    <Save
                      className=""
                      tip={'查看同步进度 ' + item.result!.name}
                      run={() => open(item.result!.id)}
                    >
                      查看进度
                    </Save>
                    <Save tip={'撤销添加 ' + item.result!.name} className="" run={() => undo(item)}>
                      <Undo2 />
                      撤销
                    </Save>
                  </>
                ) : (
                  <>
                    <span>
                      {item.input.location} {item.check?.branch && ' · ' + item.check.branch}
                    </span>
                    {item.state === 'decision' ? (
                      <span>
                        文档和图片 {item.check!.content.documents + item.check!.content.images} · 源码{' '}
                        {item.check!.content.code}
                      </span>
                    ) : item.state === 'failed' ? (
                      <span className="k-danger">{item.error}</span>
                    ) : (
                      <span>{item.state === 'paused' ? '已停止' : '检查中…'}</span>
                    )}
                    {item.state !== 'checking' && (
                      <Btn
                        className="icon"
                        tip={'移除待添加项 ' + item.input.location}
                        disabled={busy}
                        disabledReason="正在检查或添加资料"
                        onClick={() =>
                          run(async () => {
                            if (item.state !== 'checking') {
                              await call('intake.forget', { libraryId, entryId: item.key })
                              pendingChanged?.()
                            }
                            update((old) => old.filter((x) => x.key !== item.key))
                          })
                        }
                      >
                        <X />
                      </Btn>
                    )}
                  </>
                )}
              </div>
            )}
          </Paged>
        </div>
      )}
      <Paged items={[...groups.entries()]} size={8} className="k-source-reviews">
        {([key, group]) => {
          const { notice, scale, overlaps, content } = group[0].check!
          const docs = group.filter((x) => x.check!.content.documents || x.check!.content.images)
          const label = overlaps.length
            ? '仅添加未覆盖范围'
            : group[0].check!.shared
              ? '确认添加到共享库'
              : notice
                ? '确认添加并使用外部索引'
                : '确认添加此批资料'
          return (
            <section key={key} className="k-intake-review">
              <strong>
                {group.map((x) => x.input.location.split(/[\\/]/).filter(Boolean).at(-1)).join('、')}
              </strong>
              {scale && <p>{scale}</p>}
              {notice && <p className="k-scope-alert">{notice}</p>}
              {overlaps.map((v: Row) => (
                <p key={v.id}>
                  「{v.name}」已覆盖 {v.count} 份{!v.enabled && ' · 已停用'}
                  。保留已有资料和权限，仅跟踪未覆盖范围。
                </p>
              ))}
              {content.code ? (
                <>
                  <p>本机索引当前和后续源码。不新增读取或外发授权。</p>
                  <div className="k-inline">
                    {!!docs.length && (
                      <Btn
                        tip="仅添加文档"
                        disabled={busy}
                        disabledReason="正在检查或添加资料"
                        onClick={() => run(() => process(docs, true))}
                      >
                        仅添加文档
                      </Btn>
                    )}
                    <Btn
                      tip="添加文档和源码"
                      className="primary"
                      disabled={busy}
                      disabledReason="正在检查或添加资料"
                      onClick={() => run(() => process(group, false))}
                    >
                      添加文档和源码
                    </Btn>
                  </div>
                </>
              ) : (
                <Btn
                  tip={label}
                  className="primary"
                  disabled={busy}
                  disabledReason="正在检查或添加资料"
                  onClick={() => run(() => process(group, true))}
                >
                  {label}
                </Btn>
              )}
            </section>
          )
        }}
      </Paged>
      {!!failed.length && (
        <Btn
          tip="仅重试失败项"
          disabled={busy}
          disabledReason="正在检查或添加资料"
          onClick={() => run(() => process(failed))}
        >
          <RefreshCw />
          重试失败项 · {failed.length}
        </Btn>
      )}
    </section>
  )
}
