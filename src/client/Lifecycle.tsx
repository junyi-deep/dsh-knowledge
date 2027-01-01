import { fileTypes, importFile, autoImageNotice, checkImagePolicy, hasMedia } from './upload'
import { useState } from 'react'
import { Ellipsis } from 'lucide-react'
import { Btn, Input, Menu, Modal, Textarea } from '../ui'
import { useData, Choose, Filter, Save, usePages, type Row, type Shared } from './common'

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
function endDate(value: string) {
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
          ...(a.expires ? [action('清除有效期', { expires: 0 })] : []),
          ...(a.base !== 'expired' && (!a.expires || a.expires > Date.now())
            ? [action('标记过期', { expires: Date.now() })]
            : []),
          ...(a.base !== 'expired' ? [{ label: '设置有效期', action: () => show('date') }] : []),
          ...(a.replacement ? [action('取消替代', { replacement: '' })] : []),
          { label: '指定新版', action: () => show('replacement') },
          action(a.ownership === 'managed' ? '移至回收站' : '排除此资料', { remove: true }),
        ]}
      >
        <Ellipsis />
        管理资料
      </Menu>
      <span className="k-hint">{a.ownership === 'managed' ? '托管资料' : '同步资料'}</span>
      {!!lifecycleLabels[d.status] && <span className="k-hint">{lifecycleLabels[d.status]}</span>}
      {a.expires > Date.now() && <span className="k-hint">有效至 {localDate(a.expires - 1)}</span>}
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
          <Input type="date" aria-label="有效期截止日" value={date} onChange={(e) => set(e.target.value)} />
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
export function LifecycleFilters({
  itemsOnPage,
  refresh,
  call,
  rule,
  apply,
  close,
}: {
  itemsOnPage: Row[]
  refresh: () => void
  call: Shared['call']
  rule: Row
  apply: (r: Row) => void
  close: () => void
}) {
  const [batch, managePage] = useState(false)
  const [r, set] = useState(rule)
  const [source, choose] = useState(false)
  const patch = (key: string, value: unknown) => set({ ...r, [key]: value || undefined })
  const [excluded, show] = useState(false)
  const { items, pager } = usePages(call, excluded ? 'browse.list' : '', { excluded: true })
  return (
    <Modal title="筛选资料" close={close}>
      <div
        className="scroll"
        style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(158px,1fr))' }}
      >
        <label>
          有效性
          <select
            aria-label="有效性"
            value={r.validity || ''}
            onChange={(e) => patch('validity', e.target.value)}
          >
            <option value="">全部</option>
            <option value="current">当前可用</option>
            <option value="soon">30 天内到期</option>
            <option value="expired">已过期</option>
            <option value="replaced">已被替代</option>
          </select>
        </label>
        <label>
          保管方式
          <select
            aria-label="保管方式"
            value={r.ownership || ''}
            onChange={(e) => patch('ownership', e.target.value)}
          >
            <option value="">全部</option>
            <option value="managed">托管资料</option>
            <option value="synced">同步资料</option>
          </select>
        </label>
        <Btn tip="选择筛选知识源" onClick={() => choose(true)}>
          {r.sourceName || (r.sourceId ? '已选来源' : '选择知识源')}
        </Btn>
        {r.sourceId && (
          <Btn tip="清除来源条件" onClick={() => set({ ...r, sourceId: undefined, sourceName: undefined })}>
            全部来源
          </Btn>
        )}
        <label>
          文件格式
          <Input
            maxLength={32}
            placeholder="如 PDF"
            value={r.format || ''}
            onChange={(e) => patch('format', e.target.value)}
          />
        </label>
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
        {[
          ['updatedSince', '更新起始日'],
          ['usedBefore', '最后使用不晚于'],
          ['expiresBefore', '有效期不晚于'],
        ].map(([key, label]) => (
          <label key={key}>
            {label}
            <Input
              type="date"
              value={r[key] ? localDate(r[key] - (key === 'updatedSince' ? 0 : 1)) : ''}
              onChange={(e) =>
                patch(
                  key,
                  key === 'updatedSince' ? Date.parse(e.target.value + 'T00:00:00') : endDate(e.target.value),
                )
              }
            />
          </label>
        ))}
        {[
          ['archive', '已归档'],
          ['duplicate', '重复正文'],
          ['conflict', '同名内容冲突'],
          ['offline', '来源异常'],
        ].map(([key, label]) => (
          <label className="k-inline" key={key}>
            <input type="checkbox" checked={!!r[key]} onChange={(e) => patch(key, e.target.checked)} />
            {label}
          </label>
        ))}
      </div>
      <footer className="k-inline">
        {!!itemsOnPage.length && (
          <Btn tip="批量管理当前页" onClick={() => managePage(true)}>
            批量管理
          </Btn>
        )}
        <Btn tip="管理排除项" onClick={() => show(true)}>
          已排除
        </Btn>
        <Btn tip="清除全部筛选" onClick={() => set({ kind: 'doc' })}>
          清除条件
        </Btn>
        <Btn className="primary ml-auto" tip="应用资料筛选" onClick={() => apply(r)}>
          应用
        </Btn>
      </footer>
      {batch && (
        <Batch
          items={itemsOnPage}
          call={call}
          close={() => managePage(false)}
          done={() => {
            close()
            refresh()
          }}
        />
      )}
      {excluded && (
        <Modal
          title="已排除"
          close={() => show(false)}
          description="重新收录会核对来源当前范围与内容。已停用来源将在启用后更新。"
        >
          <div className="scroll k-choices">
            {items.map((p) => (
              <div className="k-inline" key={p.id}>
                <span className="k-truncate">
                  {p.title} · {p.source}
                  {p.reinclude && ' · ' + p.reinclude}
                </span>
                <Save
                  tip={'重新收录「' + p.title + '」'}
                  run={async () => {
                    await call('item.reinclude', { id: p.id, expectedRevision: p.version })
                    apply({ kind: 'doc' })
                  }}
                >
                  重新收录
                </Save>
              </div>
            ))}
            {!items.length && <p>本库没有排除项。</p>}
          </div>
          {pager}
        </Modal>
      )}
      {source && (
        <Choose
          title="选择知识源"
          op="source.list"
          call={call}
          close={() => choose(false)}
          select={(v) => {
            set({ ...r, sourceId: v.id, sourceName: v.name })
            choose(false)
          }}
        />
      )}
    </Modal>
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
    [offset, page] = useState(0),
    [epoch, tick] = useState(0),
    [purge, ask] = useState<Row>()
  const { value, error } = useData(call, 'trash.list', { query, offset }, epoch)
  function input(p: Row) {
    return { id: p.id, expectedRevision: p.version, libraryId: p.libraryId }
  }
  return (
    <Modal
      title="回收站"
      close={close}
      description="仅保留托管资料，移除 30 天后清理。恢复不会重新授予已撤销的权限。"
    >
      <Filter
        hint="搜索已移除的资料"
        query={query}
        set={(v) => {
          set(v)
          page(0)
        }}
      />
      <div className="scroll k-choices">
        {value?.items.map((p: Row) => (
          <div className="k-inline" key={p.libraryId + p.id}>
            <div className="k-truncate" style={{ flex: 1 }}>
              {p.title}
              <div className="k-hint k-truncate">
                {p.libraryName}
                {!!p.deleted && '（库已移除）'} ·{' '}
                {p.removed ? localDate(p.removed + 30 * 86400000) + ' 到期' : '旧版移除记录，长期保护'}
              </div>
            </div>
            <Save
              tip={'恢复「' + p.title + '」'}
              run={async () => {
                await call('trash.restore', input(p))
                done(p.libraryId)
              }}
            >
              恢复
            </Save>
            <Btn className="k-danger" tip={'永久删除「' + p.title + '」'} onClick={() => ask(p)}>
              永久删除
            </Btn>
          </div>
        ))}
        {error || (!value ? '读取中…' : !value.items.length ? '没有待恢复的资料' : '')}
      </div>
      <footer>
        {offset > 0 && (
          <Btn tip="上一页" onClick={() => page(offset - 50)}>
            上一页
          </Btn>
        )}
        {value?.more && (
          <Btn tip="下一页" onClick={() => page(offset + 50)}>
            下一页
          </Btn>
        )}
      </footer>
      {purge && (
        <Modal
          title="永久删除资料？"
          description={'「' + purge.title + '」将无法恢复。'}
          close={() => ask(undefined)}
        >
          <Save
            className="k-danger"
            tip="确认永久删除"
            run={async () => {
              await call('trash.purge', { ...input(purge), confirmed: true })
              ask(undefined)
              tick(epoch + 1)
            }}
          >
            永久删除
          </Save>
        </Modal>
      )}
    </Modal>
  )
}

function Batch({
  items,
  call,
  close,
  done,
}: {
  items: Row[]
  call: Shared['call']
  close: () => void
  done: () => void
}) {
  const [ids, set] = useState<string[]>([])
  const rows = items.filter((r) => ids.includes(r.id))
  const change = async (options: Row) => {
    await call('item.batch', { rows: rows.map(({ id, version }) => ({ id, version })), ...options })
    done()
  }
  const managed = rows.filter((r) => r.ownership === 'managed').length
  return (
    <Modal title="批量管理资料" close={close}>
      <Btn tip="全选本页" onClick={() => set(ids.length === items.length ? [] : items.map((r) => r.id))}>
        {ids.length === items.length ? '清空选择' : '全选本页'}
      </Btn>
      <div className="k-choices scroll">
        {items.map((p) => (
          <label key={p.id} className="k-inline">
            <input
              type="checkbox"
              checked={ids.includes(p.id)}
              onChange={(e) => set(e.target.checked ? [...ids, p.id] : ids.filter((id) => id !== p.id))}
            />
            <span className="k-truncate">
              {p.title} · {p.source || '手动添加'}
            </span>
          </label>
        ))}
      </div>
      <span className="k-hint">
        移出时，{managed} 份托管资料进入回收站，{rows.length - managed} 份同步资料排除收录。外部原件保留。
      </span>
      <div className="k-inline">
        <Save
          disabled={!ids.length}
          disabledReason="请先选择资料"
          tip="归档所选资料"
          className=""
          run={() => change({ archived: true })}
        >
          归档
        </Save>
        <Save
          disabled={!ids.length}
          disabledReason="请先选择资料"
          tip="取消所选资料归档"
          className=""
          run={() => change({ archived: false })}
        >
          取消归档
        </Save>
        <Save
          disabled={!ids.length}
          disabledReason="请先选择资料"
          tip="标记所选资料过期"
          className=""
          run={() => change({ expires: Date.now() })}
        >
          标记过期
        </Save>
        <Save
          disabled={!ids.length}
          disabledReason="请先选择资料"
          tip="按归属移出所选资料"
          className="k-danger"
          run={() => change({ remove: true })}
        >
          移出
        </Save>
      </div>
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
