import { useEffect, useState, useRef, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Search, X, Check } from 'lucide-react'
import { Btn, Input, Modal } from '../ui'

export type Row = Record<string, any>
export type Call = (op: string, input?: Row, signal?: AbortSignal) => Promise<any>
export type PanelProps = {
  call: Call
  pickDirectory: () => Promise<string | undefined>
  active: boolean
  sessionId?: string
  sessionLibraryId?: string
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
export function usePages(call: Call, op: string, input: Row, epoch = 0) {
  const key = JSON.stringify([op, input, epoch])
  const [history, set] = useState<{ key: string; stack: Row[] }>({ key, stack: [] })
  const stack = key === history.key ? history.stack : []
  const params = stack.at(-1) || {}
  const { value, error } = useData(call, op, { ...input, ...params }, epoch)
  const last = value?.items?.at(-1)
  const next = value?.nextCursor
    ? { cursor: value.nextCursor }
    : value?.more && last
      ? { after: last.name, lastId: last.id }
      : null
  const pager = (
    <div className="k-pager">
      {error && <span role="alert">{error}</span>}
      {(stack.length > 0 || next) && (
        <>
          <Btn
            className="icon"
            tip="上一页"
            disabled={!stack.length}
            onClick={() => set({ key, stack: stack.slice(0, -1) })}
          >
            <ChevronLeft />
          </Btn>
          <span>第 {stack.length + 1} 页</span>
          <Btn
            className="icon"
            tip="下一页"
            disabled={!next}
            onClick={() => set({ key, stack: [...stack, next!] })}
          >
            <ChevronRight />
          </Btn>
        </>
      )}
    </div>
  )
  return { value, items: (value?.items || []) as Row[], pager, loading: !value && !error }
}
export function Filter({
  query,
  set,
  hint = '搜索',
}: {
  query: string
  set: (v: string) => void
  hint?: string
}) {
  return (
    <label className="k-filter">
      <Search />
      <Input
        aria-label={hint}
        placeholder={hint}
        value={query}
        maxLength={256}
        onChange={(e) => set(e.target.value)}
      />
      {query && (
        <Btn tip="清除搜索词" className="icon" onClick={() => set('')}>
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
  const { items, pager, loading } = usePages(call, op, { ...input, query, limit: 30 })
  return (
    <Modal title={title} close={close}>
      <Filter query={query} set={set} hint={'搜索' + title.replace(/选择|切换/, '')} />
      <div className="k-choices scroll">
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
}: {
  run: () => Promise<void>
  children: ReactNode
  tip: string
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
        disabled={busy}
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
