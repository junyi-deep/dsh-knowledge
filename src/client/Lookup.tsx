import { modelScope } from './ModelConsent'
import { SessionMenu } from './UseInSession'
import { SearchOptions, filters, chips, type SearchRange } from './SearchRange'
import { ProjectFilter } from './ProjectFilter'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  BookOpen,
  Copy,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  FileCode2,
  Files,
  Search,
  Settings2,
  Sparkles,
  X,
} from 'lucide-react'
import { Highlight, CodeSnippet } from './Syntax'
import { Btn, Menu } from '../ui'
import { levels, type Level } from '../shared/retrieval'
import { Ask } from './Reader'
import { useCheckedEvidence, type EvidenceLocation, passage, type Shared, type Row } from './common'

type Props = Shared & {
  state: Row
  keep: (s: Row) => void
  open: (r?: Row) => void
  active?: Row
  edit: (r: Row) => void
  focusKey: number
  setup: (tab: string) => void
}

// Keep the exact revision, segment and offset on the hit. A later sync must
// never redirect a citation to the same file's latest contents.
export function Lookup({
  call,
  notify,
  lib,
  epoch,
  state,
  keep,
  open,
  active,
  edit,
  setup,
  focusKey,
}: Props) {
  const range: SearchRange = state.range || {}
  const { projectId } = range
  const local = !!range.noExternal || lib.retrieval?.mode === 'local'
  const [options, configure] = useState(false)
  const [shown, show] = useState(10)
  const searchContext = { range: filters(range), noExternal: local }
  const inspect = (row: Row) => open({ ...row, searchContext })
  const rerank = lib.retrieval?.rerank && !local
  const { answerTarget, rerankTarget } = modelScope(lib, local)
  const rankPaused = rerank && !rerankTarget
  const answerPaused = lib.model && !answerTarget
  // Draft edits never become queries until the composer is submitted.
  const [draft, type] = useState('')
  const query = state.query
  const [reply, receive] = useState<{ value?: Row; error?: string }>({})
  const request = useRef<AbortController | null>(null)
  // Only a user action may submit a question. Restoring a hidden workspace
  // runs effects again, including checks of the saved hits, never the query.
  async function submit(text: string, next = range) {
    const restricted = !!next.noExternal || lib.retrieval?.mode === 'local'
    show(10)
    keep({ query: text, range: { ...next, noExternal: restricted } })
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    position.current = 0
    receive({})
    try {
      const value = await call(
        'search',
        {
          query: text,
          range: filters(next),
          noExternal: restricted,
          rerankTarget: restricted ? '' : rerankTarget,
        },
        controller.signal,
      )
      if (!controller.signal.aborted) receive({ value })
    } catch (e: any) {
      if (!controller.signal.aborted) receive({ error: e.message })
    }
  }
  const [expanded, expand] = useState<Set<string>>(() => new Set())
  const [question, ask] = useState<Row>()
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const position = useRef(0)
  const { value, error } = useCheckedEvidence(call, lib.seq, reply, 'items')
  const lastFocus = useRef(focusKey)
  useEffect(() => {
    if (lastFocus.current !== focusKey) {
      lastFocus.current = focusKey
      ask(undefined)
    }
    if (!question && !active) input.current?.focus({ preventScroll: true })
  }, [focusKey, question])
  useEffect(() => {
    if (value && list.current) list.current.scrollTop = position.current
  }, [value, question])
  const matched = value?.matched || query
  const items: (Row & EvidenceLocation & { quote: string })[] = value?.items || []
  const visible = items.slice(0, shown)
  const constrained = !!projectId || chips(range).some(([value]) => value)
  const pending = !!lib.pendingFiles || !!lib.pendingIndex
  const empty = !lib.available
    ? pending
      ? '资料正在处理中'
      : lib.docs
        ? '当前没有可用正文'
        : '还没有资料'
    : value?.emptyScope
      ? '筛选范围内没有可用资料'
      : value?.warning
        ? '服务异常，当前未找到匹配'
        : constrained
          ? '当前范围没有匹配结果'
          : '没有匹配的资料'
  const hitMode =
    value?.mode === 'xerj' ? 'XERJ 与本地检索' : lib.codeCount ? '本地文档与代码检索' : '本地关键词检索'
  const enabled = lib.searchEndpoint?.includeRaw
  const level = levels[(lib.retrieval?.level || 'balanced') as Level]
  function apply(next: SearchRange) {
    configure(false)
    if (
      !!range.noExternal === !!next.noExternal &&
      JSON.stringify(filters(next)) === JSON.stringify(filters(range))
    )
      return
    ask(undefined)
    open()
    expand(new Set())
    // Removing a restriction never replays a private question externally.
    if (query && !(range.noExternal && !next.noExternal)) void submit(query, next)
    else {
      request.current?.abort()
      receive({})
      keep({ query: '', range: next })
    }
  }
  return (
    <section className="k-column k-search" aria-label="知识搜索">
      {question ? (
        <Ask
          inline
          call={call}
          lib={lib}
          seed={question}
          edit={edit}
          open={open}
          close={() => {
            ask(undefined)
            open()
          }}
        />
      ) : (
        <>
          {query && (
            <div className="k-search-meta">
              <Btn
                tip="编辑已提交的问题"
                className="k-search-question"
                onClick={() => {
                  type(query)
                  input.current?.focus()
                }}
              >
                <strong className="k-truncate">{query}</strong>
              </Btn>
              <span role="status" className={error ? 'k-danger' : ''}>
                {error || (!value && '正在检索…')}
              </span>
              {(error || value?.warning) && (
                <Btn
                  tip="重试当前搜索"
                  onClick={() => {
                    open()
                    void submit(query)
                  }}
                >
                  <RefreshCw />
                  重试
                </Btn>
              )}
              {value && !!items.length && local && !!lib.model && <span>禁止外发，无法生成模型回答</span>}
              {value && !!items.length && !!answerTarget && (
                <div className="k-inline k-search-actions">
                  <Btn
                    tip="基于搜索结果生成回答"
                    onClick={() => {
                      open()
                      ask({
                        question: query,
                        answerTarget,
                        searchContext,
                        passages: items.slice(0, 8).map((r) => passage(r, r.quote)),
                      })
                    }}
                  >
                    <Sparkles />
                    生成回答
                  </Btn>
                </div>
              )}
            </div>
          )}
          {!!value?.matched && !!items.length && (
            <span className="k-hint k-search-note">匹配「{matched}」</span>
          )}
          {value?.warning && (
            <span className="k-danger k-search-note" role="status">
              {value.warning}
            </span>
          )}
          {query && value && !!items.length && !local && !!lib.model && (
            <span className="k-hint k-search-note">
              {answerPaused
                ? '模型问答已暂停，仅显示原文摘录。'
                : '点击「生成回答」会将搜索词和命中片段发送给 DSH 当前模型，可能产生费用。'}
            </span>
          )}
          <div
            ref={list}
            className="k-list scroll k-hits"
            onScroll={(e) => {
              if (value) position.current = e.currentTarget.scrollTop
            }}
          >
            {(!query || value?.items.length === 0) && (
              <div className="k-empty">
                {query ? <Search /> : <BookOpen />}
                <h2>{query || !lib.available ? empty : '搜索「' + lib.name + '」'}</h2>
                <p className="k-hint">
                  {!lib.available
                    ? pending
                      ? '处理完成后即可搜索。'
                      : lib.docs
                        ? '请在全部资料查看原因。'
                        : '添加资料后即可搜索。'
                    : query
                      ? constrained
                        ? '移除部分筛选条件或换个词。'
                        : '试试更短的词或文件名。'
                      : '输入问题、关键词或文件名，按回车搜索原文。'}
                </p>
              </div>
            )}

            {visible.map((p: Row) => {
              const key = [p.id, p.revision, p.segment, p.offset, p.code?.start].join(':')
              const full = expanded.has(key)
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
                <div className="k-result-wrap" key={key}>
                  <div className="flex min-w-0 items-center gap-1">
                    <Btn
                      className="k-result min-w-0 flex-1"
                      aria-pressed={selected}
                      tip={'查看原文「' + (p.code?.path || p.name) + '」 · ' + p.locator}
                      onClick={() => {
                        inspect({ ...p, query: matched })
                      }}
                    >
                      {p.code ? <FileCode2 /> : <Files />}
                      <span className="k-summary">
                        <span className="k-hit-heading">
                          <b className="k-truncate">
                            <Highlight text={title} query={matched} />
                          </b>
                          {p.code && <span>{p.code.language}</span>}
                        </span>
                        {p.code ? (
                          <CodeSnippet
                            text={p.excerpt}
                            language={p.code.language}
                            query={matched}
                            start={p.code.start}
                            expanded={full}
                          />
                        ) : (
                          <span className="k-hit-body">
                            <Highlight text={p.excerpt} query={matched} preview />
                          </span>
                        )}
                        <span className="k-hit-source">
                          <span className="k-truncate">{source}</span>
                          {p.code?.via && <span className="k-truncate">{p.code.via}</span>}
                          <span className="k-truncate">{p.locator}</span>
                        </span>
                      </span>
                    </Btn>
                    <SessionMenu
                      call={call}
                      choice={{ kind: 'doc', id: p.id, revision: p.revision, noExternal: local }}
                      tip={'搜索结果「' + (p.code?.path || p.name) + '」的更多操作'}
                    />
                  </div>
                  {!!p.more?.length && (
                    <div className="k-hit-tools">
                      <Menu
                        tip="查看本文其他命中"
                        items={p.more.map((r: Row, j: number) => ({
                          label: j + 2 + ' · ' + r.locator + ' · ' + r.excerpt.slice(0, 36),
                          action: () => inspect({ ...r, query: matched }),
                        }))}
                      >
                        {p.more.length + 1} 处命中
                        <ChevronDown />
                      </Menu>
                    </div>
                  )}
                  {p.origins?.length > 1 && (
                    <div className="k-hit-tools">
                      <Menu
                        tip="查看可访问的全部出处"
                        items={p.origins.map((r: Row, j: number) => ({
                          label: j + 1 + ' · ' + (r.source || '手动添加') + ' · ' + r.name,
                          action: () => inspect({ ...r, quote: p.quote, query: matched }),
                        }))}
                      >
                        {p.origins.length} 个出处
                      </Menu>
                    </div>
                  )}
                  {p.code && (
                    <div className="k-hit-tools">
                      {p.excerpt.split('\n').length > 6 && (
                        <Btn
                          tip={full ? '收起代码片段' : '展开完整代码片段'}
                          aria-expanded={full}
                          onClick={() =>
                            expand((prev) => {
                              const next = new Set(prev)
                              if (full) next.delete(key)
                              else next.add(key)
                              return next
                            })
                          }
                        >
                          {full ? <ChevronUp /> : <ChevronDown />}
                          {full ? '收起' : '展开 ' + p.excerpt.split('\n').length + ' 行'}
                        </Btn>
                      )}
                      <Btn
                        tip="复制完整代码片段"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(p.excerpt)
                            notify('已复制完整代码片段')
                          } catch {
                            notify('复制失败，请打开原文手动复制')
                          }
                        }}
                      >
                        <Copy />
                        复制代码
                      </Btn>
                    </div>
                  )}
                </div>
              )
            })}
            {shown < items.length && (
              <Btn tip="加载更多命中" onClick={() => show(shown + 10)}>
                加载更多
                <ChevronDown />
              </Btn>
            )}
          </div>
        </>
      )}
      {!question && (
        <div className="k-search-options">
          <Btn tip="调整搜索范围和外发限制" onClick={() => configure(true)}>
            <Settings2 />
            搜索范围
          </Btn>
          <ProjectFilter
            call={call}
            epoch={epoch}
            sourceId={range.sourceId}
            projectId={projectId}
            noExternal={local}
            choose={(id) => apply({ ...range, projectId: id })}
          />
          {chips(range).map(
            ([label, patch], j) =>
              label && (
                <Btn key={j} tip={'移除筛选「' + label + '」'} onClick={() => apply({ ...range, ...patch })}>
                  <span className="k-truncate">{label}</span>
                  <X />
                </Btn>
              ),
          )}
          {local ? (
            <span>禁止外发</span>
          ) : (
            <>
              {rerank && !rankPaused && <span>AI 重排将问题和候选片段发送给 DSH 模型，可能产生费用。</span>}
              {rankPaused && !value?.warning && <span>AI 重排已暂停。</span>}
              {(rankPaused || !!answerPaused) && (
                <Btn tip="前往模型与外发" onClick={() => setup('模型与外发')}>
                  核对默认模型
                </Btn>
              )}
              {enabled && !lib.searchEndpoint.managed && !constrained && !lib.codeCount && (
                <span>搜索词会发送至外部检索服务。</span>
              )}
            </>
          )}
          {value && (
            <details>
              <summary data-tip="查看检索方式和过滤详情">检索详情</summary>
              <span>
                {hitMode} · {level} · {value.filtered || 0} 条已过滤{value.reranked ? ' · 已重排' : ''}
                {value.mode === 'xerj' &&
                  (lib.searchEndpoint?.managed ? ' · 本机 XERJ' : ' · ' + lib.searchEndpoint?.url)}
              </span>
              <Btn tip="前往高级检索设置" onClick={() => setup('检索与处理')}>
                检索设置
              </Btn>
            </details>
          )}
          {pending && !!lib.available && <span>部分资料仍在处理</span>}
          {options && (
            <SearchOptions
              call={call}
              epoch={epoch}
              lib={lib}
              initial={range}
              close={() => configure(false)}
              apply={apply}
            />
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
          ask(undefined)
          type('')
          input.current?.focus()
          expand(new Set())
          void submit(text)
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
            if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229))
              e.preventDefault()
          }}
        />
        {draft && (
          <Btn
            className="icon k-clear"
            tip="清除搜索词"
            onClick={() => {
              type('')
              input.current?.focus()
            }}
          >
            <X />
          </Btn>
        )}
        <Btn
          className="icon"
          type="submit"
          tip="提交知识搜索"
          disabled={!draft.trim()}
          disabledReason="请先输入搜索词"
        >
          <ArrowUp />
        </Btn>
      </form>
    </section>
  )
}
