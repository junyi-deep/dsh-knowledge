import { useLayoutEffect, useCallback, useEffect, useState, useRef, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Search, X, Check } from 'lucide-react'
import { Btn, Input, Modal } from '../ui'

export type Row = Record<string, any>
export type EvidenceLocation = { id: string; revision: string; segment: number; offset: number }
export function passage({ id, revision, segment, offset }: EvidenceLocation, content: string) {
  return { id, revision, segment, offset, length: content.length }
}
export type Call = (op: string, input?: Row, signal?: AbortSignal) => Promise<any>
export type PanelProps = {
  call: Call
  pickDirectory: () => Promise<string | undefined>
  active: boolean
  sessionId?: string
  sessionLibraryId?: string
  settingsRequest?: number
  returnToChat?: () => void
}
export type Shared = {
  call: Call
  lib: Row
  refresh: () => void
  notify: (message: string) => void
  epoch: number
}
export const date = (n: number | string) =>
  n
    ? new Date(n).toLocaleString('zh-CN', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'
export function useData(call: Call, op: string, params: Row, epoch = 0) {
  const key = JSON.stringify([op, params, epoch])
  const [status, set] = useState<{ value?: any; key: string; error?: string }>({ key: '' })
  useEffect(() => {
    if (!op) return
    const c = new AbortController()
    const load = () =>
      call(op, params, c.signal).then(
        (value) => {
          if (!c.signal.aborted) set({ key, value })
        },
        (e) => {
          if (!c.signal.aborted) set({ key, error: e.message })
        },
      )
    const timer = setTimeout(load, params.query ? 160 : 0)
    return () => {
      clearTimeout(timer)
      c.abort()
    }
  }, [call, key])
  return status.key === key ? status : { key }
}
// Recheck only local document metadata when a suspended view resumes.
// Never replay a query, a model call or an external index request.
export function useCheckedEvidence(
  call: Call,
  seq: number,
  reply: { value?: Row; error?: string },
  key: 'items' | 'evidence',
) {
  const original = reply.value
  const [checked, verify] = useState<{ value?: Row; error?: string }>({})
  useLayoutEffect(() => {
    if (!original) return
    const hits: Row[] = original[key]
    const ids = [
      ...new Set<string>(hits.flatMap((hit) => [hit.id, ...(hit.origins || []).map((r: Row) => r.id)])),
    ]
    const controller = new AbortController()
    verify({})
    async function validate() {
      const revisions = new Map<string, string>()
      for (let i = 0; i < ids.length; i += 100) {
        const data = await call(
          'browse.list',
          { ...original?.range, ids: ids.slice(i, i + 100), onlyAvailable: true, verified: true, limit: 100 },
          controller.signal,
        )
        if (controller.signal.aborted) return
        for (const row of data.items) revisions.set(row.id, row.revision)
      }
      const valid = (r: Row) => revisions.has(r.id) && revisions.get(r.id) === r.revision
      const available = hits
        .filter(valid)
        .map((hit) => (hit.origins ? { ...hit, origins: hit.origins.filter(valid) } : hit))
      if (available.length === hits.length) verify({ value: { ...original, [key]: available } })
      else if (key === 'items' && available.length)
        verify({ value: { ...original, items: available, warning: '已隐藏变动或失效的结果。' } })
      else verify({ error: '资料已变化，请重新检索。' })
    }
    void validate().catch(() => {
      if (!controller.signal.aborted) verify({ error: '暂时无法核对资料，请检查知识库连接。' })
    })
    return () => controller.abort()
  }, [call, seq, original, key])
  return original ? checked : reply
}

// Poll the worker's existing job. Leaving a settings tab cancels only the read,
// never the install or rebuild. Retain the last good sample on transient IPC failures.
export function useEngineStatus(
  call: Call,
  op: 'index.status' | 'index.local' | 'codegraph.status',
  epoch: number,
) {
  const [cycle, tick] = useState(0)
  const [status, set] = useState<{ value?: Row; error?: string }>({})
  const [checking, wait] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      try {
        const value = await call(op, {}, controller.signal)
        if (controller.signal.aborted) return
        set({ value })
        const busy = value.phase || value.activity || value.pending || value.rebuilding
        // A tab can reopen while the worker is still accepting the install.
        if (busy || (op === 'index.status' ? value.enabled : !value.installed))
          timer = setTimeout(check, busy ? 900 : value.error ? 2500 : 6000)
      } catch (e: any) {
        if (controller.signal.aborted) return
        set((previous) => ({ ...previous, error: e.message || '检测失败，正在重试。' }))
        timer = setTimeout(check, 2500)
      } finally {
        if (!controller.signal.aborted) wait(false)
      }
    }
    void check()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [call, op, epoch, cycle])
  function reload(value?: Row) {
    if (value) set({ value })
    else wait(true)
    tick((n) => n + 1)
  }
  return { ...status, checking, reload }
}

function Pager({
  page,
  change,
  next,
  pages,
  error,
}: {
  page: number
  change: (n: number) => void
  next: boolean
  pages?: number
  error?: string
}) {
  return (
    <div className="k-pager">
      {error && <span role="alert">{error}</span>}
      {(page > 0 || next) && (
        <>
          <Btn
            className="icon"
            tip="上一页"
            disabledReason="已是第一页"
            disabled={!page}
            onClick={() => change(page - 1)}
          >
            <ChevronLeft />
          </Btn>
          <span aria-live="polite">
            第 {page + 1} 页{pages ? ' / 共 ' + pages + ' 页' : ''}
          </span>
          <Btn
            className="icon"
            tip="下一页"
            disabledReason="没有下一页"
            disabled={!next}
            onClick={() => change(page + 1)}
          >
            <ChevronRight />
          </Btn>
        </>
      )}
    </div>
  )
}

// For lists returned as a complete snapshot, e.g. saved connections and backups.
export function Paged<T>({
  items,
  size,
  children,
  className = 'k-settings-list',
}: {
  items: T[]
  size: number
  children: (row: T, index: number) => ReactNode
  className?: string
}) {
  const [index, change] = useState(0)
  const pages = Math.ceil(items.length / size)
  const page = Math.max(0, Math.min(index, pages - 1))
  if (!items.length) return null
  return (
    <>
      <div className={className + ' scroll'} key={page}>
        {items.slice(page * size, (page + 1) * size).map((row, index) => children(row, index + page * size))}
      </div>
      <Pager page={page} change={change} next={page + 1 < pages} pages={pages} />
    </>
  )
}

// Keep active controls in place while status text updates. Missing rows
// disappear immediately, and newly visible rows wait at the end until idle.
export function useStableRows(key: string, items: Row[]) {
  const [held, hold] = useState<{ key: string; positions: Map<string, number> }>()
  const begin = () =>
    hold((old) =>
      old?.key === key
        ? old
        : {
            key,
            positions: new Map(items.map((item, index) => [item.id, index])),
          },
    )
  const position = (item: Row) => held?.positions.get(item.id) ?? Number.MAX_SAFE_INTEGER
  return {
    rows: held?.key === key ? [...items].sort((a, b) => position(a) - position(b)) : items,
    events: {
      onMouseEnter: begin,
      onFocus: begin,
      onMouseLeave: (event: { currentTarget: HTMLElement }) => {
        if (!event.currentTarget.contains(document.activeElement)) hold(undefined)
      },
      onBlur: (event: { currentTarget: HTMLElement; relatedTarget: EventTarget | null }) => {
        if (
          !event.currentTarget.matches(':hover') &&
          !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        )
          hold(undefined)
      },
    },
  }
}

// Cursors belong to a single library revision. Rebuild from the
// same filter, stopping at the last page if the result shrank.
export async function readPage(
  call: Call,
  operation: string,
  input: Row,
  cursor: string | undefined,
  page: number,
  replace: (cursors: string[]) => void,
  signal?: AbortSignal,
) {
  try {
    return await call(operation, { ...input, cursor }, signal)
  } catch (e: any) {
    if (!page || signal?.aborted || (e.code !== 'STALE' && !e.message?.includes('列表已更新'))) throw e
    const fresh: string[] = []
    let current = await call(operation, input, signal)
    while (current.nextCursor && fresh.length < page && !signal?.aborted) {
      const cursor = current.nextCursor
      fresh.push(cursor)
      current = await call(operation, { ...input, cursor }, signal)
    }
    if (!signal?.aborted) replace(fresh)
    return current
  }
}

export function usePages(call: Call, op: string, input: Row, epoch = 0, active = true) {
  const key = JSON.stringify([op, input, op === 'browse.list' ? 0 : epoch])
  const [history, set] = useState<{ key: string; stack: Row[] }>({ key, stack: [] })
  useEffect(() => {
    if (history.key !== key) set({ key, stack: [] })
  }, [history.key, key])
  const stack = key === history.key ? history.stack : []
  const params = stack.at(-1) || {}
  const page = stack.length
  const read = useCallback<Call>(
    (operation, args, signal) =>
      operation !== 'browse.list'
        ? call(operation, args, signal)
        : readPage(
            call,
            operation,
            input,
            args?.cursor,
            page,
            (cursors) => set({ key, stack: cursors.map((cursor) => ({ cursor })) }),
            signal,
          ),
    [call, key, page],
  )
  const response = useData(read, active ? op : '', { ...input, ...params }, epoch)
  const previous = useRef<{ key: string; page: number; value: Row }>(undefined)
  useEffect(() => {
    // Keep a live page stable during polling. A return from another screen
    // must not briefly expose a document retired or replaced during sync.
    if (!active) previous.current = undefined
    else if (response.value && op === 'browse.list') previous.current = { key, page, value: response.value }
  }, [active, key, page, response.value, op])
  const { error } = response
  const value =
    response.value ??
    (!error && previous.current?.key === key && previous.current.page === page
      ? previous.current.value
      : undefined)
  const last = value?.items?.at(-1)
  const next = value?.nextCursor
    ? { cursor: value.nextCursor }
    : value?.more && last
      ? { after: last.name, lastId: last.id }
      : null
  const pager = (
    <Pager
      page={page}
      error={error}
      next={!!next}
      pages={value?.total && input.limit ? Math.ceil(value.total / input.limit) : undefined}
      change={(n) => set({ key, stack: n < page ? stack.slice(0, -1) : [...stack, next!] })}
    />
  )
  return { value, page, items: (value?.items || []) as Row[], pager, error, loading: !value && !error }
}
export function Filter({
  query,
  set,
  hint = '搜索',
  disabled = false,
}: {
  query: string
  set: (v: string) => void
  hint?: string
  disabled?: boolean
}) {
  return (
    <label className="k-filter">
      <Search />
      <Input
        aria-label={hint}
        disabled={disabled}
        placeholder={hint}
        value={query}
        maxLength={256}
        onChange={(e) => set(e.target.value)}
      />
      {query && (
        <Btn
          tip="清除搜索词"
          disabled={disabled}
          disabledReason="请先完成当前操作"
          className="icon"
          onClick={() => set('')}
        >
          <X />
        </Btn>
      )}
    </label>
  )
}
export function Choose({
  title,
  op,
  call,
  select,
  close,
  extra,
  input = {},
  selected = [],
}: {
  title: string
  op: string
  call: Call
  select: (v: Row) => void
  close: () => void
  extra?: ReactNode
  input?: Row
  selected?: string[]
}) {
  const [query, set] = useState('')
  const { items, pager, loading, page } = usePages(call, op, { ...input, query, limit: 25 })
  return (
    <Modal title={title} close={close}>
      <Filter query={query} set={set} hint={'搜索' + title.replace(/选择|切换/, '')} />
      <div key={page} className="k-choices scroll">
        {items.map((r) => (
          <Btn className="nav" key={r.id} tip={r.path || r.name || r.title || r.id} onClick={() => select(r)}>
            <span className="k-truncate">{r.path || r.name || r.title || r.id}</span>
            {selected.includes(r.id) && <Check />}
          </Btn>
        ))}
        {!items.length && <div className="k-hint">{loading ? '正在读取…' : '没有找到匹配项'}</div>}
      </div>
      {pager}
      {extra}
    </Modal>
  )
}
export function Save({
  run,
  children,
  tip,
  className = 'primary',
  disabledReason,
  disabled = false,
}: {
  run: () => Promise<void>
  children: ReactNode
  tip: string
  disabledReason?: string
  disabled?: boolean
  className?: string
}) {
  const [busy, set] = useState(false),
    [error, err] = useState('')
  const lock = useRef(false)
  return (
    <>
      {error && (
        <span className="k-danger" role="alert">
          {error}
        </span>
      )}
      <Btn
        tip={tip}
        className={className}
        disabled={busy || disabled}
        disabledReason={busy ? '操作正在进行中' : disabledReason}
        onClick={async () => {
          if (lock.current) return
          lock.current = true
          set(true)
          err('')
          try {
            await run()
          } catch (e: any) {
            err(e.message || '操作失败')
          } finally {
            lock.current = false
            set(false)
          }
        }}
      >
        {busy ? '处理中…' : children}
      </Btn>
    </>
  )
}
export function NameDialog({
  title,
  initial = '',
  close,
  save,
  description,
  label = '保存',
}: {
  title: string
  initial?: string
  close: () => void
  save: (name: string) => Promise<void>
  description?: string
  label?: string
}) {
  const [name, set] = useState(initial)
  return (
    <Modal title={title} close={close} description={description}>
      <Input
        aria-label={title}
        value={name}
        placeholder="输入名称"
        autoFocus
        maxLength={64}
        onChange={(e) => set(e.target.value)}
      />
      <footer>
        <Btn tip="放弃并关闭" onClick={close}>
          取消
        </Btn>
        <Save tip={label} run={() => save(name.trim())}>
          {label}
        </Save>
      </footer>
    </Modal>
  )
}
export function download(data: any, name: string) {
  const a = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  a.href = url
  a.download = name + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export function size(n: number) {
  if (!Number.isFinite(n) || n < 0) return '未知'
  const i = n ? Math.min(4, Math.floor(Math.log(n) / Math.log(1024))) : 0
  return Number((n / 1024 ** i).toFixed(1)) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
}
