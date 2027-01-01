import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Library, ChevronDown, Tags, Download, FileText, RefreshCw } from 'lucide-react'
import { Btn, Menu } from './ui'
import { ensureTips } from './tooltip.js'
import { ConversationGrant } from './client/ConversationGrant'
import { SessionScope, entries, useScope } from './client/session'
import { TagEditor, AnalyzeTags } from './client/Tags'
import { Filter, type Call, type Row } from './client/common'
import { seed, snapshot } from './catalog'
import { presets, normalized, suggest } from './shared/tag-suggestions'

ensureTips()
// The offline catalog has documents and sources, but no code projects or file uploads.
const choices = seed.flatMap((book) => {
  const library = { libraryId: book.id, libraryName: book.name, revision: 'v1', code: true }
  return [
    { ...library, kind: 'library', id: book.id, name: book.name },
    ...[...new Set(book.documents.map((d) => d.source))].map((name) => ({
      ...library,
      kind: 'source',
      id: book.id + '-' + name,
      name,
    })),
    ...book.documents.map(({ id, name, source, revision }) => ({
      ...library,
      kind: 'doc',
      id,
      name,
      source,
      sourceId: book.id + '-' + source,
      revision,
      code: false,
    })),
  ]
})
const key = (row: Row) => JSON.stringify([row.libraryId, row.kind, row.id])
// The offline picker reads back each selection immediately, before React re-renders.
function demoSession() {
  let picks: Row[] = []
  let strict = false
  let version = 0
  const call: Call = async (op, input = {}) => {
    const matches = (text: string) => normalized(text).includes(normalized(input.query || ''))
    const sources = (id: string) => choices.filter((c) => c.kind === 'source' && c.libraryId === id)
    if (op === 'grant.choices' && input.kind === 'tree') {
      const items: Row[] = []
      for (const library of choices.filter((c) => c.kind === 'library')) {
        const children = sources(library.id).filter((c) => matches(c.name) || matches(library.name))
        if (!children.length && !matches(library.name)) continue
        items.push({ ...library, matches: children.length })
        if (input.query ? !input.collapsed.includes(library.id) : input.expanded.includes(library.id))
          items.push(...children)
      }
      return { items, total: items.length }
    }
    if (op === 'grant.choices') {
      const items = choices.filter(
        (choice) => choice.kind === input.kind && (matches(choice.name) || matches(choice.libraryName)),
      )
      return { items, total: items.length }
    }
    if (op === 'grant.session' || op === 'grant.summary') {
      const grants = seed.flatMap(({ id: libraryId, name }) => {
        const picked = picks.filter((p) => p.libraryId === libraryId)
        return picked.length ? [{ libraryId, name, picked, raw: {}, focus: picked.some((p) => p.focus) }] : []
      })
      const count = choices.filter(
        (d) =>
          'sourceId' in d &&
          picks.some(
            (p) =>
              p.libraryId === d.libraryId &&
              (!strict || p.focus) &&
              (p.kind === 'library' || (p.kind === 'source' ? p.id === d.sourceId : p.id === d.id)),
          ),
      ).length
      return {
        grants,
        strict,
        count,
        libraries: seed,
        version,
        tools: count ? ['knowledge_search', 'knowledge_read'] : [],
      }
    }
    if (op === 'grant.pick') {
      const next = new Map((input.clear ? [] : picks).map((p) => [key(p), p]))
      const bulk = input.bulk
      const groups = bulk
        ? [
            {
              libraryId: bulk.libraryId,
              changes: sources(bulk.libraryId)
                .filter(
                  (c) =>
                    !bulk.query ||
                    normalized(c.name).includes(normalized(bulk.query)) ||
                    normalized(c.libraryName).includes(normalized(bulk.query)),
                )
                .map((item) => ({
                  item,
                  add: bulk.add,
                  focus: true,
                  action: bulk.exclude ? 'exclude' : 'choose',
                })),
            },
          ]
        : input.groups
      for (const { libraryId, changes } of groups || []) {
        const parent = picks.find((p) => p.libraryId === libraryId && p.kind === 'library')
        if (parent && changes.some((c: Row) => c.action === 'exclude')) {
          next.delete(key(parent))
          for (const child of sources(libraryId)) {
            if (next.has(key(child)) || changes.some((c: Row) => c.item.id === child.id)) continue
            next.set(key(child), { ...child, added: true, code: parent.code, focus: parent.focus })
          }
          continue
        }
        for (const { item, add, focus } of changes) {
          const id = key({ ...item, libraryId })
          const choice = choices.find((c) => key(c) === id)
          if (!choice) throw Error('请重新选择示例资料')
          if (add) next.set(id, { ...choice, added: true, code: item.code, focus })
          else next.delete(id)
        }
      }
      picks = [...next.values()]
      strict = input.clear ? false : (input.strict ?? strict)
      return { version: ++version }
    }
    throw Error('示例不支持此操作')
  }
  return new SessionScope(call, 'demo')
}

type Doc = (typeof seed)[number]['documents'][number]
function Demo() {
  const anchor = useRef<HTMLButtonElement>(null)
  const [books, setBooks] = useState(seed)
  const [active, choose] = useState(books[0].id)
  const [query, search] = useState('')
  const [label, filter] = useState('')
  const [dialog, open] = useState('')
  const [session] = useState(demoSession)
  const picks = entries(useScope(session).snapshot)
  const [id, read] = useState('')
  const [status, notify] = useState('')
  const book = books.find((b) => b.id === active)!
  const docs = book.documents
  const tags = [...new Set(docs.flatMap((d) => d.tags))]
  const items = docs.filter(
    (d) =>
      (!label || d.tags.includes(label)) &&
      normalized([d.name, d.source, ...d.tags, d.text].join(' ')).includes(normalized(query)),
  )
  const doc = items.find((d) => d.id === id) || items[0]
  const close = () => open('')
  function update(edit: (doc: Doc) => Doc) {
    setBooks(books.map((b) => (b.id === active ? { ...b, documents: b.documents.map(edit) } : b)))
  }
  const call: Call = async (op, input = {}) => {
    const matches = (text: string) => normalized(text).includes(normalized(input.query || ''))
    if (op === 'tag.list') return { presets, items: tags.filter(matches).map((label) => ({ label })) }
    if (op === 'tag.analyze') {
      const dictionary = new Map(tags.map((t) => [normalized(t), t]))
      const rows = docs
        .filter((d) => (!input.docIds || input.docIds.includes(d.id)) && matches(d.name))
        .map((d) => ({ ...d, title: d.name, suggestions: suggest(d.name, d.text, d.tags, dictionary) }))
      return { items: rows, total: rows.length, presets }
    }
    if (op === 'tag.apply') {
      update((d) => {
        const selected = input.items.find((r: Row) => r.id === d.id)
        return selected
          ? { ...d, tags: [...new Set<string>([...d.tags, ...selected.tags])], version: d.version + 1 }
          : d
      })
      return { updated: input.items.length }
    }
    throw Error('示例不支持此操作')
  }
  function download() {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(snapshot(book), null, 2) + '\n'], { type: 'application/json' }),
    )
    a.download = 'dsh-' + book.id + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <div className="demo">
      <header>
        <Menu
          tip="切换知识库"
          items={books.map((b) => ({
            label: b.name,
            selected: b.id === active,
            action: () => {
              choose(b.id)
              search('')
              filter('')
              notify('')
            },
          }))}
        >
          <Library />
          {book.name}
          <ChevronDown />
        </Menu>
        <div className="ml-auto" />
        <Btn tip="导出当前示例库的离线快照" className="icon" onClick={download}>
          <Download />
        </Btn>
        <Btn
          ref={anchor}
          className="primary"
          tip="配置会话知识库"
          onClick={() => open(dialog === 'grant' ? '' : 'grant')}
        >
          会话知识库{picks.length ? ' · ' + picks.length : ''}
        </Btn>
      </header>
      <div className="demo-work">
        <section aria-label="资料列表">
          <div className="demo-tools">
            <Filter hint="搜索资料" query={query} set={search} />
            <Menu
              tip="按标签筛选"
              align="end"
              items={['全部标签', ...tags].map((t, i) => ({
                label: t,
                selected: i ? label === t : !label,
                action: () => filter(i ? t : ''),
              }))}
            >
              <Tags />
              {label || '标签'}
            </Menu>
          </div>
          <div className="demo-tools">
            <strong>{items.length} 份资料</strong>
            <Btn className="ml-auto" tip="同步分析标签" onClick={() => open('analysis')}>
              <RefreshCw />
              同步分析
            </Btn>
          </div>
          <div className="demo-list scroll">
            {items.map((d) => (
              <Btn
                className="demo-doc"
                key={d.id}
                tip={'阅读 ' + d.name}
                aria-current={doc === d ? 'true' : undefined}
                onClick={() => read(d.id)}
              >
                <FileText />
                <span>
                  {d.name}
                  <small>
                    {d.source} · {d.location}
                  </small>
                </span>
              </Btn>
            ))}
            {!doc && <p role="status">没有匹配的资料</p>}
          </div>
        </section>
        <article className="scroll">
          {doc ? (
            <>
              <div className="demo-tools">
                <small>
                  {doc.source} · {doc.location}
                </small>
                <Btn className="ml-auto" tip="编辑标签和摘要" onClick={() => open('tags')}>
                  <Tags />
                  标签和摘要
                </Btn>
              </div>
              <h1>{doc.name}</h1>
              <small>{doc.tags.map((t) => '#' + t).join('　')}</small>
              {doc.summary && <blockquote>{doc.summary}</blockquote>}
              <p>{doc.text}</p>
            </>
          ) : (
            <Btn
              tip="清除筛选条件"
              onClick={() => {
                search('')
                filter('')
              }}
            >
              显示全部资料
            </Btn>
          )}
        </article>
      </div>
      <footer>
        <span>离线示例 · 刷新后重置</span>
        <span role="status">{status}</span>
      </footer>
      {dialog === 'grant' && <ConversationGrant session={session} close={close} anchor={anchor} />}
      {dialog === 'analysis' && <AnalyzeTags call={call} close={close} notify={notify} refresh={() => {}} />}
      {dialog === 'tags' && doc && (
        <TagEditor
          call={call}
          close={close}
          data={{ ...doc, userTags: doc.tags, upstreamTags: [], status: 'available' }}
          save={async (change) => {
            update((d) => (d === doc ? { ...d, ...change, version: d.version + 1 } : d))
            if (label && !change.tags.includes(label)) filter('')
            close()
            notify('已保存标签和摘要')
          }}
        />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Demo />)
