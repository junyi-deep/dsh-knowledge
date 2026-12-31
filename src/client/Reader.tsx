import { Lifecycle } from './Lifecycle'
import { Children, useState, useEffect, useRef, type ReactNode } from 'react'
import { CodeSnippet } from './Syntax'
import { Original } from './Original'
import { AnalyzeTags, TagEditor } from './Tags'
import Markdown from 'react-markdown'
import { ArrowUp, ChevronLeft, History, Plus, Square, Tags, RefreshCw, X } from 'lucide-react'
import { Btn, Input, Textarea, Modal, Menu } from '../ui'
import { type Row, type Shared, Save, useData, date } from './common'

type EditorProps = Shared & { seed: Row; done: (id?: string, kind?: string) => void; close: () => void }
export function Markup({
  text,
  evidence = [],
  cite,
}: {
  text: string
  evidence?: Row[]
  cite?: (r: Row) => void
}) {
  const linkCitations = (children: ReactNode) =>
    !cite
      ? children
      : Children.map(children, (child) => {
          if (typeof child !== 'string') return child
          return child.split(/(\[\d{1,3}\])/g).map((chunk, i) => {
            const entry = i % 2 ? evidence[Number(chunk.slice(1, -1)) - 1] : undefined
            return entry ? (
              <Btn
                key={i}
                tip={'查看引用 ' + chunk + ' ' + entry.title + ' · ' + entry.locator}
                className="k-cite-inline"
                onClick={() => cite(entry)}
              >
                {chunk}
              </Btn>
            ) : (
              chunk
            )
          })
        })
  return (
    <div className="k-md">
      <Markdown
        skipHtml
        components={{
          code: ({ children, className }) => {
            const language = className?.match(/(?:^|\s)language-([^\s]+)/)?.[1]
            return language && typeof children === 'string' ? (
              <CodeSnippet language={language} text={children.replace(/\n$/, '')} />
            ) : (
              <code className={className}>{children}</code>
            )
          },
          p: ({ children }) => <p>{linkCitations(children)}</p>,
          li: ({ children }) => <li>{linkCitations(children)}</li>,
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) =>
            /^https?:\/\//i.test(href || '') ? (
              <a href={href} data-tip="在外部打开链接" target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
export function Editor({ seed, call, done, close, refresh }: EditorProps) {
  const [title, setTitle] = useState(seed.title || ''),
    [body, setBody] = useState(seed.body || '')
  const [preview, view] = useState(false)
  const [leaving, leave] = useState(false)
  const dirty = title !== (seed.title || '') || body !== (seed.body || '')
  async function save() {
    const r = await call('doc.add', { title, text: body, requestId: crypto.randomUUID() })
    refresh()
    done(r.id, 'doc')
  }
  return (
    <Modal title="添加原始资料" close={() => (dirty ? leave(true) : close())} className="k-editor">
      <Input
        aria-label="标题"
        placeholder="标题"
        maxLength={256}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="k-inline">
        <Btn
          className="ml-auto"
          tip="切换编辑与 Markdown 预览"
          aria-pressed={preview}
          onClick={() => view(!preview)}
        >
          {preview ? '编辑' : '预览'}
        </Btn>
      </div>
      {preview ? (
        <Markup text={body} />
      ) : (
        <Textarea
          aria-label="正文"
          className="k-text"
          placeholder="在这里输入 Markdown 正文…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      )}
      <footer>
        <Save tip="保存到原始资料" run={save}>
          保存资料
        </Save>
      </footer>
      {leaving && (
        <Modal
          title="保留未提交的内容？"
          description="继续编辑可保留当前文字。放弃后无法恢复。"
          close={() => leave(false)}
        >
          <div className="k-inline">
            <Btn tip="放弃本次修改" className="k-danger" onClick={close}>
              放弃修改
            </Btn>
            <Btn className="primary" tip="继续编辑并保留输入" onClick={() => leave(false)}>
              继续编辑
            </Btn>
          </div>
        </Modal>
      )}
    </Modal>
  )
}

type ReaderProps = Shared & {
  target: Row
  open: (row: Row) => void
  back: () => void
  close: () => void
  ask: (r: Row) => void
}
export function Reader(props: ReaderProps) {
  const { call, target, epoch, close, back } = props
  const { value, error } = useData(call, 'item.get', { id: target.id, revision: target.revision }, epoch)
  return (
    <aside className="k-reader">
      <div className="k-bar">
        <Btn tip="返回上一项" className="icon" onClick={back}>
          <ChevronLeft />
        </Btn>
        <span className="k-hint">资料详情{value && ` · ${date(value.updated)} · v${value.version}`}</span>
        <Btn className="icon ml-auto" tip="关闭详情" onClick={close}>
          <X />
        </Btn>
      </div>
      {!value ? (
        <p className="k-hint">{error || '正在读取…'}</p>
      ) : (
        <Content
          key={[
            value.id,
            value.selectedRevision,
            target.segment,
            target.quote,
            target.offset,
            target.code?.start,
            target.code?.end,
            target.query,
          ].join(':')}
          data={value}
          {...props}
        />
      )}
    </aside>
  )
}
function Content(props: ReaderProps & { data: Row }) {
  const { data: d, call, open, refresh, notify } = props
  const [meta, set] = useState(false)
  const [analyze, showAnalysis] = useState(false)
  const old = d.selectedRevision !== d.revision
  const update = async (v: Row) => {
    await call('item.change', { id: d.id, expectedRevision: d.version, ...v })
    set(false)
    refresh()
  }
  return (
    <div className="scroll k-reading">
      <h2>{d.title}</h2>
      <div className="k-inline">
        <Menu
          align="end"
          tip="查看版本历史"
          items={d.versions.map((v: Row) => ({
            label: date(v.ts) + ' · ' + v.revision.slice(0, 7),
            selected: d.selectedRevision === v.revision,
            action: () => open({ id: d.id, revision: v.revision }),
          }))}
        >
          <History />
          历史
        </Menu>
        {!old && (
          <Btn tip="整理标签和摘要" onClick={() => set(true)}>
            <Tags />
            标签
          </Btn>
        )}
        {!old && d.status === 'available' && (
          <Btn aria-label="同步分析" tip="同步分析本文，预览标签建议" onClick={() => showAnalysis(true)}>
            <RefreshCw />
            同步分析
          </Btn>
        )}
      </div>
      {!old && <Lifecycle {...props} />}
      {d.tags.length > 0 && (
        <p className="k-hint k-reading-tags scroll">{d.tags.map((t: Row) => '#' + t.label).join('　')}</p>
      )}
      {old && <p className="k-hint">正在查看历史版本</p>}
      {!d.code && !!d.summary && !d.text.startsWith(d.summary) && <blockquote>{d.summary}</blockquote>}
      <Original {...props} />
      {meta && <TagEditor data={d} call={call} save={update} close={() => set(false)} />}
      {analyze && (
        <AnalyzeTags
          call={call}
          docId={d.id}
          refresh={refresh}
          notify={notify}
          close={() => showAnalysis(false)}
        />
      )}
    </div>
  )
}

export function Ask({
  call,
  lib,
  open,
  edit,
  close,
  seed,
  inline = false,
}: {
  inline?: boolean
  call: Shared['call']
  lib: Row
  open: (r: Row) => void
  edit: (r: Row) => void
  close: () => void
  seed: Row
}) {
  const [query, type] = useState(seed.question || '')
  const [local, only] = useState(!!seed.localOnly)
  const [result, set] = useState<Row>(),
    [error, err] = useState(''),
    [busy, wait] = useState(false)
  const control = useRef<AbortController | null>(null)
  async function submit() {
    control.current?.abort()
    const c = new AbortController()
    control.current = c
    err('')
    wait(true)
    set(undefined)
    try {
      const res = await call('model.ask', { question: query, docId: seed.id, localOnly: local }, c.signal)
      if (!c.signal.aborted) set({ ...res, question: query })
    } catch (e: any) {
      if (!c.signal.aborted) err(e.message)
    } finally {
      if (c === control.current) wait(false)
    }
  }
  useEffect(() => {
    if (seed.question) void submit()
    return () => control.current?.abort()
  }, [])
  const description = local
    ? '仅在本机查找，不向模型或 XERJ 发送问题。'
    : lib.model
      ? '将发送命中片段给 DSH 当前模型。请核对答案和证据。'
      : '本地摘录模式 · 可在库设置中启用 DSH 模型。'
  function cite(e: Row) {
    if (!inline) close()
    open({
      id: e.id,
      revision: e.revision,
      quote: e.text,
      locator: e.locator,
      segment: e.segment,
      offset: e.offset,
      code: e.code,
      query: e.code ? result?.question : undefined,
    })
  }
  const body = (
    <>
      {lib.searchEndpoint && !local && (
        <span className="k-hint">
          已启用 XERJ · {lib.searchEndpoint.url}
          {lib.searchEndpoint.includeRaw ? ' · 含原文' : ''}
        </span>
      )}
      {inline ? (
        <div className="k-inline k-query-title">
          <strong>{seed.question}</strong>
          {busy && (
            <Btn tip="停止生成" className="icon" onClick={() => control.current?.abort()}>
              <Square />
            </Btn>
          )}
        </div>
      ) : (
        <div className="k-inline">
          <Input
            aria-label="问题"
            placeholder="输入要查询的问题…"
            autoFocus
            maxLength={500}
            value={query}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && !busy) void submit()
            }}
          />
          <Btn
            tip={busy ? '停止生成' : '提交问题'}
            className="primary"
            onClick={() => (busy ? control.current?.abort() : void submit())}
          >
            {busy ? <Square /> : <ArrowUp />}
          </Btn>
        </div>
      )}
      {!inline && !!(lib.model || lib.searchEndpoint) && (
        <label className="k-hint">
          <input type="checkbox" checked={local} onChange={(e) => only(e.currentTarget.checked)} />{' '}
          仅在本地查找，不调用模型和 XERJ
        </label>
      )}
      {busy && <span role="status">正在查找依据…</span>}
      {error && <span role="alert">{error}</span>}
      {result && (
        <>
          <strong>
            {result.mode === 'model' ? '模型回答' : result.mode === 'empty' ? '依据不足' : '原文摘录'} ·{' '}
            {result.evidence.some((e: Row) => e.hops) && '图谱关联 · '}
            {result.retrieval === 'xerj' ? 'XERJ 与本地检索' : '本地检索'}
          </strong>
          {result.warning && <span className="k-danger">{result.warning}</span>}
          {result.retry && (
            <Btn tip="使用原问题重试模型回答" onClick={() => void submit()}>
              重试回答
            </Btn>
          )}
          {result.mode === 'extract' ? null : (
            <Markup text={result.answer} evidence={result.evidence} cite={cite} />
          )}
          {!!result.evidence.length && (
            <span className="k-hint">{result.mode === 'empty' ? '相关资料，仅供核对' : '查看依据'}</span>
          )}
          {result.evidence.map((e: Row, j: number) => (
            <Btn className="k-evidence" key={e.id + '-' + j} tip="回看证据版本" onClick={() => cite(e)}>
              <span>
                [{j + 1}] {e.hops ? e.hops + ' 跳关联 · ' : ''}
                {e.title} · {e.locator}
              </span>
              {result.mode === 'extract' &&
                (e.code ? (
                  <CodeSnippet
                    text={e.text}
                    language={e.code.language}
                    start={e.code.start}
                    query={result.question}
                  />
                ) : (
                  <span className="k-evidence-text">{e.text}</span>
                ))}
            </Btn>
          ))}
          {result.mode !== 'empty' && result.evidence.length > 0 && (
            <Btn
              className="primary"
              tip="检查并另存回答为一份资料"
              onClick={() =>
                edit({
                  title: result.question.slice(0, 256),
                  body:
                    result.answer +
                    '\n\n参考资料\n' +
                    result.evidence
                      .map((e: Row, j: number) => '[' + (j + 1) + '] ' + e.title + ' · ' + e.locator)
                      .join('\n'),
                })
              }
            >
              <Plus />
              另存为资料
            </Btn>
          )}
        </>
      )}
    </>
  )
  return inline ? (
    <section className="k-column">
      <div className="k-bar">
        <Btn tip="返回搜索结果" onClick={close}>
          <ChevronLeft />
          返回搜索结果
        </Btn>
      </div>
      <div className="k-answer scroll">
        <span className="k-hint">{description}</span>
        {body}
      </div>
    </section>
  ) : (
    <Modal
      title={seed.id ? '问本文 · ' + seed.title : '询问知识库'}
      className="reading"
      close={close}
      description={description}
    >
      {body}
    </Modal>
  )
}
