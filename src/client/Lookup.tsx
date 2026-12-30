import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  BookOpen,
  ChevronRight,
  FileCode2,
  Files,
  Layers,
  Search,
  Settings2,
  Sparkles,
  X,
} from 'lucide-react'
import { Btn } from '../ui'
import { levels, type Level } from '../shared/retrieval'
import { Ask } from './Reader'
import { useData, type Shared, type Row } from './common'

type Props = Shared & {
  state: Row
  keep: (s: Row) => void
  open: (r?: Row) => void
  active?: Row
  edit: (r: Row) => void
  focusKey: number
  setup: () => void
  save: () => void
}

// Keep the exact revision, segment and offset on the hit. A later sync must
// never redirect a citation to the same file's latest contents.
export function Lookup({ call, lib, epoch, state, keep, open, active, edit, setup, focusKey, save }: Props) {
  const { local } = state
  const rerank = lib.retrieval?.rerank && lib.retrieval?.mode !== 'local'
  // Draft edits never become queries until the composer is submitted.
  const [draft, type] = useState<string>(state.query)
  const [submission, submit] = useState(0)
  // Restoring a previous draft or refreshing index progress must never
  // cause an opt-in model call without a new submission.
  const query = submission ? state.query : ''
  const [question, ask] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { value, error } = useData(
    call,
    query.trim() ? 'search' : '',
    {
      query: query.trim(),
      raw: true,
      localOnly: !!local,
    },
    rerank ? submission : epoch + submission,
  )
  useEffect(() => {
    ask('')
  }, [focusKey])
  useEffect(() => {
    if (question) return
    input.current?.focus()
    input.current?.select()
  }, [focusKey, question])
  useEffect(() => {
    if (value && list.current) list.current.scrollTop = state.scroll || 0
  }, [value, question])
  const hitMode =
    value?.mode === 'xerj' ? 'XERJ 与本地检索' : lib.codeCount ? '本地文档与代码检索' : '本地关键词检索'
  const enabled = lib.searchEndpoint?.includeRaw
  const level = levels[(lib.retrieval?.level || 'balanced') as Level]
  function resetResults(nextLocal = local) {
    ask('')
    open()
    keep({ query: '', local: nextLocal, scroll: 0 })
    input.current?.focus()
  }
  return (
    <section className="k-column k-search" aria-label="知识搜索">
      {question ? (
        <Ask
          inline
          call={call}
          lib={lib}
          seed={{ question, localOnly: !!local }}
          edit={edit}
          open={open}
          close={() => {
            ask('')
            open()
          }}
        />
      ) : (
        <>
          {query && (
            <div className="k-search-meta">
              <strong className="k-truncate">{query}</strong>
              <span role="status" className={error ? 'k-danger' : ''}>
                {error ||
                  (value
                    ? value.items.length +
                      ' 条结果 · ' +
                      hitMode +
                      ' · ' +
                      level +
                      (value.filtered ? ' · 已过滤 ' + value.filtered + ' 条' : '') +
                      (value.reranked ? ' · 已重排' : '')
                    : '正在检索…')}
              </span>
              {value && (
                <div className="k-inline k-search-actions">
                  <Btn tip="将搜索词保存为智能集合" className="icon" onClick={save}>
                    <Layers />
                  </Btn>
                  <Btn
                    tip="询问当前知识库"
                    onClick={() => {
                      keep({ ...state, scroll: list.current?.scrollTop })
                      open()
                      ask(query)
                    }}
                  >
                    <Sparkles />
                    {!local && lib.model ? '生成回答' : '查看原文摘录'}
                  </Btn>
                </div>
              )}
            </div>
          )}
          {value?.warning && (
            <span className="k-danger k-search-note" role="status">
              {value.warning}
            </span>
          )}
          {query && value && !local && !!lib.model && (
            <span className="k-hint k-search-note">
              点击「生成回答」会将搜索词和命中片段发送给 DSH 当前模型。
            </span>
          )}
          <div ref={list} className="k-list scroll k-hits">
            {(!query || value?.items.length === 0) && (
              <div className="k-empty">
                {query ? <Search /> : <BookOpen />}
                <h2>{query ? '没有匹配的资料' : '搜索「' + lib.name + '」'}</h2>
                <p className="k-hint">
                  {query ? '试试更短的词或文件名。' : '在下方输入问题、关键词或文件名，按回车搜索原文。'}
                </p>
              </div>
            )}

            {value?.items.map((p: Row, i: number) => {
              const title = p.code?.symbol || p.name
              const source = [p.source || (!p.code && '手动添加'), p.code?.path, p.code?.remote?.slice(0, 10)]
                .filter(Boolean)
                .join(' · ')
              const selected =
                !!active &&
                active.id === p.id &&
                active.revision === p.revision &&
                active.segment === p.segment &&
                active.offset === p.offset &&
                active.code?.start === p.code?.start
              return (
                <Btn
                  key={[p.id, p.revision, p.segment, p.offset, p.code?.start, i].join(':')}
                  className="k-result"
                  aria-pressed={selected}
                  tip={'查看原文「' + (p.code?.path || p.name) + '」 · ' + p.locator}
                  onClick={() => {
                    keep({ ...state, scroll: list.current?.scrollTop })
                    open(p)
                  }}
                >
                  {p.code ? <FileCode2 /> : <Files />}
                  <span className="k-summary">
                    <b className="k-truncate">{title}</b>
                    <span className="k-hit-body">
                      <Highlight text={p.excerpt} query={query.trim()} />
                    </span>
                    <span className="k-hit-source">
                      <span className="k-truncate">{source}</span>
                      <span className="k-truncate">{p.locator}</span>
                    </span>
                  </span>
                  <ChevronRight />
                </Btn>
              )
            })}
          </div>
        </>
      )}
      {!question && (
        <div className="k-search-options">
          {rerank && !local && <span>AI 重排已开启 · 将发送问题与候选片段给 DSH 模型</span>}
          {enabled && !local && lib.retrieval?.mode !== 'local' && (
            <span className="k-truncate">
              检索服务 · {lib.searchEndpoint.managed ? '本机 XERJ' : lib.searchEndpoint.url}
            </span>
          )}
          {!enabled && (
            <Btn tip="前往库设置，安装或连接 XERJ" onClick={setup}>
              <Settings2 />
              设置语义检索
            </Btn>
          )}
          {(enabled || !!lib.model || rerank) && (
            <label>
              <input
                type="checkbox"
                checked={!!local}
                onChange={(e) => resetResults(e.currentTarget.checked)}
              />{' '}
              仅本地检索，不调用模型或 XERJ
            </label>
          )}
        </div>
      )}
      <form
        className="k-ask"
        onSubmit={(e) => {
          e.preventDefault()
          const text = draft.trim()
          if (!text) return
          open()
          ask('')
          type(text)
          keep({ query: text, local, scroll: 0 })
          submit((n) => n + 1)
        }}
      >
        <Search />
        <input
          ref={input}
          value={draft}
          maxLength={256}
          aria-label="搜索知识"
          placeholder={'搜索「' + lib.name + '」…'}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault()
          }}
        />
        {(draft || query) && (
          <Btn
            className="icon k-clear"
            tip="清除搜索词"
            onClick={() => {
              type('')
              resetResults()
            }}
          >
            <X />
          </Btn>
        )}
        <Btn className="icon" type="submit" tip="提交知识搜索" disabled={!draft.trim()}>
          <ArrowUp />
        </Btn>
      </form>
    </section>
  )
}

function Highlight({ text, query }: { text: string; query: string }) {
  const start = text.toLowerCase().indexOf(query.toLowerCase())
  if (!query || start < 0) return <>{text}</>
  const end = start + query.length
  return (
    <>
      {start > 90 ? '…' : ''}
      {text.slice(Math.max(0, start - 90), start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  )
}
