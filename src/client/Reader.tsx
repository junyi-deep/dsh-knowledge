import { useState, useEffect, useRef } from 'react'
import { Original } from './Original'
import { DraftChanges } from './PublishCenter'
import Markdown from 'react-markdown'
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronLeft,
  FileText,
  Folder,
  History,
  Link2,
  Pencil,
  Plus,
  Quote,
  Sparkles,
  Square,
  Star,
  X,
} from 'lucide-react'
import { Btn, Input, Textarea, Modal, Menu } from '../ui'
import { type Row, type Shared, Choose, Save, useData, date } from './common'

type EditorProps = Shared & { seed: Row; done: (id?: string, kind?: string) => void; close: () => void }
export function Markup({ text }: { text: string }) {
  return (
    <div className="k-md">
      <Markdown
        skipHtml
        components={{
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
function documentRef(d: Row) {
  const segment = d.segments?.find((s: Row) => s.text.trim())
  return {
    doc: d.id,
    sourceRev: d.revision,
    title: d.title,
    quote: (segment?.text || d.text).trim().slice(0, 480),
  }
}
export function Editor({ seed, call, done, close, refresh, notify }: EditorProps) {
  const manual = seed.manual
  const draft = seed.state
  const { value: policy } = useData(call, manual ? 'publish.policy' : '', { sourceId: 'manual' })
  const [title, setTitle] = useState(seed.title || ''),
    [body, setBody] = useState(seed.body ?? seed.text ?? '')
  const [folder, setFolder] = useState<Row>({ id: seed.folderId || '', name: seed.folder || '未分类' })
  const [refs, ref] = useState<Row[]>(seed.refs || []),
    [links, link] = useState<Row[]>(seed.links || [])
  const [choose, show] = useState(''),
    [preview, view] = useState(false),
    [rebase, confirm] = useState(false)
  const [quote, setQuote] = useState<Row>()
  const [leaving, leave] = useState(false)
  const dirty =
    title !== (seed.title || '') ||
    body !== (seed.body ?? seed.text ?? '') ||
    folder.id !== (seed.folderId || '') ||
    JSON.stringify([refs, links]) !== JSON.stringify([seed.refs || [], seed.links || []])
  const conflict = seed.current && seed.current.version !== seed.baseVersion
  const save = async (state: string) => {
    const values = { title, body, refs, links, folderId: folder.id, requestId: crypto.randomUUID() }
    if (manual) {
      const r = await call('doc.add', { ...values, text: body })
      refresh()
      done(r.id, 'doc')
      return
    }
    if (draft) {
      const r = await call('draft.decide', {
        ...values,
        id: seed.id,
        expectedRevision: seed.version,
        state,
        rebase: rebase ? seed.current.version : undefined,
      })
      refresh()
      done(r.pageId, 'page')
      return
    }
    const result = await call('draft.create', {
      ...values,
      pageId: seed.pageId,
      baseVersion: seed.baseVersion,
    })
    refresh()
    done(result.id, 'draft')
  }
  return (
    <Modal
      title={manual ? '添加原始资料' : draft ? '审核知识主题' : seed.pageId ? '修改知识主题' : '新建知识主题'}
      close={() => (dirty ? leave(true) : close())}
      className="k-editor"
    >
      <Input
        aria-label="标题"
        placeholder="标题"
        maxLength={256}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="k-inline">
        <Btn tip="选择主目录" onClick={() => show('folder')}>
          <Folder />
          {folder.name}
        </Btn>
        {!manual && (
          <>
            <Btn tip="绑定原文和版本" onClick={() => show('doc')}>
              <Quote />
              引用资料
            </Btn>
            <Btn tip="添加同库知识主题关系" onClick={() => show('page')}>
              <Link2 />
              关联
            </Btn>
          </>
        )}
        <Btn
          className="ml-auto"
          tip="切换编辑与 Markdown 预览"
          aria-pressed={preview}
          onClick={() => view(!preview)}
        >
          {preview ? '编辑' : '预览'}
        </Btn>
      </div>
      {policy?.enabled && (
        <p className="k-hint">
          手动添加的资料将由 DSH 默认模型整理，
          {policy.config.mode === 'auto' ? '通过检查后自动发布。' : '整理后进入待审核。'}
        </p>
      )}
      {draft && <DraftChanges seed={seed} refs={refs} replace={ref} />}
      {conflict && (
        <label className="k-danger">
          <input type="checkbox" checked={rebase} onChange={(e) => confirm(e.target.checked)} />{' '}
          原页面已变化，我已重新核对版本
        </label>
      )}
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
      {refs.map((r, j) => (
        <div className="k-inline" key={j}>
          <Quote />
          <span className="k-truncate">
            {r.title || r.locator || '引用'} · {r.quote}
          </span>
          <Btn
            tip="对照并调整引文"
            onClick={async () => {
              try {
                const d = await call('item.get', { id: r.doc })
                setQuote({ ...d, index: j, quote: r.quote, changed: d.revision !== r.sourceRev })
              } catch (e: any) {
                notify(e.message)
              }
            }}
          >
            核对
          </Btn>
          <Btn className="icon" tip="移除此引用" onClick={() => ref(refs.filter((_, i) => i !== j))}>
            <X />
          </Btn>
        </div>
      ))}
      {links.map((r, j) => (
        <div className="k-inline" key={r.target}>
          <span className="k-truncate">{r.title || r.target.slice(0, 8)}</span>
          <Input
            aria-label="关系类型"
            placeholder="关系类型"
            style={{ width: 100 }}
            value={r.type}
            onChange={(e) => link(links.map((v, k) => (k === j ? { ...v, type: e.target.value } : v)))}
          />
          <Input
            aria-label="关联依据"
            placeholder="说明关联依据"
            value={r.evidence}
            onChange={(e) => link(links.map((v, k) => (k === j ? { ...v, evidence: e.target.value } : v)))}
          />
          <Btn tip="移除此关系" className="icon" onClick={() => link(links.filter((_, i) => i !== j))}>
            <X />
          </Btn>
        </div>
      ))}
      {draft && !refs.length && <p className="k-hint">此页尚无原始资料引用，发布后会标记为无来源。</p>}
      <footer>
        {draft ? (
          <>
            <Save className="k-danger" tip="驳回此草稿" run={() => save('rejected')}>
              驳回
            </Save>
            <Save className="" tip="暂存修改，仍需审核" run={() => save('pending')}>
              暂存
            </Save>
            <Save tip="采纳并发布到知识库" run={() => save('approved')}>
              <Check />
              采纳发布
            </Save>
          </>
        ) : (
          <Save tip={manual ? '保存到原始资料' : '提交到待审核列表'} run={() => save('pending')}>
            {manual ? '保存资料' : '提交审核'}
          </Save>
        )}
      </footer>
      {leaving && (
        <Modal
          title="保留未提交的内容？"
          description="继续编辑可保留当前文字和引用。放弃后无法恢复。"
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
      {choose && (
        <Choose
          title={choose === 'folder' ? '选择主目录' : choose === 'doc' ? '选择引用资料' : '选择关联页'}
          op={choose === 'folder' ? 'folder.list' : 'browse.list'}
          input={choose === 'folder' ? {} : { kind: choose, onlyAvailable: true }}
          call={call}
          close={() => show('')}
          extra={
            choose === 'folder' ? (
              <Btn
                tip="移出目录"
                onClick={() => {
                  setFolder({ id: '', name: '未分类' })
                  show('')
                }}
              >
                未分类
              </Btn>
            ) : null
          }
          select={async (row) => {
            show('')
            if (choose === 'folder') setFolder(row)
            if (
              choose === 'page' &&
              row.id !== seed.pageId &&
              row.id !== seed.page &&
              !links.some((r) => r.target === row.id)
            )
              link([...links, { target: row.id, title: row.title, type: '关联', evidence: '' }])
            if (choose === 'doc')
              try {
                const d = await call('item.get', { id: row.id })
                setQuote({ ...d, quote: documentRef(d).quote })
              } catch (e: any) {
                notify(e.message)
              }
          }}
        />
      )}
      {quote && (
        <Modal title="核对引用原文" close={() => setQuote(undefined)}>
          {quote.changed && <p className="k-danger">资料已更新，请从最新原文中重新摘录。</p>}
          <pre className="k-pre scroll">{quote.text}</pre>
          <Textarea
            value={quote.quote}
            aria-label="引用片段"
            maxLength={1200}
            onChange={(e) => setQuote({ ...quote, quote: e.target.value })}
          />
          <Save
            tip="确认原文片段和版本"
            run={async () => {
              if (!quote.quote.trim() || !quote.text.includes(quote.quote.trim()))
                throw new Error('请选用原文中连续的文字')
              const r = { ...documentRef(quote), quote: quote.quote.trim() }
              ref(quote.index === undefined ? [...refs, r] : refs.map((v, j) => (j === quote.index ? r : v)))
              setQuote(undefined)
            }}
          >
            确认引用
          </Save>
        </Modal>
      )}
    </Modal>
  )
}

type ReaderProps = Shared & {
  sessionId?: string
  target: Row
  open: (row: Row) => void
  back: () => void
  close: () => void
  edit: (r: Row) => void
  ask: (r: Row) => void
}
export function Reader(props: ReaderProps) {
  const { call, target, epoch, close, back, edit } = props
  const { value, error } = useData(
    call,
    target.kind === 'draft' ? 'draft.get' : 'item.get',
    { id: target.id, revision: target.revision },
    epoch,
  )
  return (
    <aside className="k-reader">
      <div className="k-bar">
        <Btn tip="返回上一项" className="icon" onClick={back}>
          <ChevronLeft />
        </Btn>
        <span className="k-hint">{target.kind === 'draft' ? '审核记录' : value?.folder || '详情'}</span>
        <Btn className="icon ml-auto" tip="关闭详情" onClick={close}>
          <X />
        </Btn>
      </div>
      {!value ? (
        <p className="k-hint">{error || '正在读取…'}</p>
      ) : target.kind === 'draft' ? (
        <div className="scroll k-reading">
          <h2>{value.title}</h2>
          <div className="k-hint">
            {value.origin} · {date(value.updated)}
          </div>
          {!value.refs?.length && (
            <p className="k-hint">尚无原文引用。可添加依据，或以个人撰写的知识主题发布。</p>
          )}
          {value.reason && <p className="k-danger">{value.reason}</p>}
          {value.state === 'pending' && (
            <Btn className="primary" tip="核对引用和修改内容" onClick={() => edit(value)}>
              审核草稿
            </Btn>
          )}
          <Markup text={value.body} />
        </div>
      ) : (
        <Content
          key={value.id + value.selectedRevision + String(target.segment) + target.quote}
          data={value}
          {...props}
        />
      )}
    </aside>
  )
}
function Content(props: ReaderProps & { data: Row }) {
  const { data: d, call, open, edit, epoch, refresh } = props
  const [meta, set] = useState(false),
    [choose, show] = useState(false)
  const [labels, type] = useState(d.userTags.join('，')),
    [summary, describe] = useState(d.summary),
    [folder, move] = useState<Row>({ id: d.folderId, name: d.folder })
  const doc = d.kind === 'doc',
    old = d.selectedRevision !== d.revision
  const { value } = useData(call, doc || old ? '' : 'neighbors', { id: d.id }, epoch)
  const update = async (v: Row) => {
    await call('item.change', { id: d.id, expectedRevision: d.version, ...v })
    set(false)
    refresh()
  }
  const current = { ...d, folderId: d.folderId, pageId: d.id, baseVersion: d.version }
  return (
    <div className="scroll k-reading">
      <h2>{d.title}</h2>
      <div className="k-inline">
        <span className="k-hint">
          {date(d.updated)} · v{d.version}
        </span>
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
        <Save tip={d.star ? '取消收藏' : '添加到收藏'} className="icon" run={() => update({ star: !d.star })}>
          <Star fill={d.star ? 'currentColor' : 'none'} />
        </Save>
        <Btn tip="设置目录、标签和摘要" className="icon" onClick={() => set(true)}>
          <Pencil />
        </Btn>
      </div>
      {d.tags.length > 0 && <p className="k-hint">{d.tags.map((t: Row) => '#' + t.label).join('　')}</p>}
      {d.review === 1 && <p className="k-danger">来源已变化，请核对引文后重新审核。</p>}
      {d.publication && (
        <p className="k-hint">
          {d.publication.mode === 'auto' ? '自动发布' : '人工采纳'} · {date(d.publication.at)}{' '}
          {d.publication.policyVersion ? ' · 策略 v' + d.publication.policyVersion : ''}
        </p>
      )}
      {old ? (
        <div className="k-inline">
          <span>历史版本</span>
          {!doc && (
            <Save
              tip="将此版本作为新草稿恢复"
              run={async () => {
                const r = await call('page.revert', {
                  id: d.id,
                  expectedRevision: d.version,
                  revision: d.selectedRevision,
                })
                refresh()
                open({ id: r.id, kind: 'draft' })
              }}
            >
              恢复为草稿
            </Save>
          )}
        </div>
      ) : doc ? null : (
        <Btn tip="编辑副本并提交审核" onClick={() => edit(current)}>
          <Pencil />
          提议修改
        </Btn>
      )}
      {!!d.summary && !d.text.startsWith(d.summary) && <blockquote>{d.summary}</blockquote>}
      {doc ? <Original {...props} /> : <Markup text={d.text} />}
      {!!d.refs.length && <h3>引用原文</h3>}
      {d.refs.map((r: Row, j: number) => (
        <div key={j}>
          <Btn
            className="nav"
            tip="打开引用当时的原文版本"
            onClick={() => open({ id: r.doc, revision: r.sourceRev, quote: r.quote, locator: r.locator })}
          >
            <FileText />
            <span className="k-truncate">{r.title}</span>
          </Btn>
          <span className="k-hint">
            {r.stale ? '已过期 · ' : ''}
            {r.locator}
          </span>
          <blockquote>{r.quote}</blockquote>
        </div>
      ))}
      {!doc && !d.refs.length && <p className="k-hint">暂无来源</p>}
      {!!value?.items.length && <h3>关联知识</h3>}
      {value?.items.map((r: Row) => (
        <div key={r.from + r.to}>
          <Btn className="nav" tip="查看关联知识主题" onClick={() => open({ id: r.id })}>
            <Link2 />
            <span className="k-truncate">{r.title}</span>
            <small>
              {r.from === d.id ? '→' : '←'} {r.type}
            </small>
          </Btn>
          <p className="k-hint">{r.evidence}</p>
        </div>
      ))}
      {meta && (
        <Modal title="整理信息" close={() => set(false)}>
          <Btn tip="选择归属目录" onClick={() => show(true)}>
            <Folder />
            {folder.name}
          </Btn>
          <label>
            手动标签，用逗号分隔
            <Input value={labels} onChange={(e) => type(e.target.value)} />
          </label>
          <label>
            摘要
            <Textarea value={summary} onChange={(e) => describe(e.target.value)} maxLength={1000} />
          </label>
          <Save
            tip="保存整理信息"
            run={() =>
              update({
                folderId: folder.id,
                tags: labels
                  .split(/[，,]/)
                  .map((v: string) => v.trim())
                  .filter(Boolean),
                summary,
              })
            }
          >
            保存
          </Save>
          {choose && (
            <Choose
              title="选择主目录"
              call={call}
              op="folder.list"
              close={() => show(false)}
              select={(r) => {
                move(r)
                show(false)
              }}
              extra={
                <Btn
                  tip="移出目录"
                  onClick={() => {
                    move({ id: '', name: '未分类' })
                    show(false)
                  }}
                >
                  未分类
                </Btn>
              }
            />
          )}
        </Modal>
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
}: {
  call: Shared['call']
  lib: Row
  open: (r: Row) => void
  edit: (r: Row) => void
  close: () => void
  seed: Row
}) {
  const [query, type] = useState(seed.question || '')
  const [local, only] = useState(false)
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
  return (
    <Modal
      title={seed.id ? '问本文 · ' + seed.title : '询问知识库'}
      className="reading"
      close={close}
      description={
        local
          ? '仅在本机查找，不向模型或 XERJ 发送问题。'
          : lib.model
            ? '将发送命中片段给 DSH 当前模型。请核对答案和证据。'
            : '本地摘录模式 · 可在库设置中启用 DSH 模型。'
      }
    >
      {lib.searchEndpoint && !local && (
        <span className="k-hint">
          已启用 XERJ · {lib.searchEndpoint.url}
          {lib.searchEndpoint.includeRaw ? ' · 含原文' : ' · 仅知识主题'}
        </span>
      )}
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
      {!!(lib.model || lib.searchEndpoint) && (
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
          {result.mode === 'extract' ? (
            <pre className="k-pre">{result.answer}</pre>
          ) : (
            <Markup text={result.answer} />
          )}
          {!!result.evidence.length && (
            <span className="k-hint">{result.mode === 'empty' ? '相关资料，仅供核对' : '查看依据'}</span>
          )}
          {result.evidence.map((e: Row, j: number) => (
            <Btn
              className="nav"
              key={e.id + '-' + j}
              tip="回看证据版本"
              onClick={() => {
                close()
                open({
                  id: e.id,
                  revision: e.revision,
                  quote: e.text,
                  locator: e.locator,
                  segment: e.segment,
                })
              }}
            >
              [{j + 1}] {e.hops ? e.hops + ' 跳关联 · ' : ''}
              {e.title} · {e.kind === 'doc' ? e.locator : '知识主题'}
            </Btn>
          ))}
          {result.mode !== 'empty' && result.evidence.length > 0 && (
            <Btn
              className="primary"
              tip="保存为待审核草稿"
              onClick={() =>
                edit({
                  title: seed.title || result.question.slice(0, 256),
                  body: result.answer,
                  refs: result.evidence.flatMap((e: Row) => e.refs).slice(0, 64),
                  links: seed.id
                    ? []
                    : result.evidence
                        .filter((e: Row) => e.kind === 'page')
                        .map((e: Row) => ({
                          target: e.id,
                          title: e.title,
                          type: '参考',
                          evidence: result.question,
                        })),
                })
              }
            >
              <Plus />
              存为草稿
            </Btn>
          )}
        </>
      )}
    </Modal>
  )
}
