import { modelScope } from './ModelConsent'
import { useState, useEffect, useRef, useLayoutEffect } from 'react'
import { Lifecycle } from './Lifecycle'
import { CodeSnippet } from './Syntax'
import { Original } from './Original'
import { AnalyzeTags, TagEditor } from './Tags'
import { Markup } from './Markup'
import { Info, Network, ArrowUp, ChevronLeft, History, Plus, Square, Tags, RefreshCw, X } from 'lucide-react'
import { Btn, Input, Textarea, Modal, Menu } from '../ui'
import {
  type Row,
  type Shared,
  Save,
  useCheckedEvidence,
  type EvidenceLocation,
  passage,
  useData,
  date,
} from './common'

type EditorProps = Pick<Shared, 'call'> & {
  seed: Row
  done: (id: string, kind: string, libraryId: string) => void
  close: () => void
  refresh?: () => void
  first?: boolean
  lib?: Row
}
export function Editor({ seed, call, done, close, refresh, first, lib }: EditorProps) {
  const [title, setTitle] = useState(seed.title || ''),
    [body, setBody] = useState(seed.body || '')
  const [exposure, review] = useState<Row | undefined>(lib?.intakeExposure)
  const [preview, view] = useState(false)
  const [leaving, leave] = useState(false)
  const dirty = title !== (seed.title || '') || body !== (seed.body || '')
  async function save() {
    const r = await call(first ? 'doc.first' : 'doc.add', {
      title,
      libraryId: lib?.id,
      signature: exposure?.signature,
      text: body,
      requestId: crypto.randomUUID(),
    })
    if (r.exposure) return review(r.exposure)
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
      {exposure && (
        <p className="k-scope-alert" role="alert">
          {exposure.notice}
        </p>
      )}
      <footer>
        <Save tip="保存到原始资料" run={save}>
          {exposure ? '确认范围并保存' : '保存资料'}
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
  const { value: fresh, error } = useData(
    call,
    'item.get',
    { id: target.id, revision: target.revision },
    epoch,
  )
  // During a background refresh only retain the same, still-mounted
  // document. An error or navigation must never fall back to its content.
  const current = useRef<{ target: Row; data: Row }>(undefined)
  const value = fresh || (!error && current.current?.target === target ? current.current.data : undefined)
  useLayoutEffect(() => {
    current.current = value ? { target, data: value } : undefined
    return () => {
      current.current = undefined
    }
  }, [value, target])
  const [editor, edit] = useState<Row>()
  const [layout, setLayout] = useState<string>()
  const width = layout || value?.layout || 'auto'
  return (
    <aside className="k-reader" data-layout={width}>
      <div className="k-bar">
        <Btn tip="返回上一项" className="icon" onClick={back}>
          <ChevronLeft />
        </Btn>
        <span className="k-hint">阅读原文</span>
        <Btn className="icon ml-auto" tip="关闭详情" onClick={close}>
          <X />
        </Btn>
      </div>
      {!value ? (
        <div className="k-hint">
          <p>{error || '正在读取…'}</p>
          {target.revision && error?.includes('版本已更新') && (
            <Btn tip="单独查看最新版本" onClick={() => props.open({ id: target.id, latest: true })}>
              查看新版
            </Btn>
          )}
        </div>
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
            target.anchor,
          ].join(':')}
          layout={width}
          changeLayout={(next) => {
            setLayout(next)
            void call('item.layout', { layout: next }).catch(() => props.notify('阅读布局未能保存'))
          }}
          edit={() => edit(value)}
          data={value}
          {...props}
        />
      )}
      {editor && value?.id === editor.id && (
        <TagEditor
          data={editor}
          call={call}
          close={() => edit(undefined)}
          conflict={value.version !== editor.version}
          save={async (patch) => {
            await call('item.change', { id: editor.id, expectedRevision: editor.version, ...patch })
            edit(undefined)
            props.refresh()
          }}
        />
      )}
    </aside>
  )
}
// A navigation entry can remember drafts and disclosure state in memory.
// Only numeric coordinates for an explicit reading position cross the IPC.
const states = new WeakMap<Row, Row>()
function Content(
  props: ReaderProps & {
    data: Row
    edit: () => void
    layout: string
    changeLayout: (layout: string) => void
  },
) {
  const { data: d, call, open, refresh, notify } = props
  const { target } = props
  const [frame] = useState<Row>(() => {
    const prev = states.get(target)
    if (prev && prev.revision === d.selectedRevision) return prev
    const fresh = !!(
      target.query ||
      target.quote ||
      target.anchor ||
      target.segment != null ||
      target.code?.start
    )
    return { revision: d.selectedRevision, ...(!fresh && d.reading), fresh }
  })
  const scroll = useRef<HTMLDivElement>(null)
  const [details, detail] = useState(!!frame.details)
  useLayoutEffect(() => {
    states.set(target, frame)
    const node = scroll.current!
    if (frame.top != null) node.scrollTop = frame.top
    let timer: ReturnType<typeof setTimeout> | undefined
    function save() {
      clearTimeout(timer)
      if (frame.part == null || frame.fresh) return
      void call('item.position', {
        id: d.id,
        revision: d.selectedRevision,
        part: frame.part,
        top: frame.top || 0,
      }).catch(() => {})
    }
    function remember() {
      frame.top = Math.max(0, Math.round(node.scrollTop))
      clearTimeout(timer)
      timer = setTimeout(save, 300)
    }
    node.addEventListener('scroll', remember)
    return () => {
      node.removeEventListener('scroll', remember)
      save()
    }
  }, [frame, call, d.id, d.selectedRevision, target])
  const [analyze, showAnalysis] = useState(false)
  const old = d.selectedRevision !== d.revision
  const [related, expand] = useState(!!frame.related)
  useLayoutEffect(() => {
    Object.assign(frame, { details, related })
  }, [details, related, frame])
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
  return (
    <div ref={scroll} className="scroll k-reading">
      <h2>{d.title}</h2>
      <div className="k-inline">
        <Btn tip="查看资料信息" aria-expanded={details} onClick={() => detail(!details)}>
          <Info />
          资料信息
        </Btn>
        {!old && <Lifecycle {...props} noExternal={!!props.target.searchContext?.noExternal} />}
        {!!links?.length && (
          <Btn tip="查看关联资料" aria-expanded={related} onClick={() => expand(!related)}>
            <Network />
            {d.code ? '调用与定义' : '关联资料'}
          </Btn>
        )}
      </div>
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
      {details && (
        <div className="k-info">
          <div className="k-inline">
            <span className="k-hint">
              {date(d.versions.find((row: Row) => row.revision === d.selectedRevision)?.ts || d.updated)} ·{' '}
              {d.selectedRevision.slice(0, 8)}
            </span>
            <select
              data-tip="设置本库阅读布局"
              aria-label="阅读布局"
              value={props.layout}
              onChange={(e) => props.changeLayout(e.target.value)}
            >
              <option value="auto">自动布局</option>
              <option value="wide">宽屏阅读</option>
            </select>
          </div>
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
              <Btn tip="整理标签和摘要" onClick={props.edit}>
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
          {!old && d.managed && (
            <details className="k-copy-path">
              <summary data-tip="查看托管副本在本机的保存位置">
                托管副本 · {Math.ceil(d.managed.size / 1024)} KB
              </summary>
              <p className="k-hint">{d.path}</p>
            </details>
          )}
          {!old && d.tags.length > 0 && (
            <p className="k-hint k-reading-tags scroll">{d.tags.map((t: Row) => '#' + t.label).join('　')}</p>
          )}
          {!old && !d.code && !!d.summary && !d.text.startsWith(d.summary) && (
            <blockquote>{d.summary}</blockquote>
          )}
        </div>
      )}
      {old && (
        <p className="k-hint">
          正在查看历史版本。
          <Btn tip="单独查看最新版本" onClick={() => open({ id: d.id, latest: true })}>
            查看新版
          </Btn>
        </p>
      )}
      {target.latest && <p className="k-hint">这是最新版本，不能作为旧回答的证据。</p>}
      <Original {...props} frame={frame} />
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
  const [privateRequest, only] = useState(!!seed.privateRequest)
  const local = inherited || privateRequest
  const { answerTarget, rerankTarget } = modelScope(lib, local)
  const model = !inline || seed.answerTarget === answerTarget ? answerTarget : ''
  const [answer, set] = useState<Row | undefined>(seed.answer),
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
      retry?.evidence?.map((r: EvidenceLocation & { text: string }) => passage(r, r.text)) ?? seed.passages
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
          answerTarget: model,
          rerankTarget: !passages && !seed.concept ? rerankTarget : '',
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
        model
          ? '将问题和命中片段发送给 DSH 当前模型，可能产生费用。'
          : lib.model
            ? '模型问答已暂停，仅显示原文。请在「模型与外发」核对默认模型。'
            : '未启用模型回答，仅显示原文。',
        !inline && !seed.concept && lib.retrieval?.rerank
          ? rerankTarget
            ? 'AI 重排会向模型发送问题和候选片段，可能产生费用。'
            : 'AI 重排已暂停。'
          : '',
        inline
          ? '仅根据此次搜索的前 8 处命中和引用上限作答。'
          : seed.concept
            ? '仅使用当前概念有出处的依据。'
            : '',
      ]
        .filter(Boolean)
        .join(' ')
  const questionInput = useRef<HTMLInputElement>(null)
  const restore = useRef(seed.returnToEvidence)
  useLayoutEffect(() => {
    if (restore.current == null || !result) return
    const dialog = questionInput.current?.closest('[role="dialog"]')
    const active = dialog?.querySelectorAll<HTMLButtonElement>('.k-evidence')[restore.current]
    restore.current = undefined
    if (dialog && active) {
      dialog.scrollTop = seed.answerTop || 0
      active.focus({ preventScroll: true })
    }
  }, [result, seed])
  function cite(e: Row) {
    if (!inline) close()
    open({
      id: e.id,
      // The navigation entry lives only in this panel. On return the answer
      // is locally revalidated in useCheckedEvidence, never resubmitted.
      returnAsk: inline
        ? undefined
        : {
            ...seed,
            question: query,
            privateRequest,
            answer: result,
            answerTop: questionInput.current?.closest('[role="dialog"]')?.scrollTop,
            returnToEvidence: result?.evidence.indexOf(e),
          },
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
            ref={questionInput}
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
          {result.retry && !!model && model === result.answerTarget && (
            <Btn tip="使用原问题重试模型回答" onClick={() => void submit(result)}>
              重试回答
            </Btn>
          )}
          {result.mode === 'extract' ? null : (
            <Markup
              text={result.answer}
              evidence={result.evidence}
              cite={cite}
              restricted={local || result.noExternal}
            />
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
