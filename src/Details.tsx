import {
  ArrowUpRight,
  ChevronRight,
  X,
  FileText,
  Globe,
  Star,
  FolderPen,
  Clock3,
  Link2,
  Files,
  FileSearch,
} from 'lucide-react'
import { age, pathText, unfiled } from './catalog'
import { Btn } from './ui'
import { colors, type Page, type Source, type Edge, otherEnd } from './data'
export function SourceRow({ source: s, open }: { source: Source; open: () => void }) {
  return (
    <Btn className="line source" tip={'核对资料「' + s.title + '」'} onClick={open}>
      {s.id === 'study' ? <FileSearch /> : s.url ? <Globe /> : <FileText />}
      <span>{s.title}</span>
      <ArrowUpRight className="end" />
    </Btn>
  )
}
export function Details({
  page: p,
  pages,
  sources,
  edges,
  go,
  openSource,
  tags,
  close,
  read,
  starred,
  star,
  organize,
  expanded = false,
}: {
  page: Page
  pages: Page[]
  sources: Source[]
  edges: Edge[]
  go: (p: Page) => void
  openSource: (s: Source) => void
  tags: (v: string) => void
  close: () => void
  read: () => void
  starred: boolean
  star: () => void
  organize?: () => void
  expanded?: boolean
}) {
  const related = edges.flatMap((e) => {
    const page = pages.find((other) => other.id === otherEnd(e, p.id))
    return page ? [{ page, relation: e[2] }] : []
  })
  const refs = sources.filter((s) => p.sources.includes(s.id))
  return (
    <div className={'details ' + (expanded ? 'expanded' : '')}>
      {!expanded && (
        <div className="detail-head">
          <span className="flex items-center gap-2">
            <FileText />
            知识页
          </span>
          {organize && (
            <Btn className="icon ml-auto" tip="整理分类与标签" onClick={organize}>
              <FolderPen />
            </Btn>
          )}
          <Btn className="icon" tip={starred ? '取消收藏' : '收藏知识页'} onClick={star}>
            <Star className={starred ? 'star' : ''} />
          </Btn>
          <Btn className="icon" tip="关闭知识页预览" onClick={close}>
            <X />
          </Btn>
        </div>
      )}
      <div className="detail-body scroll" key={p.id}>
        {!expanded && <h2>{p.name}</h2>}
        <div className="chips">
          {p.tags.map((t) => (
            <Btn key={t} className="chip" onClick={() => tags(t)} tip={'按标签「' + t + '」查看图谱'}>
              <span>#</span>
              {t}
            </Btn>
          ))}
        </div>
        <div className="article">{p.text}</div>
        {expanded && p.extra && <div className="article">{p.extra}</div>}
        {!expanded && (
          <Btn className="read-link" tip="阅读完整知识页与所有关联" onClick={read}>
            查看完整页面 <ArrowUpRight />
          </Btn>
        )}
        <section className="relations">
          <h3>
            <Link2 />
            关联页面<span>{related.length}</span>
          </h3>
          {related.slice(0, expanded ? undefined : 5).map(({ page, relation }) => (
            <Btn
              key={page.id}
              tip={'查看「' + page.name + '」 · ' + relation}
              className="line"
              onClick={() => go(page)}
            >
              <i className="key-dot" style={{ background: colors[page.group] }} />
              <span>{page.name}</span>
              <small>{relation}</small>
              <ChevronRight className="end" />
            </Btn>
          ))}
          {!related.length && <p className="hint">还没有关联页面</p>}
          {!expanded && related.length > 5 && (
            <Btn className="more-link" tip="展开全部关联和正文" onClick={read}>
              查看全部 {related.length} 个关联 <ChevronRight />
            </Btn>
          )}
        </section>
        <section className="sources">
          <h3>
            <Files />
            引用来源<span>{refs.length}</span>
          </h3>
          {refs.map((s) => (
            <SourceRow key={s.id} source={s} open={() => openSource(s)} />
          ))}
          {!refs.length && <p className="hint">暂无原始资料</p>}
        </section>
        <div className="last">
          <Clock3 />
          {age(p)}更新
          <span>·</span>
          {pathText(p.folder || unfiled)}
        </div>
      </div>
    </div>
  )
}
