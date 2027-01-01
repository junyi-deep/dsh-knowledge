import { useCallback, useRef, useState } from 'react'
import { Btn, Modal } from '../ui'
import { type Shared, type Row, useData, Save, Paged } from './common'
import { Lifecycle } from './Lifecycle'
import { CopyText } from './CopyText'
import { Excerpt } from './Excerpt'
import { formatInfo } from './upload'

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
  const [removed, remember] = useState<Row>()
  const [expanded, expand] = useState(false)
  const [raw, source] = useState(false)
  const [visit, next] = useState(0)
  const hits: Row[] = snapshot.hits || []
  const cited = hits.filter((r) => snapshot.cited?.includes(r.label))
  const other = hits.filter((r) => !cited.includes(r))
  const context = { libraryId: hit?.libraryId, sessionId, ticket: hit?.ticket, docId: hit?.id }
  const active = hit && hits.some((r) => r.ticket === hit.ticket)
  // Reconnecting storage can reactivate the same dialog without a new click.
  const requested = useRef(0)
  const read = useCallback<Shared['call']>(
    (op, input, signal) => {
      const userRead = requested.current !== visit
      requested.current = visit
      return call(op, { ...input, userRead }, signal)
    },
    [call, visit],
  )
  const { value, error } = useData(
    read,
    active && !message ? 'grant.citation' : '',
    { ...context, expanded },
    visit,
  )
  const scoped: Shared['call'] = async (op, input, signal) => {
    const result = await call(
      op === 'item.manage' ? 'citation.manage' : 'citation.choices',
      { ...input, ...context },
      signal,
    )
    if (op === 'item.manage' && input?.remove)
      remember({ ...result, libraryId: context.libraryId, ticket: context.ticket })
    if (op === 'item.manage') notify(input?.archived ? '已归档，已退出默认问答' : '资料已更新')
    return result
  }
  async function undo() {
    if (!removed) return
    const { id, version, libraryId, ownership } = removed
    const [result] = await call('item.batch', { libraryId, rows: [{ id, version }], undo: true })
    if (result.error) throw Error(result.error)
    remember(undefined)
    notify(ownership === 'managed' ? '已恢复资料，未变更会话授权。' : '已提交重新收录，核对原件后生效。')
  }
  if (!hits.length && !list) return null
  function entry(r: Row) {
    return (
      <Btn
        key={r.ticket}
        className="nav"
        tip={'核对引用「' + r.title + '」'}
        onClick={() => {
          next((n) => n + 1)
          select(r)
          expand(false)
          notify('')
          source(false)
        }}
      >
        <span className="k-truncate">
          {r.title} · {r.locator} {r.label}
        </span>
      </Btn>
    )
  }
  const origin =
    value &&
    [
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
      .join(' · ')
  const markdown = value && formatInfo(value.format)?.label === 'Markdown'
  return (
    <>
      <Btn tip="查看本轮引用" onClick={() => show(true)}>
        {cited.length ? '回答引用（' + cited.length + '）' : '查看工具命中'}
      </Btn>
      {list && (
        <Modal title="本轮引用" close={() => show(false)}>
          <div className="scroll k-choices">
            {cited.length ? (
              <>
                <p className="k-hint">回答引用（{cited.length}）</p>
                <Paged items={cited} size={20}>
                  {entry}
                </Paged>
              </>
            ) : (
              <p className="k-hint">回答未标注可核对的引用</p>
            )}
            {!!other.length && (
              <details open={!cited.length}>
                <summary data-tip="查看回答未引用的工具命中">其他工具命中（{other.length}）</summary>
                <Paged items={other} size={20}>
                  {entry}
                </Paged>
              </details>
            )}
          </div>
          {hit && (
            <Modal
              title={active ? hit.title : '引用已失效'}
              close={() => select(undefined)}
              className="reading"
            >
              {message || error || !active ? (
                <div role="status">
                  <p>{message || error || snapshot.stale?.join('。') || '本轮引用已失效，请重新检索。'}</p>
                  {removed && removed.ticket === hit.ticket && (
                    <Save tip="撤销移除资料" run={undo}>
                      撤销移除
                    </Save>
                  )}
                </div>
              ) : value ? (
                <>
                  <p className="k-hint">{origin}</p>
                  <div className="scroll">
                    <Excerpt
                      text={value.before + value.quote + value.after}
                      hit={{ start: value.before.length, length: value.quote.length }}
                      preview={!!markdown && !raw}
                      restricted
                    />
                  </div>
                  <div className="k-inline">
                    <Btn
                      tip={expanded ? '收起上下文' : '展开上下文'}
                      onClick={() => {
                        next((n) => n + 1)
                        expand(!expanded)
                      }}
                    >
                      {expanded ? '收起上下文' : '展开上下文'}
                    </Btn>
                    {markdown && (
                      <Btn tip={raw ? '预览 Markdown' : '查看 Markdown 源码'} onClick={() => source(!raw)}>
                        {raw ? '预览' : '查看源码'}
                      </Btn>
                    )}
                    <CopyText text={value.quote} />
                    <CopyText
                      text={value.quote}
                      source={value.title + ' · ' + origin + ' · ' + value.revision.slice(0, 8)}
                    />
                  </div>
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
