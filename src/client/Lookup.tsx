import { ProjectFilter } from './ProjectFilter'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  BookOpen,
  ChevronRight,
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
import { useCheckedEvidence, type Shared, type Row } from './common'

type Props = Shared & {
  state: Row
  keep: (s: Row) => void
  open: (r?: Row) => void
  active?: Row
  edit: (r: Row) => void
  focusKey: number
  setup: () => void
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
  const { local, projectId } = state
  const rerank = lib.retrieval?.rerank && lib.retrieval?.mode !== 'local'
  // Draft edits never become queries until the composer is submitted.
  const [draft, type] = useState<string>(state.query)
  const query = state.query
  const [reply, receive] = useState<{ value?: Row; error?: string }>({})
  const request = useRef<AbortController | null>(null)
  // Only a user action may submit a question. Restoring a hidden workspace
  // runs effects again, including checks of the saved hits, never the query.
  async function submit(text: string) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    position.current = 0
    receive({})
    try {
      const value = await call(
        'search',
        { query: text, projectId, raw: true, localOnly: !!local },
        controller.signal,
      )
      if (!controller.signal.aborted) receive({ value })
    } catch (e: any) {
      if (!controller.signal.aborted) receive({ error: e.message })
    }
  }
  const [filter, choose] = useState<'all' | 'code' | 'docs'>('all')
  const [expanded, expand] = useState<Set<string>>(() => new Set())
  const [question, ask] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const position = useRef(0)
  const { value, error } = useCheckedEvidence(call, lib.seq, reply, 'items')
  const lastFocus = useRef(focusKey)
  useEffect(() => {
    if (lastFocus.current !== focusKey) {
      lastFocus.current = focusKey
      ask('')
    }
    if (!question && !active) input.current?.focus({ preventScroll: true })
  }, [focusKey, question])
  useEffect(() => {
    if (value && list.current) list.current.scrollTop = position.current
  }, [value, question])
  const items: Row[] = value?.items || []
  const codes = items.filter((p) => p.code).length
  const visible = items.filter((p) => filter === 'all' || Boolean(p.code) === (filter === 'code'))
  const hitMode =
    value?.mode === 'xerj' ? 'XERJ 与本地检索' : lib.codeCount ? '本地文档与代码检索' : '本地关键词检索'
  const enabled = lib.searchEndpoint?.includeRaw
  const level = levels[(lib.retrieval?.level || 'balanced') as Level]
  function resetResults(nextLocal = local, nextProject = projectId) {
    ask('')
    open()
    choose('all')
    expand(new Set())
    request.current?.abort()
    receive({})
    keep({ query: '', local: nextLocal, projectId: nextProject || undefined })
    input.current?.focus()
  }
  return (
    <section className="k-column k-search" aria-label="知识搜索">
      {question ? (
        <Ask
          inline
          call={call}
          lib={lib}
          seed={{ question, localOnly: !!local, projectId }}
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
              {error && (
                <Btn tip="重试当前搜索" onClick={() => void submit(query)}>
                  <RefreshCw />
                  重试
                </Btn>
              )}
              {value && (
                <div className="k-inline k-search-actions">
                  <Btn
                    tip="询问当前知识库"
                    onClick={() => {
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
          {value && ((codes > 0 && codes < items.length) || filter !== 'all') && (
            <div className="k-search-meta k-filter-hits" role="group" aria-label="筛选当前结果">
              {(['all', 'docs', 'code'] as const).map((key) => {
                const label = { all: '全部', docs: '文档', code: '源码' }[key]
                return (
                  <Btn
                    key={key}
                    tip={'筛选当前结果 · ' + label}
                    aria-pressed={filter === key}
                    onClick={() => {
                      choose(key)
                      open()
                      if (list.current) list.current.scrollTop = 0
                    }}
                  >
                    {label} {key === 'all' ? items.length : key === 'docs' ? items.length - codes : codes}
                  </Btn>
                )
              })}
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
                <h2>{query ? '没有匹配的资料' : '搜索「' + lib.name + '」'}</h2>
                <p className="k-hint">
                  {query ? '试试更短的词或文件名。' : '在下方输入问题、关键词或文件名，按回车搜索原文。'}
                </p>
              </div>
            )}

            {value && items.length > 0 && !visible.length && (
              <Btn tip="显示全部搜索结果" onClick={() => choose('all')}>
                当前分类没有结果，显示全部
              </Btn>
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
                  <Btn
                    className="k-result"
                    aria-pressed={selected}
                    tip={'查看原文「' + (p.code?.path || p.name) + '」 · ' + p.locator}
                    onClick={() => {
                      open(p.code ? { ...p, query } : p)
                    }}
                  >
                    {p.code ? <FileCode2 /> : <Files />}
                    <span className="k-summary">
                      <span className="k-hit-heading">
                        <b className="k-truncate">
                          <Highlight text={title} query={query} />
                        </b>
                        {p.code && <span>{p.code.language}</span>}
                      </span>
                      {p.code ? (
                        <CodeSnippet
                          text={p.excerpt}
                          language={p.code.language}
                          query={query}
                          start={p.code.start}
                          expanded={full}
                        />
                      ) : (
                        <span className="k-hit-body">
                          <Highlight text={p.excerpt} query={query} preview />
                        </span>
                      )}
                      <span className="k-hit-source">
                        <span className="k-truncate">{source}</span>
                        {p.code?.via && <span className="k-truncate">{p.code.via}</span>}
                        <span className="k-truncate">{p.locator}</span>
                      </span>
                    </span>
                    <ChevronRight />
                  </Btn>
                  {p.origins?.length > 1 && (
                    <div className="k-hit-tools">
                      <Menu
                        tip="查看可访问的全部出处"
                        items={p.origins.map((r: Row, j: number) => ({
                          label: j + 1 + ' · ' + (r.source || '手动添加') + ' · ' + r.name,
                          action: () => open({ ...r, quote: p.quote, query }),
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
          </div>
        </>
      )}
      {!question && (
        <div className="k-search-options">
          <ProjectFilter
            call={call}
            epoch={epoch}
            projectId={projectId}
            choose={(id) => resetResults(local, id || '')}
          />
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
          choose('all')
          expand(new Set())
          keep({ query: text, local, projectId })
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
