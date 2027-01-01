import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Ellipsis } from 'lucide-react'
import { Btn } from '../ui'
import { Filter, useData } from './common'
import { change, same, treePosition, type Entry, type SessionScope } from './session'

function toggle(values: string[], id: string) {
  return values.includes(id) ? values.filter((v) => v !== id) : [...values, id]
}

export function SessionTree({
  session,
  items,
  libraryId,
  details,
}: {
  session: SessionScope
  items: Entry[]
  libraryId?: string
  details: () => void
}) {
  const id = useId()
  // The library settings filter is independent from the conversation picker.
  const [local] = useState(treePosition)
  const view = libraryId ? local : session.view
  const [query, search] = useState(view.query)
  const [expanded, expand] = useState<string[]>(view.expanded)
  const [collapsed, collapse] = useState(view.collapsed)
  const [bulk, showBulk] = useState<Entry>()
  const list = useRef<HTMLDivElement>(null)
  const [top, scroll] = useState(query ? view.filteredScroll : view.scroll)
  const [recent] = useState<string[]>(() => session.state.snapshot?.recent || [])
  const height = matchMedia('(pointer:coarse)').matches ? 44 : 38
  const cursor = Math.max(0, Math.floor(top / height / 16) * 16 - 8)
  const { value, error } = useData(
    session.call,
    'grant.choices',
    { kind: 'tree', query, expanded: query ? [] : expanded, collapsed, libraryId, recent, cursor, limit: 40 },
    session.state.snapshot?.libraries?.length,
  )
  const total = useRef(0)
  if (value) total.current = value.total
  useLayoutEffect(() => {
    if (!value || !list.current) return
    if (top && cursor && !value.items.length) scroll(0)
    else list.current.scrollTop = top
  }, [value])
  const refresh = (q: string) => {
    // Keyboard input can arrive before the browser delivers the scroll
    // event. Capture the unfiltered position before shrinking the list.
    if (!query && q && list.current && value) view.scroll = list.current.scrollTop
    view.query = q
    search(q)
    view.filteredScroll = 0
    collapse((view.collapsed = []))
    showBulk(undefined)
    scroll(q ? 0 : view.scroll)
  }
  const all = (id: string) => items.find((p) => p.added && p.kind === 'library' && p.libraryId === id)
  function bulkEdit(add: boolean) {
    if (!bulk) return
    showBulk(undefined)
    void session.edit({
      bulk: {
        libraryId: bulk.libraryId,
        query,
        signature: bulk.signature,
        add,
        exclude: !add && !!all(bulk.libraryId),
      },
    })
  }
  return (
    <>
      <Filter query={query} set={refresh} hint="搜索知识库、来源或路径" />
      {bulk && (
        <div className="k-grant-bulk">
          <small>
            {bulk.name} · {bulk.matches} 个{query ? '匹配' : ''}来源
          </small>
          <Btn tip={'全选「' + bulk.name + '」的匹配来源'} onClick={() => bulkEdit(true)}>
            全选来源
          </Btn>
          <Btn tip={'取消「' + bulk.name + '」的匹配来源'} onClick={() => bulkEdit(false)}>
            取消全选
          </Btn>
        </div>
      )}
      <div
        role="group"
        aria-label="知识库与来源"
        className="k-session-list scroll"
        ref={list}
        aria-busy={!value && !error}
        onScroll={(e) => {
          if (!value) return
          const y = e.currentTarget.scrollTop
          scroll(y)
          if (query) view.filteredScroll = y
          else view.scroll = y
        }}
      >
        <div style={{ height: total.current * height, paddingTop: cursor * height, boxSizing: 'border-box' }}>
          {value?.items.map((r: Entry) => {
            const l = r.libraryId
            const library = r.kind === 'library'
            const open = query ? !collapsed.includes(l) : expanded.includes(l)
            const parent = all(l)
            const group = session.state.snapshot?.grants.find((g: Entry) => g.libraryId === l)
            const converted = !library && group?.converted && !group.converted.has(r.id)
            const exact = converted || items.find((p) => p.added && same(p, r))
            const inherited = !library && !!parent
            const partial = library
              ? !parent && (!!group?.converted || items.some((p) => p.libraryId === l && p.added))
              : !parent && !exact && !!group?.overlap?.[r.id]
            const label = library ? r.name : r.name + ' · ' + r.libraryName
            const detail = [
              inherited ? (exact ? '整库及独立选择' : '随整库') : partial ? '部分可读' : '',
              !library && r.location,
              library && r.recent != null && !items.length ? '最近使用' : '',
            ]
              .filter(Boolean)
              .join(' · ')
            function locate() {
              view.current = l
            }
            function toggleGroup() {
              locate()
              if (query) collapse((view.collapsed = toggle(collapsed, l)))
              else expand((view.expanded = toggle(expanded, l)))
            }
            function edit() {
              locate()
              void session.edit(change(r, !exact && !inherited, true, inherited ? 'exclude' : 'choose'))
            }
            return (
              <div className={'k-scope-row' + (library ? '' : ' k-source-child')} key={r.kind + r.id}>
                <label
                  data-tip={
                    library
                      ? '整库包含手动资料和以后新增的来源'
                      : label + (inherited ? ' · 取消后改为指定来源' : '')
                  }
                >
                  <input
                    type="checkbox"
                    aria-label={label}
                    id={id + r.id}
                    ref={(el) => {
                      if (el) el.indeterminate = partial
                    }}
                    checked={!!exact || inherited}
                    onChange={edit}
                  />
                </label>
                {library ? (
                  <Btn
                    className="k-scope-book"
                    aria-expanded={!!r.matches && open}
                    tip={(open ? '收起' : '展开') + '「' + r.name + '」的来源'}
                    disabled={!r.matches}
                    disabledReason="没有可展开的来源"
                    onClick={toggleGroup}
                  >
                    {open && r.matches ? <ChevronDown /> : <ChevronRight />}
                    <span className="k-truncate">{r.name}</span>
                    <small>{detail || r.matches + ' 来源'}</small>
                  </Btn>
                ) : (
                  <label
                    className="k-scope-name"
                    htmlFor={id + r.id}
                    data-tip={label + (detail ? ' · ' + detail : '')}
                  >
                    <span className="k-truncate">{r.name}</span>
                    <small className="k-truncate">
                      {inherited || exact || partial
                        ? inherited
                          ? exact
                            ? '含独立选择'
                            : '随整库'
                          : partial
                            ? '部分可读'
                            : '独立选择'
                        : r.location}
                    </small>
                  </label>
                )}
                {library && r.matches > 0 && (
                  <Btn
                    tip={'批量选择「' + r.name + '」的来源'}
                    className="icon"
                    aria-expanded={bulk?.libraryId === l}
                    onClick={() => {
                      locate()
                      showBulk(bulk?.libraryId === l ? undefined : r)
                    }}
                  >
                    <Ellipsis />
                  </Btn>
                )}
                {!library && (partial || inherited || exact) && (
                  <Btn
                    tip={'管理「' + r.name + '」的读取范围'}
                    className="icon"
                    onClick={() => {
                      locate()
                      details()
                    }}
                  >
                    <Ellipsis />
                  </Btn>
                )}
              </div>
            )
          })}
        </div>
        {(!value || !value.items.length) && (
          <p className="k-hint">
            {error || (!value ? '正在读取…' : query ? '没有匹配项' : '暂无知识库，添加文件后会自动创建。')}
          </p>
        )}
      </div>
    </>
  )
}
