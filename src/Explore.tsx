import { useState } from 'react'
import { Check, Pin, Search, X, ArrowUpRight, ArrowRight } from 'lucide-react'
import { Btn, Modal, Input, Textarea } from './ui'
import { pathText, unfiled } from './catalog'
import { aliases, colors, edgeKind, type Edge, type Page, type Source, type Draft } from './data'
import { SourceRow } from './Details'
export type Filter = { tags: string[]; all: boolean; edge: string }
export const empty: Filter = { tags: [], all: false, edge: '' }
const norm = (s: string) => s.trim().toLowerCase()
const has = (s: string, q: string) => norm(s).includes(norm(q))
function matchTag(t: string, q: string) {
  return [t, ...(Object.hasOwn(aliases, t) ? aliases[t] : [])].some((v) => has(v, q))
}
export function matches(p: Page, q: string) {
  return (
    has(p.name + ' ' + p.text + ' ' + (p.extra || ''), q) ||
    p.tags.some((t) => matchTag(t, q.replace(/^#/, '')))
  )
}
export function toggle<T>(items: T[], item: T) {
  return items.includes(item) ? items.filter((i) => i !== item) : [...items, item]
}
export function tagMatch(p: Page, f: Filter) {
  return (
    !f.tags.length ||
    (f.all ? f.tags.every((t) => p.tags.includes(t)) : f.tags.some((t) => p.tags.includes(t)))
  )
}
export function filterPages(pool: Page[], edges: Edge[], filter: Filter) {
  const list = pool.filter((p) => tagMatch(p, filter))
  if (!filter.edge) return list
  const ids = new Set(list.map((p) => p.id))
  const eligible = new Set(
    edges
      .filter(([a, b, e]) => edgeKind(e) === filter.edge && ids.has(a) && ids.has(b))
      .flatMap(([a, b]) => [a, b]),
  )
  return list.filter((p) => eligible.has(p.id))
}
type Close = { close: () => void }
export function TagPicker({
  pages,
  filter,
  pins,
  whole = false,
  pin,
  edges,
  save,
  close,
}: Close & {
  pages: Page[]
  filter: Filter
  pins: string[]
  whole?: boolean
  pin: (t: string) => void
  edges: Edge[]
  save: (f: Filter) => void
}) {
  const [f, set] = useState(filter),
    [q, search] = useState('')
  const pool = [...new Set([...f.tags, ...pages.flatMap((p) => p.tags)])]
  const count = (t: string) => pages.filter((p) => p.tags.includes(t)).length
  const shown = pool
    .filter((t) => matchTag(t, q.replace(/^#/, '')))
    .sort(
      (a, b) =>
        Number(pins.includes(b)) - Number(pins.includes(a)) ||
        count(b) - count(a) ||
        a.localeCompare(b, 'zh'),
    )
  const pick = (t: string) => set({ ...f, tags: toggle(f.tags, t) })
  return (
    <Modal
      title={whole ? '全部标签' : '筛选知识'}
      close={close}
      className="tag-picker"
      description={
        whole
          ? '跨当前库全部目录筛选，侧栏显示最近固定的 5 个标签。'
          : '在当前范围内按标签或关系筛选，支持别名搜索。'
      }
    >
      <div className="search-box">
        <Search />
        <Input
          placeholder="搜索标签，如「大语言模型」"
          aria-label="搜索标签"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div className="flex items-center justify-between">
        <b>标签 · {shown.length}</b>
        <div className="mini-tabs">
          {['任一满足', '全部满足'].map((v, i) => (
            <Btn
              key={v}
              aria-pressed={!!i === f.all}
              tip={'标签匹配方式设为' + v}
              onClick={() => set({ ...f, all: !!i })}
            >
              {v}
            </Btn>
          ))}
        </div>
      </div>
      {f.tags.length > 0 && (
        <div className="chips selected">
          {f.tags.map((t) => (
            <Btn className="chip" key={t} tip={'移除标签 ' + t} onClick={() => pick(t)}>
              {t}
              <X />
            </Btn>
          ))}
        </div>
      )}
      <div className="tag-grid scroll" key={q}>
        {shown.map((t) => (
          <div className="tag" key={t}>
            <Btn
              className="tag-label"
              tip={(f.tags.includes(t) ? '取消选择 ' : '选择标签 ') + t}
              aria-pressed={f.tags.includes(t)}
              onClick={() => pick(t)}
            >
              <span className="checkbox">{f.tags.includes(t) && <Check />}</span>
              {t}
              {q && !has(t, q) && <span className="alias">{aliases[t]?.find((a) => has(a, q))}</span>}
              <small>{count(t)}</small>
            </Btn>
            <Btn
              className={'icon ' + (pins.includes(t) ? 'pinned' : 'pin')}
              tip={(pins.includes(t) ? '取消固定 ' : '固定到常用标签 ') + t}
              onClick={() => pin(t)}
            >
              <Pin />
            </Btn>
          </div>
        ))}
        {!shown.length && <p className="hint">没有匹配的标签</p>}
      </div>
      <div className="chips types">
        <b>关系类型</b>
        {['', ...new Set(edges.map((e) => edgeKind(e[2])))].map((edge) => (
          <Btn
            key={edge}
            className="chip"
            aria-pressed={edge === f.edge}
            tip={edge ? '只看「' + edge + '」关系' : '显示全部关系'}
            onClick={() => set({ ...f, edge })}
          >
            {edge || '全部'}
          </Btn>
        ))}
      </div>
      <footer>
        <Btn
          tip="清空条件"
          onClick={() => {
            set(empty)
            search('')
          }}
        >
          清空条件
        </Btn>
        <Btn className="primary" tip="应用筛选条件" onClick={() => save(f)}>
          应用筛选 · {filterPages(pages, edges, f).length} 页
        </Btn>
      </footer>
    </Modal>
  )
}
export function Finder({
  pages,
  sources,
  go,
  openSource,
  close,
}: Close & { pages: Page[]; sources: Source[]; go: (p: Page) => void; openSource: (s: Source) => void }) {
  const [q, search] = useState('')
  const results = pages
    .filter((p) => matches(p, q))
    .sort((a, b) => Number(has(b.name, q)) - Number(has(a.name, q)))
  const refs = sources.filter((s) => has(s.title + ' ' + s.desc, q))
  return (
    <Modal title="搜索知识" close={close} description="搜索当前知识库的知识页、标签和原始资料。">
      <div
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          const nodes = [...e.currentTarget.querySelectorAll<HTMLElement>('input,button')]
          const index = nodes.indexOf(e.target as HTMLElement)
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            nodes[(index + (e.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length]?.focus()
          }
          if (e.key === 'Enter' && index === 0) nodes[1]?.click()
        }}
      >
        <div className="search-box">
          <Search />
          <Input
            aria-label="搜索知识"
            value={q}
            onChange={(e) => search(e.target.value)}
            placeholder="搜索标题、正文、标签或资料"
          />
        </div>
        <div className="results scroll">
          <h3>知识页 · {results.length}</h3>
          {results.slice(0, 12).map((p) => (
            <Btn className="line" key={p.id} tip={'定位到 ' + p.name} onClick={() => go(p)}>
              <i className="key-dot" style={{ background: colors[p.group] }} />
              {p.name}
              <small>{pathText(p.folder || unfiled)}</small>
              <ArrowUpRight />
            </Btn>
          ))}
          {refs.length > 0 && <h3>原始资料 · {refs.length}</h3>}
          {refs.map((s) => (
            <SourceRow key={s.id} source={s} open={() => openSource(s)} />
          ))}
          {!results.length && !refs.length && <p className="hint">没有找到结果，试试更短的关键词。</p>}
        </div>
      </div>
    </Modal>
  )
}
export function Importer({
  folder,
  folders,
  defaults,
  close,
  add,
}: Close & { folder: string; folders: string[]; defaults: Page[]; add: (s: Source, d: Draft) => void }) {
  const [name, title] = useState(''),
    [text, body] = useState(''),
    [g, set] = useState(folder || unfiled),
    [error, warn] = useState('')
  function submit() {
    if (!name.trim() || !text.trim()) {
      warn('请填写标题和资料正文。')
      return
    }
    const id = crypto.randomUUID()
    add(
      { id, title: name.trim(), desc: text.trim(), location: '临时文本 · 本次预览' },
      {
        id,
        group: defaults.find((p) => p.folder === g)?.group ?? 0,
        folder: g,
        name: name.trim(),
        body: text.trim().slice(0, 300),
        reason: '从资料摘录前 300 字',
        sources: [id],
      },
    )
  }
  return (
    <Modal
      title="添加资料"
      close={close}
      description="原型只在当前页面内保存文本，刷新即清空。可粘贴正文或选择 Markdown、TXT 文件。"
    >
      <div className="chips folder-choices scroll">
        {folders.map((label) => (
          <Btn
            key={label}
            className="chip"
            tip={'存到' + pathText(label)}
            aria-pressed={g === label}
            onClick={() => set(label)}
          >
            {pathText(label)}
          </Btn>
        ))}
      </div>
      <Input
        placeholder="资料标题"
        aria-label="资料标题"
        maxLength={72}
        value={name}
        onChange={(e) => title(e.target.value)}
      />
      <Textarea
        rows={6}
        aria-label="资料正文"
        maxLength={100000}
        placeholder="粘贴一段想要整理的内容…"
        value={text}
        onChange={(e) => body(e.target.value)}
      />
      <Input
        className="upload"
        type="file"
        accept=".md,.txt,.markdown"
        aria-label="选择文本文件"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          if (file.size > 100000 || !file.name.match(/\.(md|markdown|txt)$/i)) {
            warn('请选择 100 KB 以内的 Markdown 或 TXT 文件。')
            return
          }
          try {
            body(await file.text())
            title(file.name)
            warn('')
          } catch {
            warn('读取失败，请粘贴正文。')
          }
        }}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <footer>
        <span className="hint">截取前 300 字生成待审核摘录</span>
        <Btn className="primary" tip="生成资料摘录并进入待审核" onClick={submit}>
          预览摘录 <ArrowRight />
        </Btn>
      </footer>
    </Modal>
  )
}
export function Review({
  draft,
  pages,
  sources,
  keep,
  accept,
  openSource,
}: {
  draft: Draft
  keep: (d: Draft) => void
  pages: Page[]
  sources: Source[]
  accept: (d: Draft) => void
  openSource: (s: Source) => void
}) {
  const [title, rename] = useState(draft.name),
    [body, edit] = useState(draft.body)
  const old = pages.find((p) => p.id === draft.target)
  const close = () => keep({ ...draft, name: title.trim() || draft.name, body })
  return (
    <Modal
      title={old ? '审核页面更新' : '审核新知识页'}
      close={close}
      description={pathText(old?.folder || draft.folder || unfiled) + ' · ' + draft.reason}
    >
      {old ? (
        <>
          <b>{old.name} · 现有摘要</b>
          <p className="quote">{old.text}</p>
        </>
      ) : (
        <Input
          aria-label="知识页标题"
          value={title}
          maxLength={72}
          onChange={(e) => rename(e.target.value)}
        />
      )}
      <b>{old ? '建议追加的内容' : '草稿内容'}</b>
      <Textarea aria-label="修改草稿" rows={5} value={body} onChange={(e) => edit(e.target.value)} />
      <div>
        <h3>核对依据</h3>
        {sources
          .filter((s) => draft.sources.includes(s.id))
          .map((s) => (
            <SourceRow key={s.id} open={() => openSource(s)} source={s} />
          ))}
      </div>
      <footer>
        <Btn tip="稍后审核" onClick={close}>
          稍后处理
        </Btn>
        <Btn
          className="primary"
          tip="采纳到当前演示知识库"
          disabled={!title.trim() || !body.trim()}
          onClick={() => accept({ ...draft, name: title.trim(), body: body.trim() })}
        >
          采纳变更
        </Btn>
      </footer>
    </Modal>
  )
}
