import { useState, useCallback } from 'react'
import { Check, ChevronLeft, ChevronRight, Plus, RefreshCw, X } from 'lucide-react'
import { Btn, Input, Modal, Textarea } from '../ui'
import { Filter, Save, useData, type Call, type Row } from './common'

type EditorProps = {
  conflict?: boolean
  data: Row
  call: Call
  save: (v: Row) => Promise<void>
  close: () => void
}
type AnalyzeProps = Pick<EditorProps, 'call' | 'close'> & {
  docId?: string
  refresh: () => void
  notify: (message: string) => void
}
type DocumentTags = {
  id: string
  title: string
  revision: string
  version: number
  tags: string[]
  suggestions: string[]
}
type Picked = Pick<DocumentTags, 'id' | 'revision' | 'version' | 'tags'>
export function useTagAccess(remote: Call) {
  const [pending, review] = useState<{ readers: Row[]; decide: (yes: boolean) => void }>()
  const approve = useCallback(
    async (readers: Row[], signal?: AbortSignal) => {
      if (readers.some((r) => r.kind === 'session')) {
        const names = new Map<string, string>()
        let cursor
        do {
          const page = await remote('session.list', { limit: 100, cursor }, signal)
          for (const r of page.items) names.set(r.id, r.name)
          cursor = page.nextCursor
        } while (cursor && readers.some((r) => r.kind === 'session' && !names.has(r.id)))
        for (const r of readers) if (r.kind === 'session') r.name = names.get(r.id) || r.id
      }
      const yes = await new Promise<boolean>((decide) => review({ readers, decide }))
      review(undefined)
      if (!yes) throw Error('未修改标签，已保留原读取范围。')
    },
    [remote],
  )
  const call = useCallback<Call>(
    async (op, input, signal) => {
      let result = await remote(op, input, signal)
      while (!input?.preview && result?.confirmation && result?.readers) {
        await approve(result.readers, signal)
        result = await remote(op, { ...input, confirmation: result.confirmation }, signal)
      }
      return result
    },
    [remote, approve],
  )
  const dialog = pending && (
    <Modal
      title="确认新增读取范围"
      close={() => pending.decide(false)}
      description="按已有标签授权，以下会话或连接将能读取更多资料。"
    >
      <div className="scroll k-choices">
        {pending.readers.map((r) => (
          <p key={r.kind + r.id}>
            {r.kind === 'session' ? '会话' : '连接'}「{r.name}」 · 新增 {r.count} 份
          </p>
        ))}
      </div>
      <footer>
        <Btn tip="保留原读取范围" onClick={() => pending.decide(false)}>
          取消
        </Btn>
        <Btn className="primary" tip="允许新增读取并继续" onClick={() => pending.decide(true)}>
          允许并继续
        </Btn>
      </footer>
    </Modal>
  )
  return { call, dialog, approve }
}

const split = (text: string) =>
  text
    .split(/[,，、\n]/)
    .map((s) => s.trim().replace(/^#\s*/, ''))
    .filter(Boolean)

function Chip({
  label,
  tip,
  selected,
  onClick,
  remove = false,
}: {
  label: string
  tip: string
  selected?: boolean
  onClick: () => void
  remove?: boolean
}) {
  return (
    <Btn className="k-tag-pick" tip={tip} aria-pressed={selected} onClick={onClick}>
      {selected ? <Check /> : !remove && <Plus />}
      <span className="k-truncate">{label}</span>
      {remove && <X />}
    </Btn>
  )
}

export function TagEditor({ data, call, save, close, conflict }: EditorProps) {
  const [summary, describe] = useState<string>(data.summary || '')
  const [own, change] = useState<string[]>(data.userTags || [])
  const [draft, set] = useState('')
  const [invalid, warn] = useState('')
  const query = draft.trim().replace(/^#/, '')
  const { value, error } = useData(call, 'tag.list', { query, limit: 12 })
  const analysis = useData(call, data.status === 'available' ? 'tag.analyze' : '', { docIds: [data.id] })
  const upstream: string[] =
    data.upstreamTags ??
    data.tags.map((t: Row) => t.label).filter((label: string) => !data.userTags?.includes(label))
  const assigned = new Set([...own, ...upstream])
  const suggestions: string[] = analysis.value?.items?.[0]?.suggestions || []
  const additions = (labels: string[]) => {
    const tags = [...new Set([...own, ...labels.filter((t) => !assigned.has(t))])]
    if (tags.some((t) => t.length > 64) || tags.length > 128)
      throw Error('每个标签最多 64 字，手动标签最多 128 个。')
    return tags
  }
  function add(labels: string[]) {
    try {
      change(additions(labels))
      set('')
      warn('')
    } catch (err: any) {
      warn(err.message)
    }
  }
  const seen = new Set(assigned)
  function group(title: string, labels: string[]) {
    const options = labels.filter((label) => {
      if (seen.has(label)) return false
      seen.add(label)
      return true
    })
    if (!options.length) return null
    return (
      <section>
        <p className="k-hint">{title}</p>
        <div className="k-tag-options">
          {options.map((label) => (
            <Chip key={label} label={label} tip={'添加标签 ' + label} onClick={() => add([label])} />
          ))}
        </div>
      </section>
    )
  }
  return (
    <Modal title="标签和摘要" close={close} className="k-tag-dialog">
      <div className="k-tag-body scroll">
        <div className="k-inline k-tag-input">
          <Input
            aria-label="输入标签"
            autoFocus
            value={draft}
            placeholder="搜索或输入标签，多个用逗号分隔"
            onChange={(e) => {
              set(e.target.value)
              warn('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                add(split(draft))
              }
            }}
          />
          <Btn
            tip="添加输入的标签"
            disabled={!split(draft).length}
            disabledReason="请先输入标签"
            onClick={() => add(split(draft))}
          >
            <Plus />
            添加
          </Btn>
        </div>
        {invalid && (
          <p role="alert" className="k-danger">
            {invalid}
          </p>
        )}
        {!!own.length && (
          <div className="k-tag-options">
            {own.map((label) => (
              <Chip
                key={label}
                label={label}
                remove
                tip={'移除标签 ' + label}
                onClick={() => change(own.filter((t) => t !== label))}
              />
            ))}
          </div>
        )}
        {!!upstream.length && <p className="k-hint">来自知识源 · {upstream.join('、')}（随来源同步）</p>}
        {!query && group('本文建议', suggestions)}
        {group(
          query ? '匹配的标签' : '本库标签',
          (value?.items || []).map((r: Row) => r.label),
        )}
        {group(
          '预置标签',
          (value?.presets || analysis.value?.presets || []).filter((label: string) => label.includes(query)),
        )}
        {error && (
          <p role="alert" className="k-danger">
            {error}
          </p>
        )}
        <label>
          摘要
          <Textarea
            aria-label="摘要"
            maxLength={1000}
            value={summary}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
      </div>
      <footer>
        <Btn tip="取消并放弃标签改动" onClick={close}>
          取消
        </Btn>
        {conflict && <span role="alert">资料已更新，请复制草稿后重新打开核对。</span>}
        <Save
          disabled={conflict}
          disabledReason="资料已更新"
          tip="保存标签和摘要"
          run={() => save({ tags: additions(split(draft)), summary })}
        >
          <Check />
          保存
        </Save>
      </footer>
    </Modal>
  )
}

const limit = 12
const maxSelected = 100
export function AnalyzeTags({ call, docId, refresh, notify, close }: AnalyzeProps) {
  const [epoch, rerun] = useState(0)
  const [offset, move] = useState(0)
  const [query, search] = useState('')
  const [picked, set] = useState(new Map<string, Picked>())
  const [busy, processing] = useState(false)
  const [message, warn] = useState('')
  const { value, error } = useData(
    call,
    'tag.analyze',
    {
      ...(docId ? { docIds: [docId] } : { query, offset, limit }),
    },
    epoch,
  )
  const items: DocumentTags[] = value?.items || []
  const total: number = value?.total || 0
  const choices = [...picked.values()]
  const count = choices.reduce((n, d) => n + d.tags.length, 0)
  const onPage = items.filter((d) => d.suggestions.length)
  const all =
    onPage.length > 0 && onPage.every((d) => d.suggestions.every((t) => picked.get(d.id)?.tags.includes(t)))
  function choose(docs: DocumentTags[], label?: string) {
    if (busy) return
    const next = new Map(picked)
    for (const doc of docs) {
      const { id, revision, version } = doc
      const previous = next.get(id)
      const before = previous?.revision === revision && previous.version === version ? previous.tags : []
      const tags = label
        ? before.includes(label)
          ? before.filter((t) => t !== label)
          : [...before, label]
        : all
          ? []
          : doc.suggestions
      if (tags.length) next.set(id, { id, revision, version, tags })
      else next.delete(id)
    }
    if (next.size > maxSelected) {
      warn('一次最多采纳 100 份资料，请先保存已选标签。')
      return
    }
    set(next)
    warn('')
  }
  function reset() {
    move(0)
    set(new Map())
    warn('')
    rerun((n) => n + 1)
  }
  async function apply() {
    if (!count || busy) return
    processing(true)
    try {
      const { updated } = await call('tag.apply', { items: choices })
      close()
      refresh()
      notify(updated ? '已更新 ' + updated + ' 份资料的标签' : '所选标签已存在')
    } catch (e: any) {
      warn(e.message || '未能保存标签，请重试。')
    } finally {
      processing(false)
    }
  }
  return (
    <Modal
      title={docId ? '本文标签建议' : '同步分析标签'}
      className="k-tag-dialog"
      close={() => {
        if (!busy) close()
      }}
      description="在本机从标题和正文提取建议。长文取开头、中间和结尾，选中后才会添加。"
    >
      <div className="k-inline k-tag-toolbar">
        {!docId && (
          <Filter
            query={query}
            set={(s) => {
              move(0)
              search(s)
            }}
            hint="搜索资料标题"
          />
        )}
        <Btn tip="按最新资料重新分析并清空选项" disabled={busy} disabledReason="正在处理标签" onClick={reset}>
          <RefreshCw />
          重新分析
        </Btn>
        {onPage.length > 0 && (
          <Btn
            tip={all ? '取消此页的所有建议' : '选中此页的所有建议'}
            disabled={busy}
            disabledReason="正在处理标签"
            onClick={() => choose(onPage)}
          >
            {all ? '取消全选' : docId ? '全选' : '全选本页'}
          </Btn>
        )}
      </div>
      {error ? (
        <p role="alert" className="k-danger">
          {error}
        </p>
      ) : !value ? (
        <p role="status" className="k-hint">
          正在分析…
        </p>
      ) : !items.length ? (
        <p role="status" className="k-hint">
          {query
            ? '没有匹配的可读资料'
            : docId
              ? '这份资料暂时无法分析。'
              : '暂无可分析的资料。请先添加可读原文。'}
        </p>
      ) : (
        <div key={offset + ':' + query + ':' + epoch} className="k-tag-body k-tag-list scroll">
          {items.map((d) => {
            const current = picked.get(d.id)
            const stale = current && (d.revision !== current.revision || d.version !== current.version)
            return (
              <section key={d.id} aria-label={d.title}>
                <strong>{d.title}</strong>
                {!!d.tags.length && <p className="k-hint">已有 · {d.tags.join('、')}</p>}
                {stale && <p className="k-danger">资料已更新，请重新选择或重新分析</p>}
                {d.suggestions.length ? (
                  <div className="k-tag-options">
                    {d.suggestions.map((label) => (
                      <Chip
                        key={label}
                        label={label}
                        tip={'选择 ' + d.title + ' 的标签 ' + label}
                        selected={!stale && !!current?.tags.includes(label)}
                        onClick={() => choose([d], label)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="k-hint">暂无新的标签建议</p>
                )}
              </section>
            )
          })}
        </div>
      )}
      {!docId && value && (offset > 0 || total > limit) && (
        <div className="k-pager">
          <Btn
            className="icon"
            tip="上一页建议"
            disabled={!offset || busy}
            disabledReason="暂时无法返回上一页"
            onClick={() => move(Math.max(0, offset - limit))}
          >
            <ChevronLeft />
          </Btn>
          <span>
            {Math.min(offset + 1, total)}–{Math.min(offset + limit, total)} / {total} 份
          </span>
          <Btn
            className="icon"
            tip="下一页建议"
            disabled={offset + limit >= total || busy}
            disabledReason="暂时无法进入下一页"
            onClick={() => move(offset + limit)}
          >
            <ChevronRight />
          </Btn>
        </div>
      )}
      {message && (
        <p className="k-danger" role="alert">
          {message}
        </p>
      )}
      <footer>
        <span role="status" className="k-hint">
          已选 {choices.length} 份 · {count} 个标签
        </span>
        <Btn tip="放弃已选标签" disabled={busy} disabledReason="正在处理标签" onClick={close}>
          取消
        </Btn>
        <Btn
          tip="采纳选中标签"
          disabled={!count || busy}
          disabledReason={busy ? '正在处理标签' : '请先选择标签'}
          className="primary"
          onClick={apply}
        >
          <Check />
          {busy ? '保存中…' : '采纳所选'}
        </Btn>
      </footer>
    </Modal>
  )
}
