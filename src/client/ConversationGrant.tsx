import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Ellipsis, Settings, X } from 'lucide-react'
import { Btn } from '../ui'
import { Filter, Paged, usePages, type Row } from './common'
import { RecentCitations } from './Citations'
import { SessionTree } from './SessionTree'
import { SessionUpload, useTransfer } from './SessionUpload'
import { change, entries, same, SessionScope, useScope, type Entry } from './session'

export function Details({
  session,
  snapshot,
  items,
  settings = false,
}: {
  session: SessionScope
  snapshot: Row
  items: Entry[]
  settings?: boolean
}) {
  const ready = snapshot.tools.includes('knowledge_search') && snapshot.tools.includes('knowledge_read')
  const [advanced, expand] = useState(false)
  return (
    <>
      {!settings && (
        <>
          <span role="status">
            {ready
              ? snapshot.count + ' 份可用'
              : items.length
                ? snapshot.strict && !snapshot.grants.some((g: Row) => g.focus)
                  ? '严格模式下未选优先项'
                  : '会话工具不可用，请检查模型或工具设置'
                : '未选择资料'}
          </span>
          {!!snapshot.partial && <small>其中 {snapshot.partial} 份仅部分可用，不能核对全文。</small>}
          {!!snapshot.pending && <small>{snapshot.pending} 份暂不可用，请在库中查看处理进度。</small>}
          {!!snapshot.offline && <small>{snapshot.offline} 个库已离线。</small>}
        </>
      )}
      <Paged items={items} size={16} className="k-session-list">
        {(item) => (
          <div className="k-scope-row k-scope-detail" key={key(item)}>
            <span data-tip={[item.libraryName, item.name].join(' · ')}>
              {item.kind === 'tag' ? '#' : ''}
              {item.name}
              <small>
                {[
                  item.kind !== 'library' && item.libraryName,
                  item.status && item.status !== 'available' && '不可用',
                  !item.added
                    ? '仅优先标记'
                    : item.covered
                      ? '仍有其他授权'
                      : item.kind !== 'library'
                        ? '独立选择'
                        : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </span>
            {advanced && (
              <Btn
                tip={'将「' + item.name + '」改为' + (item.focus ? '背景' : '优先')}
                aria-pressed={item.focus}
                onClick={() => void session.edit(change(item, true, !item.focus, 'focus'))}
              >
                {item.focus ? '优先' : '背景'}
              </Btn>
            )}
            {item.kind !== 'doc' && item.added && (
              <Btn
                tip={(item.code ? '仅允许读取文档' : '允许读取源码') + '「' + item.name + '」'}
                aria-pressed={!item.code}
                onClick={() =>
                  void session.edit(change({ ...item, code: !item.code }, true, item.focus, 'code'))
                }
              >
                {item.code ? '含源码' : '仅文档'}
              </Btn>
            )}
            <Btn
              className="icon"
              tip={'从会话移除「' + item.name + '」'}
              onClick={() => void session.edit(change(item, false))}
            >
              <X />
            </Btn>
          </div>
        )}
      </Paged>
      {!settings && (
        <>
          <small className="k-hint">移出会话不删除资料。检索片段可能发给会话模型。</small>
          {advanced && (
            <label>
              <input
                type="checkbox"
                checked={!!snapshot.strict}
                onChange={() => void session.edit({ strict: !snapshot.strict })}
              />{' '}
              仅参考优先项
            </label>
          )}
          <div className="k-scope-heading">
            <Btn tip="高级管理" aria-expanded={advanced} onClick={() => expand(!advanced)}>
              高级管理{snapshot.strict ? ' · 严格模式' : ''}
            </Btn>
            {!!items.length && (
              <Btn tip="清空当前会话的全部知识库选择" onClick={() => void session.edit({ clear: true })}>
                清空选择
              </Btn>
            )}
          </div>
        </>
      )}
    </>
  )
}
function summary(items: Entry[]) {
  const chosen = items.filter((p) => p.added)
  const libraries = chosen.filter((p) => p.kind === 'library').length
  const sources = chosen.filter((p) => p.kind === 'source').length
  const exact = chosen.length - libraries - sources
  return (
    [libraries && libraries + ' 库', sources && sources + ' 来源', exact && exact + ' 精确选择']
      .filter(Boolean)
      .join(' · ') || '未选择资料'
  )
}
const key = (item: Entry) => JSON.stringify([item.libraryId, item.kind, item.id])
function Find({ session, kind, items }: { session: SessionScope; kind: string; items: Entry[] }) {
  const [query, search] = useState(session.view.searches.get(kind) || '')
  const {
    items: rows,
    pager,
    loading,
    error,
  } = usePages(session.call, 'grant.choices', { kind, query, limit: 25 })
  return (
    <>
      <Filter
        hint={kind === 'library' ? '搜索知识库、来源或路径' : kind === 'doc' ? '搜索资料' : '搜索项目'}
        query={query}
        set={(value) => {
          session.view.searches.set(kind, value)
          search(value)
        }}
      />
      <div className="k-session-list scroll" aria-busy={loading}>
        {(rows as Entry[]).map((row: Entry) => {
          const picked = items.find((p) => same(p, row))
          return (
            <label className="k-scope-row" key={key(row)}>
              <input
                type="checkbox"
                checked={!!picked?.added}
                onChange={() => void session.edit(change(row, !picked?.added))}
              />
              <span>{row.name}</span>
              <small>{row.libraryName}</small>
            </label>
          )
        })}
        {!rows.length && (
          <p className="k-hint">{error || (loading ? '正在读取…' : query ? '没有匹配项' : '暂无资料')}</p>
        )}
      </div>
      {pager}
    </>
  )
}
type Props = {
  session: SessionScope
  anchor: RefObject<HTMLButtonElement | null>
  close: (focus?: boolean) => void
  settings?: (id?: string) => void
}
export function ConversationGrant({ session, anchor, close, settings }: Props) {
  const { call, sessionId } = session
  const { snapshot, error, pending } = useScope(session)
  const { tick } = useTransfer(call, sessionId)
  const [view, set] = useState(session.view.page)
  const popup = useRef<HTMLDivElement>(null)
  const items = entries(snapshot)
  useEffect(() => {
    void session.refresh()
    const timer = setInterval(() => void session.refresh(), snapshot?.pending ? 1800 : 6000)
    return () => clearInterval(timer)
  }, [session, tick, !!snapshot?.pending])
  useLayoutEffect(() => {
    const box = popup.current!,
      button = anchor.current!
    function position() {
      const rect = button.getBoundingClientRect()
      const bottom = Math.max(8, innerHeight - rect.top + 6)
      box.style.left = Math.max(8, Math.min(rect.left, innerWidth - box.offsetWidth - 8)) + 'px'
      box.style.bottom = Math.min(bottom, Math.max(8, innerHeight - 268)) + 'px'
      box.style.maxHeight = Math.max(Math.min(innerHeight - 16, 252), innerHeight - bottom - 8) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(button)
    observer.observe(document.body)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [anchor])
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (
        !(e.target instanceof Element) ||
        popup.current?.contains(e.target) ||
        anchor.current?.contains(e.target) ||
        e.target.closest('.dsk-portal')
      )
        return
      close(false)
    }
    function escape(e: KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.defaultPrevented ||
        document.querySelector('.dsk-root [data-slot="dialog-content"]')
      )
        return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [anchor, close])
  useLayoutEffect(() => {
    if (snapshot)
      (popup.current?.querySelector<HTMLInputElement>('.k-filter input') || popup.current)?.focus({
        preventScroll: true,
      })
  }, [!!snapshot, view])
  return createPortal(
    <div className="dsk-root dsk-portal">
      <div
        className="k-session-popup k-grant-dialog"
        role="dialog"
        aria-label="会话知识库"
        tabIndex={-1}
        ref={popup}
      >
        {view !== 'library' && (
          <div className="k-scope-heading">
            <Btn className="icon" tip="返回会话选择" onClick={() => set('library')}>
              <ArrowLeft />
            </Btn>
            {view === 'details'
              ? '当前会话的读取范围'
              : view === 'more'
                ? '更多选择'
                : view === 'doc'
                  ? '精确选择资料'
                  : '精确选择项目'}
          </div>
        )}
        {error && (
          <div className="k-danger" role="alert">
            {error}
            <Btn tip="重新核对读取范围" onClick={() => void session.refresh(true)}>
              刷新
            </Btn>
          </div>
        )}
        {snapshot ? (
          <>
            {view === 'details' ? (
              <Details session={session} snapshot={snapshot} items={items} />
            ) : view === 'more' ? (
              <>
                <Btn tip="精确选择资料" onClick={() => set('doc')}>
                  精确选择资料
                </Btn>
                <Btn tip="精确选择项目" onClick={() => set('project')}>
                  精确选择项目
                </Btn>
              </>
            ) : view === 'library' ? (
              <SessionTree session={session} items={items} details={() => set('details')} />
            ) : (
              <Find key={view} session={session} kind={view} items={items} />
            )}
            <ScopeUndo session={session} />
            {snapshot.stale?.length > 0 && <small>{snapshot.stale.join('。')}</small>}
            {view === 'details' && !!snapshot.localHits?.length && (
              <details>
                <summary data-tip="查看本机预检结果，候选不计为回答引用">
                  本机候选诊断（{snapshot.localHits.length}）
                </summary>
                {snapshot.localHits.map((hit: Row) => (
                  <p key={hit.ticket}>
                    {hit.title} · {hit.locator}
                  </p>
                ))}
              </details>
            )}
            <RecentCitations call={call} snapshot={snapshot} sessionId={sessionId} />
            <footer>
              <SessionUpload call={call} sessionId={sessionId} snapshot={snapshot} disabled={pending} />
              <Btn
                className="k-scope-count"
                tip="查看当前会话的读取范围"
                onClick={() => set(view === 'details' ? 'library' : 'details')}
              >
                {summary(items)}
              </Btn>
              <Btn tip="更多选择" className="icon" onClick={() => set('more')}>
                <Ellipsis />
              </Btn>
              {settings && (
                <Btn
                  tip="打开知识库设置"
                  className="icon"
                  disabled={pending}
                  disabledReason="正在更新会话选择"
                  onClick={() => {
                    session.view.page = view
                    const chosen = items.filter((p) => p.added)
                    const current = chosen.find((p) => p.libraryId === session.view.current)
                    settings(current?.libraryId || chosen[0]?.libraryId || snapshot.recent[0])
                  }}
                >
                  <Settings />
                </Btn>
              )}
            </footer>
          </>
        ) : (
          !error && <div role="status">正在读取…</div>
        )}
      </div>
    </div>,
    document.body,
  )
}

export function ScopeUndo({ session, libraryId }: { session: SessionScope; libraryId?: string }) {
  const { undo } = useScope(session)
  if (!undo || (libraryId && undo.libraryId !== libraryId)) return null
  return (
    <div className="k-scope-heading" role="status">
      {undo.clear ? '已清空会话选择' : '已改为仅使用指定来源，保留独立选择。'}
      <Btn
        tip={undo.clear ? '撤销清空选择' : '撤销缩小范围'}
        onClick={() => void session.edit({ undo: undo.token })}
      >
        撤销
      </Btn>
    </div>
  )
}
