import { SessionUpload, useTransfer } from './SessionUpload'
import { RecentCitations } from './Lifecycle'
import { useEffect, useId, useState } from 'react'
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

type ContextProps = { call: Call; sessionId: string; close: () => void }
const tabs = ['doc', 'project', 'source', 'library'] as const
const names = { doc: '资料', project: '项目', source: '知识源', library: '知识库' }
const equals = (a: Row, b: Row) => a.kind === b.kind && a.libraryId === b.libraryId && a.id === b.id
function SessionChoices({
  call,
  sessionId,
  snapshot,
  close,
  saving,
  lock,
}: ContextProps & { snapshot: Row; saving: boolean; lock: (busy: boolean) => void }) {
  const [tab, setTab] = useState<(typeof tabs)[number]>('doc')
  const [queries, update] = useState({ library: '', source: '', doc: '', project: '' })
  const [baseVersion] = useState(snapshot.version)
  const [initial] = useState<Row[]>(() => snapshot.grants.flatMap((g: Row) => g.picked || []))
  const [picks, choose] = useState(initial)
  const [clear, revoke] = useState(false)
  const [strict, restrict] = useState<boolean>(snapshot.strict)
  const [bulk, loadingAll] = useState(false)
  const [view, show] = useState(false)
  const { control } = useTransfer(call, sessionId)
  const query = queries[tab]
  const { items, loading, pager, error, value, page } = usePages(call, 'grant.choices', {
    kind: tab,
    query,
    limit: 25,
  })
  const id = useId()
  const dirty = picks !== initial || clear || strict !== snapshot.strict
  const busy = bulk || saving || !!control
  function change(rows: Row[], add: boolean) {
    const next = picks.filter((p) => !rows.some((r) => equals(p, r)))
    if (add) {
      // A new batch takes priority. Previously associated items stay
      // accessible as background unless strict mode is active.
      if (!picks.some((p) => !initial.some((r) => equals(p, r))))
        for (let n = 0; n < next.length; n++) next[n] = { ...next[n], focus: false }
      next.push(...rows.map((r) => ({ ...r, focus: true })))
      revoke(false)
    }
    choose(next)
  }
  async function save() {
    if (dirty) {
      const groups = new Map<string, Row[]>()
      function append(p: Row, add: boolean) {
        const { libraryId, id, sourceId, sourceRevision, revision, kind, focus, code } = p
        if (!groups.has(libraryId)) groups.set(libraryId, [])
        groups.get(libraryId)!.push({
          item: {
            id,
            sourceId,
            sourceRevision: sourceRevision ?? undefined,
            revision: String(revision),
            kind,
            code: !!code,
          },
          add,
          focus,
        })
      }
      for (const p of picks) {
        const old = initial.find((r) => equals(p, r))
        if (!old || old.focus !== p.focus || old.code !== p.code) append(p, true)
      }
      for (const p of initial) if (!picks.some((r) => equals(p, r))) append(p, false)
      lock(true)
      try {
        await call('grant.pick', {
          sessionId,
          expectedRevision: baseVersion,
          strict,
          clear,
          groups: [...groups].map(([libraryId, changes]) => ({ libraryId, changes })),
        })
      } finally {
        lock(false)
      }
    }
    close()
  }
  const base = snapshot.grants.filter(
    (g: Row) => g.raw.all || g.sources?.length || g.tags?.length || g.documents?.length,
  )
  const extra = base.length > 0 && !clear
  const overlap =
    !clear &&
    initial.some(
      (p) =>
        p.covered &&
        !picks.some((q) => equals(p, q)) &&
        (extra || picks.some((q) => q.libraryId === p.libraryId && q.kind !== 'doc')),
    )
  function option(r: Row) {
    const selected = picks.find((p) => equals(p, r))
    const detail = [
      r.kind === 'library' ? '' : r.libraryName,
      r.source,
      !initial.length && r.recent ? '最近使用' : '',
      r.kind === 'doc' && r.code ? '源码' : '',
      r.status && r.status !== 'available' ? '不可用' : '',
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <div className="k-grant-upgrade" key={r.libraryId + r.kind + r.id}>
        <Option
          name={r.name}
          detail={detail}
          checked={!!selected}
          disabled={busy}
          change={() => change([r], !selected)}
        />
        {selected && (
          <Btn
            tip={(selected.focus ? '改为背景资料' : '优先参考') + '「' + r.name + '」'}
            aria-pressed={selected.focus}
            disabled={busy}
            disabledReason="正在处理读取范围"
            onClick={() => choose(picks.map((p) => (p === selected ? { ...p, focus: !p.focus } : p)))}
          >
            {selected.focus ? '优先' : strict ? '未参考' : '背景'}
          </Btn>
        )}
        {selected && ['library', 'source'].includes(r.kind) && (
          <Btn
            tip={(selected.code ? '不允许' : '允许') + '「' + r.name + '」读取源码'}
            aria-pressed={!!selected.code}
            disabled={busy}
            disabledReason="正在处理读取范围"
            onClick={() => choose(picks.map((p) => (p === selected ? { ...p, code: !p.code } : p)))}
          >
            {selected.code ? '含源码' : '仅文档'}
          </Btn>
        )}
        {selected && (
          <Btn
            className="icon"
            tip={'从会话移除「' + r.name + '」'}
            disabled={busy}
            disabledReason="正在保存会话选择"
            onClick={() => change([r], false)}
          >
            <X />
          </Btn>
        )}
      </div>
    )
  }
  return (
    <>
      <SessionUpload call={call} sessionId={sessionId} snapshot={snapshot} disabled={saving || dirty} />
      <div className="k-inline">
        <Btn tip="查看当前会话的读取范围" onClick={() => show(true)}>
          已关联 {picks.length} 项
        </Btn>
        <RecentCitations call={call} sessionId={sessionId} snapshot={snapshot} />
      </div>
      {snapshot.stale?.length > 0 && <p className="k-hint">{snapshot.stale.join('。')}</p>}
      <div className="k-grant-tabs" role="tablist" aria-label="选择范围">
        {tabs.map((k, n) => {
          const count = picks.filter((p) => p.kind === k).length
          return (
            <Btn
              key={k}
              role="tab"
              id={id + k}
              aria-controls={id + 'panel'}
              aria-selected={tab === k}
              tabIndex={tab === k ? 0 : -1}
              aria-label={names[k]}
              tip={'选择' + names[k]}
              disabled={bulk || saving}
              disabledReason="正在处理读取范围"
              onClick={() => setTab(k)}
              onKeyDown={(e) => {
                if (bulk || saving || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                e.preventDefault()
                const next =
                  tabs[
                    e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? tabs.length - 1
                        : (n + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length
                  ]
                setTab(next)
                document.getElementById(id + next)?.focus()
              }}
            >
              {names[k]}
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
          hint={'搜索' + names[tab]}
        />
        {tab === 'library' || tab === 'source' ? (
          <AllMatches
            call={call}
            kind={tab}
            query={query}
            total={value?.total}
            disabled={busy}
            lock={loadingAll}
            change={change}
          />
        ) : (
          <span className="k-hint">
            {tab === 'doc'
              ? '移出会话后，文件仍保存在库中。'
              : '项目包含该项目中的文档、源码和后续新增资料。'}
          </span>
        )}
        <div className="k-grant-list scroll" key={tab + page + ':' + query} aria-busy={loading}>
          {items.map(option)}
          {!items.length && !error && (
            <p role="status">{loading ? '正在读取…' : query ? '没有匹配项' : '暂无' + names[tab]}</p>
          )}
        </div>
        {pager}
      </div>
      {(tab === 'library' || tab === 'source') && (
        <p className="k-hint">所选范围包含后续新增资料，默认含源码，可单独关闭。</p>
      )}
      <Option name="仅参考所选资料" checked={strict} disabled={busy} change={() => restrict(!strict)} />
      <p className="k-hint">
        {strict
          ? '只检索标记为「优先」的资料。已有聊天内容仍会保留。'
          : '优先参考本次选择，必要时补充其他已授权资料。'}
      </p>
      {overlap ? (
        <p role="status" className="k-scope-alert">
          移出的资料仍可通过其他授权读取。可开启「仅参考所选资料」并设其他范围为背景。
        </p>
      ) : (
        extra && <p className="k-hint">已保留「使用权限」中的其他授权。可在读取范围中核对。</p>
      )}
      <footer>
        <Btn
          tip="清空当前会话的全部知识库选择"
          disabled={busy || (!picks.length && !extra)}
          disabledReason={busy ? '正在处理读取范围' : '当前会话没有选择资料'}
          onClick={() => {
            choose([])
            revoke(true)
            restrict(false)
          }}
        >
          全部撤权
        </Btn>
        <Btn tip="取消更改" disabled={saving} disabledReason="正在处理读取范围" onClick={close}>
          取消
        </Btn>
        <Save run={save} disabled={busy} disabledReason="正在处理读取范围" tip="保存选择">
          保存
        </Save>
      </footer>
      {view && (
        <Modal title="当前会话的读取范围" close={() => show(false)}>
          <div className="scroll k-grant-list">
            {picks.map(option)}
            {extra &&
              base.map((g: Row) => (
                <p key={g.libraryId}>
                  其他授权 · {g.name} · {scopeLabel(g)}
                  {g.raw.includeCode ? ' · 含源码' : ''}
                </p>
              ))}
            {!picks.length && !extra && <p>未选择资料</p>}
          </div>
          <Btn tip="返回会话选择" onClick={() => show(false)}>
            返回
          </Btn>
        </Modal>
      )}
    </>
  )
}
export function ConversationGrant(props: ContextProps) {
  const { tick } = useTransfer(props.call, props.sessionId)
  const { value, error } = useData(props.call, 'grant.session', { sessionId: props.sessionId }, tick)
  const [saving, lock] = useState(false)
  const [latest, update] = useState<Row>()
  useEffect(() => {
    if (!value) return
    const c = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const next = await props
        .call('grant.summary', { sessionId: props.sessionId }, c.signal)
        .catch(() => undefined)
      if (c.signal.aborted) return
      if (next) update({ ...next, initial: value })
      timer = setTimeout(refresh, next?.pending ? 1800 : 6000)
    }
    timer = setTimeout(refresh, value.pending ? 1500 : 6000)
    return () => {
      c.abort()
      clearTimeout(timer)
    }
  }, [value, props.sessionId, props.call])
  const status = latest?.initial === value ? latest : value
  return (
    <Modal
      title="会话知识库"
      className="k-grant-dialog"
      description="添加的文件会保存在库中。检索片段可能发送给会话模型。"
      close={() => {
        if (!saving) props.close()
      }}
    >
      {error ? (
        <span role="alert">{error}</span>
      ) : value ? (
        <>
          <span role="status">
            {status.tools.includes('knowledge_search') && status.tools.includes('knowledge_read')
              ? status.count + ' 份可用'
              : value.grants.length
                ? value.strict && !value.grants.some((g: Row) => g.focus)
                  ? '严格模式下未选资料'
                  : '会话工具不可用，请检查模型或工具设置'
                : '未选择资料'}
          </span>
          {!!status.partial && <small>其中 {status.partial} 份仅部分可用，不能核对全文。</small>}
          {!!status.pending && <small>{status.pending} 份暂不可用，请在库中查看处理进度。</small>}
          {!!status.offline && <small>{status.offline} 个库已离线。</small>}
          <SessionChoices {...props} snapshot={value} saving={saving} lock={lock} />
        </>
      ) : (
        <p role="status">正在读取…</p>
      )}
    </Modal>
  )
}
