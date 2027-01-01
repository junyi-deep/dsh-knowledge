import { CurrentConversation } from './UseInSession'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Btn } from '../ui'
import { Details, ScopeUndo } from './ConversationGrant'
import { SessionTree } from './SessionTree'
import { change, entries, same, selection, SessionScope, useScope } from './session'
import { Filter, Save, usePages, type Shared, type Row } from './common'

function Tags({ session, libraryId }: { session: SessionScope; libraryId: string }) {
  const [query, search] = useState('')
  const { items, pager, loading, error } = usePages(session.call, 'tag.list', { libraryId, query, limit: 25 })
  const selected = entries(session.state.snapshot)
  return (
    <>
      <Filter query={query} set={search} hint="搜索标签" />
      <div className="k-session-list scroll">
        {items.map((r: Row) => {
          const tag = { kind: 'tag', libraryId, id: r.id, name: r.name, revision: r.version, code: true }
          const checked = selected.some((p) => p.added && same(p, tag))
          return (
            <label className="k-scope-row" key={r.id}>
              <input
                type="checkbox"
                checked={checked}
                onChange={() => void session.edit(change(tag, !checked))}
              />
              <span>{r.name}</span>
              <small>{r.count} 份资料</small>
            </label>
          )
        })}
        {!items.length && <p className="k-hint">{error || (loading ? '正在读取…' : '没有匹配的标签')}</p>}
      </div>
      {pager}
    </>
  )
}

// Settings are a library-scoped view of the same session. Never replace a
// coexisting exact selection when changing a tag or a source.
export function SessionAccess({ call, lib, sessionId, epoch }: Shared & { sessionId: string }) {
  const current = useContext(CurrentConversation)?.session
  const session = useMemo(
    () => (current?.sessionId === sessionId ? current : new SessionScope(call, sessionId)),
    [call, sessionId, current],
  )
  const { snapshot, error, pending } = useScope(session)
  const details = useRef<HTMLDivElement>(null)
  const [tags, toggle] = useState(false)
  useEffect(() => {
    void session.refresh()
    const timer = setInterval(() => void session.refresh(), 6000)
    return () => clearInterval(timer)
  }, [session, epoch])
  const items = entries(snapshot).filter((p) => p.libraryId === lib.id)
  return (
    <div className="k-session-access">
      {error && (
        <div role="alert">
          {error}
          <Btn tip="重新核对读取范围" onClick={() => void session.refresh(true)}>
            刷新
          </Btn>
        </div>
      )}
      {snapshot ? (
        <>
          {['priority', 'manual'].includes(snapshot.mode) && (
            <Save
              className=""
              tip="恢复此会话的智能检索"
              run={async () => {
                await call('grant.mode', { sessionId, mode: 'smart' })
                await session.refresh()
              }}
            >
              恢复智能检索
            </Save>
          )}
          {tags ? (
            <Tags session={session} libraryId={lib.id} />
          ) : (
            <SessionTree
              session={session}
              items={items}
              libraryId={lib.id}
              details={() => details.current?.focus()}
            />
          )}
          <div className="k-inline">
            <Btn tip={tags ? '返回来源授权' : '选标签'} onClick={() => toggle(!tags)}>
              {tags ? '返回来源' : '选标签'}
            </Btn>
            {!!items.length && (
              <Btn
                tip="撤销当前会话对本库的全部权限"
                disabled={pending}
                disabledReason="正在更新权限"
                onClick={() =>
                  void session.edit({
                    groups: [
                      {
                        libraryId: lib.id,
                        changes: items.map((item) => selection(item, false)),
                      },
                    ],
                  })
                }
              >
                撤销本库授权
              </Btn>
            )}
          </div>
          <small className="k-hint">勾选立即生效，来源和标签包含以后新增的资料。可在下方限制源码。</small>
          <ScopeUndo session={session} libraryId={lib.id} />
          <div ref={details} tabIndex={-1}>
            <Details session={session} snapshot={snapshot} items={items} settings />
          </div>
        </>
      ) : (
        !error && <span role="status">正在读取权限…</span>
      )}
    </div>
  )
}
