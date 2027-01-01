import { useState } from 'react'
import { Btn, Modal } from '../ui'
import { type Shared, type Row, useData } from './common'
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
  const [expanded, expand] = useState(false)
  const [raw, source] = useState(false)
  const [visit, next] = useState(0)
  const hits: Row[] = snapshot.hits || []
  const cited = hits.filter((r) => snapshot.cited?.includes(r.label))
  const other = hits.filter((r) => !cited.includes(r))
  const context = { libraryId: hit?.libraryId, sessionId, ticket: hit?.ticket, docId: hit?.id }
  const active = hit && hits.some((r) => r.ticket === hit.ticket)
  const { value, error } = useData(
    call,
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
    if (op === 'item.manage') notify(input?.archived ? '已归档，已退出默认问答' : '资料已更新')
    return result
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
                {cited.map(entry)}
              </>
            ) : (
              <p className="k-hint">回答未标注可核对的引用</p>
            )}
            {!!other.length && (
              <details open={!cited.length}>
                <summary data-tip="查看回答未引用的工具命中">其他工具命中（{other.length}）</summary>
                {other.map(entry)}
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
                <p role="status">
                  {message || error || snapshot.stale?.join('。') || '本轮引用已失效，请重新检索。'}
                </p>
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
