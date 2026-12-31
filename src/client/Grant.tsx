import {SessionUpload,useTransfer} from './SessionUpload'
import { RecentCitations } from './Lifecycle'
import { useId, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Btn, Modal } from '../ui'
import { Filter, Paged, Save, useData, usePages, type Call, type Row } from './common'

type Entry = { id: string; name: string; removed?: boolean }
type Choice = { all: boolean; sources: Entry[]; tags: Entry[]; documents: Entry[]; includeCode: boolean }
type Group = 'sources' | 'tags'
type Draft = Record<string, Choice>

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
        tip={'全选所有页' + (filtered ? '匹配的' : '当前的') + target}
        run={() => apply(true)}
      >
        {filtered ? '全选匹配项' : '全选'}
      </Save>
      <Save
        className=""
        disabled={disabled || !total}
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
        <Btn tip="确认选择" disabled={busy} className="primary" onClick={() => apply(chosen)}>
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
              <Btn key={group} disabled={busy} tip={'选' + labels[group]} onClick={() => show(group)}>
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

type ContextProps = { call: Call; sessionId: string; close: () => void }
function SessionChoices({
  call,
  sessionId,
  snapshot,
  close,
  saving,
  lock,
}: ContextProps & {
  snapshot: Row
  saving: boolean
  lock: (busy: boolean) => void
}) {
  const [tab, setTab] = useState<Tab|'doc'>('doc')
  const [docs, setDocs]=useState<Row[]>(()=>snapshot.grants.flatMap((g:Row)=>g.picked||[]))
  const initialDocs:Row[]=snapshot.grants.flatMap((g:Row)=>g.picked||[])
  const has=(docs:Row[],r:Row)=>docs.some(d=>d.libraryId===r.libraryId&&d.id===r.id)
  const dirty=docs.some(d=>!has(initialDocs,d))||initialDocs.some(d=>!has(docs,d))
  const [queries, update] = useState({ library: '', source: '', doc:'' })
  const [original] = useState<Draft>(() =>
    Object.fromEntries(snapshot.grants.map((g: Row) => [g.libraryId, selected(g)])),
  )
  const [changes, setChanges] = useState<Draft>({})
  const grants = { ...original, ...changes }
  const id = useId()
  const library = tab === 'library'
  const query = queries[tab]
  const [bulk, loadingAll] = useState(false)
  const { items, loading, pager, error, value, page } = usePages(call, 'grant.choices', {
    kind: tab,
    query,
    limit: 25,
  })
  function changeAll(matches: Match[], add: boolean) {
    const next = { ...changes }
    if (library) {
      for (const { id } of matches) next[id] = { ...(grants[id] || selected()), all: add }
    } else {
      const grouped = new Map<string, Entry[]>()
      for (const row of matches) {
        const l = row.libraryId
        if (grants[l]?.all) continue
        if (!grouped.has(l)) grouped.set(l, [])
        grouped.get(l)!.push(row)
      }
      for (const [l, entries] of grouped) {
        const choice = grants[l] || selected()
        next[l] = { ...choice, sources: updateMatches(choice.sources, entries, add) }
      }
    }
    setChanges(next)
  }
  const entries = Object.values(grants)
  const full = entries.filter((v) => v.all).length
  const partial = entries.filter((v) => !v.all)
  const sources = partial.reduce((n, v) => n + v.sources.filter((s) => !s.removed).length, 0)
  const kept = partial.some((v) => v.tags.length || v.documents.length || v.sources.some((s) => s.removed))
  function change(libraryId: string, choice: Choice) {
    setChanges((current) => ({ ...current, [libraryId]: choice }))
  }
  async function save() {
    const edits = Object.entries(changes).flatMap(([libraryId, choice]) => {
      const raw = serialize(choice)
      if (JSON.stringify(raw) === JSON.stringify(serialize(original[libraryId] || selected()))) return []
      return [
        {
          libraryId,
          expectedRevision:
            snapshot.versions?.[libraryId] ??
            snapshot.grants.find((g: Row) => g.libraryId === libraryId)?.version ??
            0,
          raw,
        },
      ]
    })
    if (dirty) {
      const groups = new Map<string, Row[]>()
      function append({libraryId,id,sourceId,revision}: Row, add:boolean) {
        if(!groups.has(libraryId))groups.set(libraryId,[])
        groups.get(libraryId)!.push({item:{id,sourceId,revision,kind:'doc'},add})
      }
      for(const d of docs)if(!has(initialDocs,d))append(d,true)
      for(const d of initialDocs)if(!has(docs,d))append(d,false)
      lock(true)
      try {
        await call('grant.pick',{sessionId,expectedRevision:snapshot.version,groups:[...groups].map(([libraryId,changes])=>({libraryId,changes}))})
      }finally{lock(false)}
    }
    if (edits.length) {
      lock(true)
      try {
        await call('grant.batch', { sessionId, changes: edits })
      } finally {
        lock(false)
      }
    }
    close()
  }
  return (
    <>
      <SessionUpload call={call} sessionId={sessionId} snapshot={snapshot} disabled={saving||dirty||Object.keys(changes).length>0}/>
      <RecentCitations call={call} sessionId={sessionId} snapshot={snapshot} />
      <div className="k-grant-tabs" role="tablist" aria-label="选择范围">
        {(['doc','library', 'source'] as const).map((k) => {
          const title = k==='doc'?'资料': k === 'library' ? '知识库' : '知识源'
          const count = k==='doc'?docs.length:k === 'library' ? full : sources
          return (
            <Btn
              key={k}
              role="tab"
              id={id + k}
              aria-controls={id + 'panel'}
              aria-selected={tab === k}
              tabIndex={tab === k ? 0 : -1}
              aria-label={title}
              tip={'选择' + title}
              disabled={bulk || saving}
              onClick={() => setTab(k)}
              onKeyDown={(e) => {
                if (bulk || saving) return
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                e.preventDefault()
                const next =
                  e.key === 'Home' ? 'library' : e.key === 'End' ? 'source' : library ? 'source' : 'library'
                setTab(next)
                document.getElementById(id + next)?.focus()
              }}
            >
              {title}
              {count > 0 && <small aria-hidden>{count}</small>}
            </Btn>
          )
        })}
      </div>
      <div role="tabpanel" id={id + 'panel'} aria-labelledby={id + tab} className="k-grant-panel">
        <Filter
          query={query}
          disabled={bulk || saving}
          set={(q) => update({ ...queries, [tab]: q })}
          hint={tab==='doc'?'搜索资料':library ? '搜索知识库' : '搜索知识源'}
        />
        {tab==='doc'?<span className="k-hint">选中资料仅关联本会话，移出后仍保存在库中。</span>:<AllMatches
          call={call}
          kind={tab}
          query={query}
          total={value?.total}
          disabled={bulk || saving}
          lock={loadingAll}
          change={changeAll}
        />}
        <div className="k-grant-list scroll" key={tab + page + ':' + query} aria-busy={loading}>
          {items.map((r) => {
            if(tab==='doc')return <Option key={r.libraryId+r.id} name={r.name} detail={[r.libraryName,r.source,r.code?'源码':'',r.status!=='available'?'不可用':''].filter(Boolean).join(' · ')} checked={has(docs,r)} disabled={saving} change={()=>setDocs(has(docs,r)?docs.filter(d=>!has([d],r)):[...docs,r])} />
            const l = library ? r.id : r.libraryId
            const choice = grants[l] || selected()
            const covered = !library && choice.all
            const option = (
              <Option
                key={l + ':' + r.id}
                name={r.name}
                detail={library ? undefined : r.libraryName + (covered ? ' · 已选整库' : '')}
                disabled={saving || bulk || covered}
                checked={choice.all || (!library && choice.sources.some((v) => v.id === r.id))}
                change={() =>
                  change(
                    l,
                    library
                      ? { ...choice, all: !choice.all }
                      : { ...choice, sources: toggle(choice.sources, { id: r.id, name: r.name }) },
                  )
                }
              />
            )
            // A legacy scope can be re-confirmed without selecting the entire
            // library. Never write a grant just because it appeared in a list.
            if (!library) return option
            return (
              <div key={l} className="k-grant-upgrade">
                {option}
                {serialize(choice) && (
                  <Btn
                    tip={(choice.includeCode ? '取消授权' : '授权') + '「' + r.name + '」读取源码'}
                    aria-pressed={choice.includeCode}
                    disabled={saving || bulk}
                    onClick={() => change(l, { ...choice, includeCode: !choice.includeCode })}
                  >
                    {choice.includeCode ? '含源码' : '允许源码'}
                  </Btn>
                )}
              </div>
            )
          })}
          {!items.length && !error && (
            <p role="status">
              {loading
                ? '正在读取…'
                : query
                  ? '没有匹配项'
                  : library
                    ? '还没有知识库，请先在侧栏创建。'
                    : tab==='doc'?'还没有资料，请添加文件。':'暂无知识源'}
            </p>
          )}
        </div>
        {pager}
      </div>
      <p className="k-hint">
        {tab==='doc'?'已选资料的原文片段可能发送给会话模型。':library
          ? '全选覆盖当前匹配的库。整库含所有知识源、手动资料和今后新增内容。'
          : '全选覆盖当前匹配的知识源，含今后同步的资料。已选整库时，请先在「知识库」取消。'}
      </p>
      {kept && <p className="k-hint">保留「使用权限」中的其他授权，清空选择将一并撤销。</p>}
      <footer>
        <Btn
          tip="清空当前会话的全部知识库选择"
          disabled={saving || bulk || (!full && !sources && !kept && !docs.length)}
          onClick={() => {setDocs([]);
            setChanges(
              Object.fromEntries(
                Object.keys(grants).map((key) => [
                  key,
                  { ...selected(), includeCode: grants[key].includeCode },
                ]),
              ),
            )}
          }
        >
          清空选择
        </Btn>
        <Btn tip="取消更改" disabled={saving} onClick={close}>
          取消
        </Btn>
        <Save run={save} disabled={bulk} tip="保存选择">
          保存
        </Save>
      </footer>
    </>
  )
}
export function ConversationGrant(props: ContextProps) {
  const {tick:epoch}=useTransfer(props.call,props.sessionId)
  const { value, error } = useData(props.call, 'grant.session', { sessionId: props.sessionId },epoch)
  const [saving, lock] = useState(false)
  return (
    <Modal
      title="会话知识库"
      className="k-grant-dialog"
      description="会话可检索和连续阅读。新授权默认含源码，片段可能发送给会话模型。旧授权请在「知识库」中点选允许源码。"
      close={() => {
        if (!saving) props.close()
      }}
    >
      {error ? (
        <span role="alert">{error}</span>
      ) : value ? (
        <>

        <span role="status">{value.tools.includes('knowledge_search')&&value.tools.includes('knowledge_read')?value.count+' 份可用':value.grants.length?'当前会话工具不可用':'未选择资料'}</span>
        <SessionChoices {...props} snapshot={value} saving={saving} lock={lock} />
        </>
      ) : (
        <p role="status">正在读取…</p>
      )}
    </Modal>
  )
}
