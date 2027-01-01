import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Btn, Modal } from '../ui'
import { Filter, Paged, Save, useData, usePages, type Call, type Row } from './common'

type Entry = { id: string; name: string; removed?: boolean }
type Choice = { all: boolean; sources: Entry[]; tags: Entry[]; documents: Entry[]; includeCode: boolean }
type Group = 'sources' | 'tags'

export function selected(row?: Row): Choice {
  return {
    all: !!row?.raw?.all,
    includeCode: !row?.raw || row.raw.includeCode === true,
    sources: row?.sources || [],
    tags: row?.tags || [],
    documents: row?.documents || [],
  }
}

export function serialize(choice: Choice) {
  if (choice.all) return { all: true, includeCode: choice.includeCode }
  if (!choice.documents.length && !choice.sources.length && !choice.tags.length) return null
  return {
    includeCode: choice.includeCode,
    sourceIds: choice.sources
      .filter((s) => !s.removed)
      .map((s) => s.id)
      .sort(),
    tagIds: choice.tags
      .filter((t) => !t.removed)
      .map((t) => t.id)
      .sort(),
    // Only carry forward legacy IDs returned with this grant.
    ...(choice.documents.length ? { docIds: choice.documents.map((d) => d.id).sort() } : {}),
  }
}
export function scopeLabel(row: Row) {
  const choice = selected(row)
  const names = [
    ...choice.sources.map((s) => s.name),
    ...choice.tags.map((tag) => '#' + tag.name),
    ...choice.documents.map((doc) => doc.name),
  ]
  return choice.all ? '整个知识库' : names.join('、') || '未选择范围'
}
const labels = { sources: '知识源', tags: '标签' }
const groups: Group[] = ['sources', 'tags']
function toggle(items: Entry[], entry: Entry) {
  return items.some((t) => t.id === entry.id)
    ? items.filter((t) => t.id !== entry.id)
    : [...items, { id: entry.id, name: entry.name }]
}

type Tab = 'library' | 'source'
type Match = Entry & { libraryId: string }
function updateMatches(initial: Entry[], matches: Entry[], add: boolean) {
  const selected = new Map(initial.map((e) => [e.id, e]))
  for (const { id, name } of matches) {
    if (add) selected.set(id, { id, name })
    else selected.delete(id)
  }
  return [...selected.values()]
}
function AllMatches({
  call,
  kind,
  query,
  total,
  disabled,
  lock,
  change,
}: {
  call: Call
  kind: Tab
  query: string
  total?: number
  disabled: boolean
  lock: (busy: boolean) => void
  change: (items: Match[], add: boolean) => void
}) {
  const target = kind === 'library' ? '知识库' : '知识源'
  const filtered = !!query.trim()
  async function apply(add: boolean) {
    lock(true)
    try {
      const { items } = await call('grant.choices', { kind, query, all: true })
      change(items, add)
    } finally {
      lock(false)
    }
  }
  return (
    <div className="k-grant-bulk">
      <span className="k-hint">{total != null && (filtered ? '匹配 ' : '共 ') + total + ' 项'}</span>
      <Save
        className=""
        disabled={disabled || !total}
        disabledReason={disabled ? '正在处理读取范围' : total == null ? '正在读取列表' : '没有匹配项'}
        tip={'全选所有页' + (filtered ? '匹配的' : '当前的') + target}
        run={() => apply(true)}
      >
        {filtered ? '全选匹配项' : '全选'}
      </Save>
      <Save
        className=""
        disabled={disabled || !total}
        disabledReason={disabled ? '正在处理读取范围' : total == null ? '正在读取列表' : '没有匹配项'}
        tip={'取消全选所有页' + (filtered ? '匹配的' : '当前的') + target}
        run={() => apply(false)}
      >
        取消全选
      </Save>
    </div>
  )
}

function Option({
  name,
  detail,
  checked,
  disabled,
  change,
}: {
  name: string
  detail?: string
  checked: boolean
  disabled?: boolean
  change: () => void
}) {
  return (
    <label className="k-grant-option">
      <input
        type="checkbox"
        aria-label={detail ? name + ' · ' + detail : name}
        checked={checked}
        disabled={disabled}
        onChange={change}
      />
      <span>{name}</span>
      {detail && <small>{detail}</small>}
    </label>
  )
}

function PickMany({
  call,
  group,
  initial,
  close,
  apply,
}: {
  call: Call
  group: Group
  initial: Entry[]
  close: () => void
  apply: (items: Entry[]) => void
}) {
  const [query, search] = useState('')
  const [chosen, select] = useState(initial)
  const label = labels[group]
  const [busy, lock] = useState(false)
  const source = group === 'sources'
  const { items, loading, pager, error, value, page } = usePages(
    call,
    source ? 'grant.choices' : 'tag.list',
    {
      query,
      limit: 25,
      ...(source ? { kind: 'source' } : {}),
    },
  )
  return (
    <Modal title={'选择' + label} close={close} className="k-grant-dialog">
      <Filter query={query} set={search} disabled={busy} hint={'搜索' + label} />
      {source && (
        <>
          <p className="k-hint">
            全选包含当前匹配的知识源和它们后续同步的资料。整库还包括手动资料和新建知识源。
          </p>
          <AllMatches
            call={call}
            kind="source"
            query={query}
            total={value?.total}
            disabled={busy}
            lock={lock}
            change={(items, add) => select(updateMatches(chosen, items, add))}
          />
        </>
      )}
      <div className="k-grant-list scroll" key={page + ':' + query} aria-busy={loading}>
        {items.map((r) => (
          <Option
            key={r.id}
            name={r.name}
            checked={chosen.some((c) => c.id === r.id)}
            disabled={busy}
            change={() => select(toggle(chosen, { id: r.id, name: r.name }))}
          />
        ))}
        {!items.length && !error && (
          <p role="status">{loading ? '正在读取…' : query ? '没有匹配项' : '暂无' + label}</p>
        )}
      </div>
      {pager}
      <footer>
        <span className="k-hint">已选 {chosen.length} 项</span>
        <Btn tip="取消选择" onClick={close}>
          取消
        </Btn>
        <Btn
          tip="确认选择"
          disabled={busy}
          disabledReason="正在处理读取范围"
          className="primary"
          onClick={() => apply(chosen)}
        >
          确定
        </Btn>
      </footer>
    </Modal>
  )
}

export function ScopePicker({
  call,
  value,
  onChange,
  manage = false,
  busy = false,
}: {
  call: Call
  value: Choice
  onChange: (next: Choice) => void
  manage?: boolean
  busy?: boolean
}) {
  const [pick, show] = useState<Group>()
  const available = groups.filter((g) => !manage || g === 'tags')
  return (
    <div className="k-scope-picker">
      <Option
        name="整个知识库"
        checked={value.all}
        disabled={busy}
        change={() => onChange({ ...value, all: !value.all })}
      />
      {!value.all && (
        <>
          <div className="k-inline">
            {available.map((group) => (
              <Btn
                key={group}
                disabled={busy}
                disabledReason="正在处理读取范围"
                tip={'选' + labels[group]}
                onClick={() => show(group)}
              >
                <Plus />选{labels[group]}
                {value[group].length > 0 && <small>{value[group].length}</small>}
              </Btn>
            ))}
          </div>
          <Paged
            items={available.flatMap((group) => value[group].map((item) => ({ group, item })))}
            className="k-selected-scopes"
            size={12}
          >
            {({ group, item }) => (
              <div className="k-inline k-grant-picked" key={group + item.id}>
                <small>{labels[group]}</small>
                <span>{item.name}</span>
                <Btn
                  tip={'移除' + labels[group] + '「' + item.name + '」'}
                  disabled={busy}
                  disabledReason="正在处理读取范围"
                  className="icon"
                  onClick={() => onChange({ ...value, [group]: toggle(value[group], item) })}
                >
                  <X />
                </Btn>
              </div>
            )}
          </Paged>
          {!!value.documents.length && (
            <div className="k-inline k-grant-picked">
              <span>沿用旧授权中的 {value.documents.length} 份资料</span>
              <Btn
                tip="移除原有的单份资料授权"
                disabled={busy}
                disabledReason="正在处理读取范围"
                className="icon"
                onClick={() => onChange({ ...value, documents: [] })}
              >
                <X />
              </Btn>
            </div>
          )}
        </>
      )}
      <p className="k-hint">
        {value.all
          ? '含所有知识源、手动资料和以后新建的知识源及资料。'
          : manage
            ? '只可读取及新增带有所选标签的资料。'
            : '符合任一所选知识源或标签的资料均可读取，含后续新增资料。'}
      </p>
      <Option
        name="允许读取所选范围内的源码"
        checked={value.includeCode}
        disabled={busy}
        change={() => onChange({ ...value, includeCode: !value.includeCode })}
      />
      {pick && (
        <PickMany
          call={call}
          group={pick}
          initial={value[pick]}
          close={() => show(undefined)}
          apply={(items) => {
            onChange({ ...value, [pick]: items })
            show(undefined)
          }}
        />
      )}
    </div>
  )
}
