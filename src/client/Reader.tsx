import { useState, useEffect, useRef } from 'react'
import { Lifecycle } from './Lifecycle'
import { CodeSnippet } from './Syntax'
import { Original } from './Original'
import { AnalyzeTags, TagEditor } from './Tags'
import { Markup } from './Markup'
import { Network, ArrowUp, ChevronLeft, History, Plus, Square, Tags, RefreshCw, X } from 'lucide-react'
import { Btn, Input, Textarea, Modal, Menu } from '../ui'
import { type Row, type Shared, Save, useCheckedEvidence, useData, date } from './common'

type EditorProps = Pick<Shared, 'call'> & {
  seed: Row
  done: (id: string, kind: string, libraryId: string) => void
  close: () => void
  refresh?: () => void
  first?: boolean
}
export function Editor({ seed, call, done, close, refresh, first }: EditorProps) {
  const [title, setTitle] = useState(seed.title || ''),
    [body, setBody] = useState(seed.body || '')
  const [preview, view] = useState(false)
  const [leaving, leave] = useState(false)
  const dirty = title !== (seed.title || '') || body !== (seed.body || '')
  async function save() {
    const r = await call(first ? 'doc.first' : 'doc.add', {
      title,
      text: body,
      requestId: crypto.randomUUID(),
    })
    refresh?.()
    done(r.id, 'doc', r.libraryId)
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
  const [related, expand] = useState(false)
  const links = useData(
    call,
    !old && !d.review && d.status === 'available' ? 'item.related' : '',
    {
      id: d.id,
      revision: d.selectedRevision,
      range: props.target.searchContext?.range,
    },
    props.epoch,
  ).value as Row[] | undefined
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
      {!!links?.length && (
        <Btn tip="查看关联资料" aria-expanded={related} onClick={() => expand(!related)}>
          <Network />
          {d.code ? '调用与定义' : '关联资料'}
        </Btn>
      )}
      {related &&
        links?.map((item, j) => (
          <Btn
            key={j}
            className="k-evidence"
            tip={'查看关联原文「' + item.title + '」'}
            onClick={() => open(item)}
          >
            <span>
              {item.via} · {item.title} · {item.locator}
            </span>
          </Btn>
        ))}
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
  const inherited = !!seed.searchContext?.noExternal || lib.retrieval?.mode === 'local'
  const [privateRequest, only] = useState(false)
  const local = inherited || privateRequest
  const [answer, set] = useState<Row>(),
    [failure, err] = useState(''),
    [busy, wait] = useState(false)
  const { value: result, error } = useCheckedEvidence(
    call,
    lib.seq,
    { value: answer, error: failure },
    'evidence',
  )
  const control = useRef<AbortController | null>(null)
  async function submit(retry?: Row) {
    const question = retry?.question || query.trim()
    if (!question || busy) return
    const passages =
      seed.passages ||
      retry?.evidence?.map(({ id, revision, segment, offset, text }: Row) => ({
        id,
        revision,
        segment,
        offset,
        length: text.length,
      }))
    control.current?.abort()
    const c = new AbortController()
    control.current = c
    err('')
    wait(true)
    set(undefined)
    try {
      const res = await call(
        'model.ask',
        {
          question,
          docId: seed.id,
          revision: seed.selectedRevision || seed.revision,
          concept: seed.concept,
          pins: seed.pins,
          range: seed.searchContext?.range,
          noExternal: local,
          allowModel: !!lib.model && !local,
          passages,
        },
        c.signal,
      )
      if (!c.signal.aborted) set({ ...res, question, noExternal: local || res.noExternal })
    } catch (e: any) {
      if (!c.signal.aborted) err(e.message)
    } finally {
      if (c === control.current) wait(false)
    }
  }
  useEffect(() => {
    if (inline && seed.passages && !control.current) void submit()
    return () => {
      if (!inline) control.current?.abort()
    }
  }, [])
  const description = local
    ? '禁止外发，仅查找本机原文。无法使用模型回答。'
    : [
        lib.model ? '将问题和命中片段发送给 DSH 当前模型，可能产生费用。' : '未启用模型回答，仅显示原文。',
        !inline && !seed.concept && lib.retrieval?.rerank
          ? 'AI 重排会向模型发送问题和候选片段，可能产生费用。'
          : '',
        inline
          ? '仅根据此次搜索的前 8 处命中和引用上限作答。'
          : seed.concept
            ? '仅使用当前概念有出处的依据。'
            : '',
      ]
        .filter(Boolean)
        .join(' ')
  function cite(e: Row) {
    if (!inline) close()
    open({
      id: e.id,
      searchContext: { ...seed.searchContext, noExternal: local || result?.noExternal },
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
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && !busy)
                void submit()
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
      {!inline && !inherited && !!(lib.model || lib.retrieval?.rerank) && (
        <details>
          <summary data-tip="调整本次提问的外发限制">外发限制</summary>
          <label>
            <input type="checkbox" checked={privateRequest} onChange={(e) => only(e.currentTarget.checked)} />{' '}
            禁止外发
          </label>
        </details>
      )}
      {busy && <span role="status">正在查找依据…</span>}
      {error && <span role="alert">{error}</span>}
      {result && (
        <>
          <strong>
            {result.mode === 'model' ? '模型回答' : result.mode === 'empty' ? '依据不足' : '原文摘录'} ·{' '}
            {result.evidence.some((e: Row) => e.hops) && '图谱关联 · '}
            {result.retrieval === 'concept'
              ? '概念依据'
              : result.retrieval === 'saved'
                ? '复用已核对的依据'
                : result.retrieval === 'xerj'
                  ? 'XERJ 与本地检索'
                  : '本地检索'}
          </strong>
          {result.warning && <span className="k-danger">{result.warning}</span>}
          {result.retry && !local && !!lib.model && (
            <Btn tip="使用原问题重试模型回答" onClick={() => void submit(result)}>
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
          {result.mode !== 'empty' && result.evidence.length > 0 && !local && !result.noExternal && (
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
