import { fileTypes, importFile, autoImageNotice, checkImagePolicy, hasMedia } from './upload'
import { useState, useRef, useEffect } from 'react'
import { trashRetention } from '../shared/retention'
import { Ellipsis } from 'lucide-react'
import { Btn, Input, Menu, Modal, Textarea } from '../ui'
import { size, useData, Choose, Filter, Save, usePages, type Row, type Shared } from './common'

export const lifecycleLabels: Row = {
  archived: '已归档',
  expired: '已过期',
  replaced: '已被替代',
  excluded: '已排除',
}
function localDate(value: number) {
  if (!value) return ''
  const d = new Date(value)
  return new Date(value - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
export function endDate(value: string) {
  if (!value) return 0
  const d = new Date(value + 'T00:00:00')
  return d.setDate(d.getDate() + 1)
}
type Actions = Pick<Shared, 'call' | 'refresh' | 'notify'> & { data: Row; close: () => void }
export function Lifecycle({ data: d, call, refresh, notify, close }: Actions) {
  const [modal, show] = useState('')
  const a = d.lifecycle
  const update = { id: d.id, expectedRevision: d.version }
  const [file, pick] = useState<File>(),
    [body, type] = useState(d.text || '')
  const policy = useData(call, modal === 'file' && file && hasMedia(file) ? 'media.policy' : '', {
    sourceId: 'manual',
  })
  const documentAction = (label: string, op: string, message: string) => ({
    label,
    action: () =>
      void call(op, update).then(
        () => {
          refresh()
          notify(message)
        },
        (e) => notify(e.message),
      ),
  })
  const [date, set] = useState(a.expires ? localDate(a.expires - 1) : '')
  const [query, search] = useState('')
  const { items, pager } = usePages(call, modal === 'replacement' ? 'browse.list' : '', {
    onlyAvailable: true,
    verified: true,
    query,
    limit: 20,
  })
  const cancel = () => show('')
  async function manage(options: Row) {
    await call('item.manage', { id: d.id, expectedRevision: d.version, ...options })
    cancel()
    if (options.remove) {
      close()
      notify(
        a.ownership === 'managed' ? '已移至回收站，30 天内可恢复' : '已排除，原件保留。可在筛选中重新收录。',
      )
    }
    refresh()
  }
  const action = (label: string, options: Row) => ({
    label,
    action: () => void manage(options).catch((e) => notify(e.message)),
  })
  return (
    <div className="k-inline">
      <Menu
        tip="管理资料有效性与收录"
        items={[
          ...(d.selectedRevision && d.sourceId === 'manual'
            ? [
                {
                  label: d.managed ? '更新托管原件' : '更新正文',
                  action: () => show(d.managed ? 'file' : 'text'),
                },
                ...(d.rollback ? [documentAction('恢复上一版', 'doc.rollback', '已恢复上一版')] : []),
              ]
            : []),
          ...(d.selectedRevision && a.ownership === 'synced' && !d.code && d.text
            ? [documentAction('独立保存正文', 'doc.copy', '已独立保存，原资料仍跟随知识源')]
            : []),
          action(a.archived ? '取消归档' : '归档', { archived: !a.archived }),
          { label: '有效性', action: () => show('validity') },
          action('移除', { remove: true }),
        ]}
      >
        <Ellipsis />
        管理资料
      </Menu>
      <span className="k-hint">{a.ownership === 'managed' ? '托管资料' : '同步资料'}</span>
      {!!a.archived && <span className="k-hint">已归档</span>}
      {!!a.replacement && <span className="k-hint">已被替代</span>}
      {(a.base === 'expired' || (a.expires > 0 && a.expires <= Date.now())) && (
        <span className="k-hint">已过期</span>
      )}
      {a.base === 'expired' && <span className="k-hint">来源已声明失效</span>}
      {a.expires > Date.now() && <span className="k-hint">有效至 {localDate(a.expires - 1)}</span>}
      {modal === 'validity' && (
        <Modal
          title="资料有效性"
          description="归档、过期或被替代的资料不参与默认问答。解除一项不影响其余限制。"
          close={cancel}
        >
          {!!a.expires && (
            <Save tip="清除有效期" run={() => manage({ expires: 0 })}>
              清除有效期
            </Save>
          )}
          {a.base !== 'expired' && (!a.expires || a.expires > Date.now()) && (
            <Save tip="标记过期" run={() => manage({ expires: Date.now() })}>
              标记过期
            </Save>
          )}
          {a.base !== 'expired' && (
            <Btn tip="设置有效期" onClick={() => show('date')}>
              设置有效期
            </Btn>
          )}
          {!!a.replacement && (
            <Save tip="取消替代" run={() => manage({ replacement: '' })}>
              取消替代
            </Save>
          )}
          <Btn tip="指定新版" onClick={() => show('replacement')}>
            指定新版
          </Btn>
        </Modal>
      )}
      {modal === 'file' && (
        <Modal
          title="更新托管原件"
          close={cancel}
          description="验证后替换当前版本，沿用已有标签和访问范围，可回退一次。"
        >
          <input
            type="file"
            accept={fileTypes}
            aria-label="选择新版原件"
            onChange={(e) => pick(e.target.files?.[0])}
          />
          {policy.value && <p className="k-hint">{autoImageNotice(policy.value)}</p>}
          <Save
            tip="验证并更新原件"
            disabled={!file}
            disabledReason="请先选择文件"
            run={async () => {
              if (!file) return
              if (hasMedia(file))
                await checkImagePolicy(call, d.libraryId, policy.value, new AbortController().signal)
              const result = await importFile(call, d.libraryId, file, { update })
              if (result.duplicate) notify('原件未变化')
              cancel()
              refresh()
            }}
          >
            更新
          </Save>
        </Modal>
      )}
      {modal === 'text' && (
        <Modal title="更新正文" close={cancel} description="沿用已有标签和访问范围，可回退一次。">
          <Textarea aria-label="新版正文" value={body} onChange={(e) => type(e.target.value)} />
          <Save
            tip="保存新版正文"
            disabled={!body.trim() || body === d.text}
            disabledReason="请输入新的正文"
            run={async () => {
              await call('doc.update', {
                ...update,
                title: d.title,
                text: body,
                requestId: crypto.randomUUID(),
              })
              cancel()
              refresh()
            }}
          >
            保存
          </Save>
        </Modal>
      )}
      {modal === 'date' && (
        <Modal
          title="设置有效期"
          description="截止日当天仍有效。到期后退出默认问答，仍可从资料列表查阅。"
          close={cancel}
        >
          <Input
            type="date"
            aria-label="有效期截止日"
            data-tip="选择有效期截止日期"
            value={date}
            onChange={(e) => set(e.target.value)}
          />
          <Save
            disabled={!date}
            disabledReason="请先选择日期"
            tip="保存有效期"
            run={() => manage({ expires: endDate(date) })}
          >
            保存
          </Save>
        </Modal>
      )}
      {modal === 'replacement' && (
        <Modal
          title="指定新版"
          description="当前资料退出默认问答。新版沿用其自身的标签和访问权限。"
          close={cancel}
        >
          <Filter query={query} set={search} hint="搜索可用资料" />
          <div className="k-choices scroll">
            {items
              .filter((r) => r.id !== d.id)
              .map((r) => (
                <Btn
                  key={r.id}
                  className="nav"
                  tip={'由「' + r.title + '」替代'}
                  onClick={() =>
                    void manage({ replacement: r.id, revision: r.version }).catch((e) => notify(e.message))
                  }
                >
                  <span className="k-truncate">
                    {r.title} · {r.source || '手动添加'}
                  </span>
                </Btn>
              ))}
            {!items.some((r) => r.id !== d.id) && <p className="k-hint">没有可用新版。可先添加新资料。</p>}
          </div>
          {pager}
        </Modal>
      )}
    </div>
  )
}
export function clearFilters(rule: Row): Row {
  return rule.fixedSource
    ? { kind: 'doc', fixedSource: true, sourceId: rule.sourceId, sourceName: rule.sourceName }
    : { kind: 'doc' }
}

const choices: Record<string, Row> = {
  validity: { current: '当前可用', soon: '30 天内到期', expired: '已过期', replaced: '已被替代' },
  ownership: { managed: '托管资料', synced: '同步资料' },
  state: { recent: '最近 7 天', untagged: '无标签' },
  content: { docs: '文档', code: '代码' },
}
const conditions: Row = {
  archive: '已归档',
  unused: '从未使用',
  duplicate: '重复正文',
  conflict: '同名内容冲突',
  offline: '来源异常',
  issue: '需要处理',
  excluded: '已排除',
}
const dates: Row = { updatedSince: '更新起始日', usedBefore: '最后使用不晚于', expiresBefore: '有效期不晚于' }

export function filterLabels(r: Row) {
  const labels: Row = {}
  if (r.sourceId && !r.fixedSource)
    labels.sourceId = r.sourceId === 'manual' ? '手动添加' : r.sourceName || '所选来源'
  for (const k of Object.keys(choices)) if (r[k]) labels[k] = choices[k][r[k]]
  for (const k of Object.keys(conditions)) if (r[k]) labels[k] = conditions[k]
  for (const k of Object.keys(dates))
    if (r[k]) labels[k] = dates[k] + ' ' + localDate(r[k] - (k === 'updatedSince' ? 0 : 1))
  if (r.minMB) labels.minMB = '至少 ' + r.minMB + ' MiB'
  if (r.format) labels.format = '格式 ' + r.format
  if (r.projectId) labels.projectId = '指定项目'
  return labels
}

export function LifecycleFilters({
  call,
  rule: r,
  apply,
}: {
  call: Shared['call']
  rule: Row
  apply: (r: Row) => void
}) {
  const [source, choose] = useState(false)
  const patch = (key: string, value: unknown) =>
    apply({
      ...r,
      [key]: value || undefined,
      ...(key === 'usedBefore' ? { unused: undefined } : key === 'unused' ? { usedBefore: undefined } : {}),
    })
  const check = (key: string) => (
    <label className="k-inline" key={key}>
      <input type="checkbox" checked={!!r[key]} onChange={(e) => patch(key, e.target.checked)} />
      {conditions[key]}
    </label>
  )
  const select = (key: string, label: string) => (
    <label>
      {label}
      <select
        aria-label={label}
        data-tip={'按' + label + '筛选'}
        value={r[key] || ''}
        onChange={(e) => patch(key, e.target.value)}
      >
        <option value="">全部</option>
        {Object.entries(choices[key]).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <div className="k-doc-filters scroll">
      <div className="k-inline">
        {!r.fixedSource && (
          <>
            <Btn tip="选择筛选知识源" onClick={() => choose(true)}>
              {r.sourceName || '选择知识源'}
            </Btn>
            <Btn
              tip="只看手动添加"
              aria-pressed={r.sourceId === 'manual'}
              onClick={() =>
                apply({
                  ...r,
                  sourceId: r.sourceId === 'manual' ? undefined : 'manual',
                  sourceName: undefined,
                  projectId: undefined,
                })
              }
            >
              手动添加
            </Btn>
          </>
        )}
        {select('validity', '有效性')}
        {check('archive')}
        {check('issue')}
        <label>
          文件格式
          <Input
            maxLength={32}
            placeholder="如 PDF"
            value={r.format || ''}
            onChange={(e) => patch('format', e.target.value)}
          />
        </label>
      </div>
      <details>
        <summary data-tip="按保管方式、大小、时间和重复情况筛选">更多条件</summary>
        <div className="k-inline">
          {select('ownership', '保管方式')}
          <label>
            最小大小（MiB）
            <Input
              type="number"
              min={0}
              step="any"
              value={r.minMB || ''}
              onChange={(e) => patch('minMB', Math.max(0, Number(e.target.value)))}
            />
          </label>
          {Object.keys(dates).map((key) => (
            <label key={key}>
              {dates[key]}
              <Input
                type="date"
                data-tip={'选择日期 · ' + dates[key]}
                value={r[key] ? localDate(r[key] - (key === 'updatedSince' ? 0 : 1)) : ''}
                onChange={(e) =>
                  patch(
                    key,
                    key === 'updatedSince'
                      ? Date.parse(e.target.value + 'T00:00:00')
                      : endDate(e.target.value),
                  )
                }
              />
            </label>
          ))}
          {['unused', 'duplicate', 'conflict', 'offline'].map(check)}
        </div>
      </details>
      {source && (
        <Choose
          title="选择知识源"
          op="source.list"
          call={call}
          close={() => choose(false)}
          select={(v) => {
            apply({ ...r, sourceId: v.id, sourceName: v.name, projectId: undefined })
            choose(false)
          }}
        />
      )}
    </div>
  )
}

export function Trash({
  call,
  close,
  done,
}: {
  call: Shared['call']
  close: () => void
  done: (id: string) => void
}) {
  const [query, set] = useState(''),
    [original, filter] = useState(''),
    [order, sort] = useState('desc')
  const [offset, page] = useState(0),
    [epoch, tick] = useState(0)
  const [selected, choose] = useState<Row[]>([]),
    [purge, ask] = useState<Row>()
  const [summary, report] = useState<Row>(),
    [busy, working] = useState(false)
  const { value, error } = useData(call, 'trash.list', { query, offset, original, order }, epoch)
  const last = useRef<Row>(undefined)
  if (value) last.current = value
  const data = error ? undefined : value || last.current
  const items: Row[] = data?.items || [],
    groups: Row[] = data?.groups || []
  const key = (p: Row) => p.libraryId + '/' + p.id
  const checked = new Set(selected.map(key))
  const all = items.length > 0 && items.every((p) => checked.has(key(p)))
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (value && !value.items.length && offset) page(Math.max(0, offset - 50))
  }, [offset, value])
  function reset() {
    page(0)
    choose([])
    report(undefined)
    list.current?.scrollTo(0, 0)
  }
  function select(rows: Row[], add: boolean) {
    const keys = new Set(rows.map(key))
    choose((old) =>
      add ? [...old.filter((r) => !keys.has(key(r))), ...rows] : old.filter((r) => !keys.has(key(r))),
    )
  }
  async function snapshot(library: string) {
    const rows: Row[] = []
    for (;;) {
      const batch = await call('trash.list', { original: library, selection: true, offset: rows.length })
      rows.push(...batch.items)
      if (!batch.more) return rows
    }
  }
  async function submit(rows: Row[], remove = false) {
    ask(undefined)
    working(true)
    const failures = new Set<string>(),
      libraries = new Set<string>()
    let count = 0
    try {
      for (let n = 0; n < rows.length; n += 100) {
        const result = await call('trash.batch', {
          rows: rows.slice(n, n + 100).map(({ libraryId, id, version }) => ({ libraryId, id, version })),
          purge: remove,
          confirmed: remove,
        })
        for (const r of result) {
          if (r.error) failures.add(r.error)
          else {
            count++
            libraries.add(r.libraryId)
          }
        }
        report({ text: '已处理 ' + Math.min(n + 100, rows.length) + ' / ' + rows.length })
      }
    } catch (e: any) {
      failures.add(e.message)
    } finally {
      report({
        text:
          (remove ? '已永久删除 ' : '已恢复 ') + count + ' 份' + (remove ? '，无引用文件将在后台释放' : ''),
        library: !remove && libraries.size === 1 ? [...libraries][0] : undefined,
        error: failures.size
          ? '还有 ' + (rows.length - count) + ' 份未处理。' + [...failures].join('。')
          : undefined,
      })
      select(rows, false)
      working(false)
      tick((x) => x + 1)
    }
  }
  return (
    <Modal
      title="回收站"
      className="k-trash"
      close={close}
      description="托管资料保留 30 天。恢复不重连已移除来源，也不恢复已撤销的授权。"
    >
      <div className="k-inline">
        <Filter
          hint="搜索已移除的资料"
          query={query}
          set={(v) => {
            set(v)
            reset()
          }}
        />
        <select
          aria-label="按原库筛选"
          value={original}
          onChange={(e) => {
            filter(e.target.value)
            reset()
          }}
        >
          <option value="">全部原库</option>
          {groups.map((g) => (
            <option key={g.libraryId} value={g.libraryId}>
              {g.name}
              {g.deleted ? '（已移除）' : ''} · {g.count}
            </option>
          ))}
          {original && !groups.some((g) => g.libraryId === original) && (
            <option value={original}>当前库已清空</option>
          )}
        </select>
        <select
          aria-label="按移除时间排序"
          value={order}
          onChange={(e) => {
            sort(e.target.value)
            page(0)
            list.current?.scrollTo(0, 0)
          }}
        >
          <option value="desc">最近移除优先</option>
          <option value="asc">最早移除优先</option>
        </select>
      </div>
      {summary && (
        <div className="k-inline" role="status">
          {summary.text}
          {summary.error && <span role="alert">{summary.error}</span>}
          {summary.library && (
            <Btn tip="打开恢复的知识库" onClick={() => done(summary.library)}>
              打开知识库
            </Btn>
          )}
        </div>
      )}
      {(!!items.length || !!selected.length) && (
        <div className="k-inline">
          <label>
            <input
              type="checkbox"
              aria-label="选择本页回收站资料"
              checked={all}
              disabled={!value || busy}
              onChange={(e) => select(items, e.target.checked)}
            />{' '}
            本页
          </label>
          {!!selected.length && (
            <>
              <Save tip="恢复所选资料" disabled={!value || busy} run={() => submit(selected)}>
                恢复 {selected.length} 份
              </Save>
              <Btn
                tip="永久删除所选资料"
                className="k-danger"
                disabled={!value || busy}
                onClick={() => ask({ rows: selected })}
              >
                永久删除所选
              </Btn>
            </>
          )}
          {!query && !original && !selected.length && (
            <Save
              className="k-danger"
              tip="清空回收站"
              disabled={!value || busy}
              run={async () => ask({ rows: await snapshot(''), all: true })}
            >
              清空回收站
            </Save>
          )}
        </div>
      )}
      <div className="scroll k-choices" ref={list}>
        {!query &&
          groups
            .filter((g) => g.deleted && (!original || g.libraryId === original))
            .map((g) => (
              <div className="k-inline" key={g.libraryId}>
                <strong>{g.name}（已移除）</strong>
                <Save
                  tip={'恢复已移除库「' + g.name + '」的全部托管资料'}
                  disabled={!value || busy}
                  run={async () => submit(await snapshot(g.libraryId))}
                >
                  恢复全部 {g.count} 份
                </Save>
              </div>
            ))}
        {items.map((p) => (
          <div className="k-inline" key={key(p)}>
            <label>
              <input
                type="checkbox"
                aria-label={'选择「' + p.title + '」'}
                disabled={!value || busy}
                checked={checked.has(key(p))}
                onChange={(e) => select([p], e.target.checked)}
              />{' '}
              {p.title}
              <div className="k-hint">
                {p.libraryName}
                {!!p.deleted && '（库已移除）'} · {size(p.size)} ·{' '}
                {p.removed
                  ? localDate(p.removed) +
                    ' 移除 · 剩余 ' +
                    Math.ceil((p.removed + trashRetention - Date.now()) / 86400000) +
                    ' 天'
                  : '旧版移除记录，长期保护'}
              </div>
            </label>
            <Save tip={'恢复「' + p.title + '」'} disabled={!value || busy} run={() => submit([p])}>
              恢复
            </Save>
            <Btn
              className="k-danger"
              tip={'永久删除「' + p.title + '」'}
              disabled={!value || busy}
              onClick={() => ask({ rows: [p] })}
            >
              永久删除
            </Btn>
          </div>
        ))}
        {error || (!data ? '读取中…' : !items.length ? '没有待恢复的资料' : '')}
      </div>
      {(!!offset || data?.more) && (
        <footer>
          {offset > 0 && (
            <Btn tip="上一页" onClick={() => page(offset - 50)}>
              上一页
            </Btn>
          )}
          {data?.more && (
            <Btn tip="下一页" onClick={() => page(offset + 50)}>
              下一页
            </Btn>
          )}
        </footer>
      )}
      {purge && (
        <Modal
          title={purge.all ? '清空全部知识库的回收站？' : '永久删除资料？'}
          description={
            (purge.rows.length === 1
              ? '「' + purge.rows[0].title + '」'
              : purge.rows.length + ' 份托管资料') + '将无法恢复。共享文件仍会保留。'
          }
          close={() => ask(undefined)}
        >
          <Save className="k-danger" tip="确认永久删除" run={() => submit(purge.rows, true)}>
            永久删除
          </Save>
        </Modal>
      )}
    </Modal>
  )
}

export function RecentCitations({
  call,
  snapshot,
  sessionId,
}: {
  call: Shared['call']
  snapshot: Row
  sessionId: string
}) {
  const [list, show] = useState(false),
    [hit, select] = useState<Row>(),
    [message, notify] = useState('')
  const [expanded, expand] = useState(false)
  const hits: Row[] = snapshot.hits?.length ? snapshot.hits : snapshot.localHits || []
  const context = { libraryId: hit?.libraryId, sessionId, ticket: hit?.ticket, docId: hit?.id }
  const { value, error } = useData(call, hit ? 'grant.citation' : '', { ...context, expanded })
  const scoped: Shared['call'] = async (op, input, signal) => {
    const result = await call(
      op === 'item.manage' ? 'citation.manage' : 'citation.choices',
      { ...input, ...context },
      signal,
    )
    if (op === 'item.manage') notify(input?.archived ? '已归档，已退出默认问答' : '资料已更新')
    return result
  }
  if (!hits.length) return null
  return (
    <>
      <Btn tip="查看本轮引用" onClick={() => show(true)}>
        本轮引用（{hits.length}）
      </Btn>
      {list && (
        <Modal title="本轮引用" close={() => show(false)}>
          <p className="k-hint">
            {snapshot.hits?.length ? '工具命中 · 请对照回答核实实际引用' : '本机候选 · 尚无工具命中'}
          </p>
          <div className="scroll k-choices">
            {hits.map((r) => (
              <Btn
                key={r.ticket}
                className="nav"
                tip={'核对引用「' + r.title + '」'}
                onClick={() => {
                  select(r)
                  expand(false)
                  notify('')
                }}
              >
                <span className="k-truncate">
                  {r.title} · {r.locator}
                  {snapshot.cited?.includes(r.label) ? ' · 回答引用 ' + r.label : ''}
                </span>
              </Btn>
            ))}
          </div>
          {hit && (
            <Modal title={hit.title} close={() => select(undefined)}>
              {message || error ? (
                <p role="status">{message || error}</p>
              ) : value ? (
                <>
                  <p className="k-hint">
                    {[
                      value.source,
                      value.relativePath,
                      value.locator,
                      /视觉解析|模型转写/.test(value.locator)
                        ? '模型解读'
                        : /文字识别/.test(value.locator)
                          ? 'OCR 文字'
                          : '原文',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="scroll" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {value.before}
                    <mark>{value.quote}</mark>
                    {value.after}
                  </p>
                  <Btn tip={expanded ? '收起上下文' : '展开上下文'} onClick={() => expand(!expanded)}>
                    {expanded ? '收起上下文' : '展开上下文'}
                  </Btn>
                  <Lifecycle data={value} call={scoped} close={() => {}} notify={notify} refresh={() => {}} />
                </>
              ) : (
                '正在复核引用…'
              )}
            </Modal>
          )}
        </Modal>
      )}
    </>
  )
}
