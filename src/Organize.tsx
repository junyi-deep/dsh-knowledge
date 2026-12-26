import { useState } from 'react'
import { ChevronDown, ChevronRight, Folder, FolderOpen, Inbox, X, Plus, Trash2, Check } from 'lucide-react'
import { Btn, Input, Modal, Menu } from './ui'
import { toggle, matches, filterPages } from './Explore'
import { inFolder, day, unfiled, parent, pathText, lastName, type Collection, type Rule } from './catalog'
import { type Page, edgeKind } from './data'

export function FolderTree({
  book,
  folder,
  choose,
  expanded,
  expand,
  path = '',
}: {
  book: Collection
  folder: string
  choose: (path: string) => void
  expanded: string[]
  expand: (path: string) => void
  path?: string
}) {
  return (
    <>
      {book.folders
        .filter((f) => parent(f) === path)
        .map((f) => {
          const branch = book.folders.some((other) => parent(other) === f),
            open = expanded.includes(f)
          const Icon = f === unfiled ? Inbox : open && branch ? FolderOpen : Folder
          const depth = f.split('/').length - 1
          return (
            <div key={f}>
              <div
                className={'folder-row' + (folder === f ? ' selected' : '')}
                style={{ paddingLeft: Math.min(depth, 4) * 16 }}
              >
                {branch ? (
                  <Btn
                    className="icon tree-toggle"
                    tip={(open ? '收起目录 ' : '展开目录 ') + pathText(f)}
                    aria-expanded={open}
                    onClick={() => expand(f)}
                  >
                    <ChevronRight />
                  </Btn>
                ) : (
                  <span className="tree-blank" />
                )}
                <Btn
                  className="nav folder"
                  tip={'查看分类 ' + pathText(f)}
                  aria-current={folder === f ? 'page' : undefined}
                  onClick={() => choose(f)}
                >
                  <Icon />
                  <span>{lastName(f)}</span>
                  <small>{book.pages.filter((p) => inFolder(p, f)).length}</small>
                </Btn>
              </div>
              {branch && open && <FolderTree {...{ book, folder, choose, expanded, expand, path: f }} />}
            </div>
          )
        })}
    </>
  )
}
type Close = { close: () => void }
function Pick({
  value,
  options,
  tip,
  set,
}: {
  value: string
  options: [string, string][]
  tip: string
  set: (v: string) => void
}) {
  const label = options.find(([id]) => id === value)?.[1]
  return (
    <Menu
      tip={tip + ' · ' + label}
      className="org-pick"
      items={options.map(([id, label]) => ({ label, selected: id === value, action: () => set(id) }))}
    >
      <span>{label}</span>
      <ChevronDown />
    </Menu>
  )
}
function Folders({
  book,
  value,
  set,
  asParent = false,
  all = false,
}: {
  book: Collection
  value: string
  set: (x: string) => void
  asParent?: boolean
  all?: boolean
}) {
  const options: [string, string][] = book.folders
    .filter((f) => !asParent || f !== unfiled)
    .map((f) => [f, pathText(f)])
  if (asParent || all) options.unshift(['', asParent ? '根目录' : '全部分类'])
  return <Pick tip={asParent ? '选择上级目录' : '选择分类目录'} options={options} value={value} set={set} />
}

export function NameEditor({
  book,
  folder,
  names,
  create,
  close,
}: { book: Collection; folder?: string; names: string[]; create: (s: string) => void } & Close) {
  const isFolder = folder !== undefined
  const [name, set] = useState('')
  const [root, move] = useState((isFolder && folder !== unfiled && folder) || '')
  const kind = isFolder ? '分类目录' : '知识库',
    full = (root ? root + '/' : '') + name.trim()
  const error = names.includes(full) ? '此名称已存在' : name.includes('/') ? '名称不能含有 /' : ''
  const submit = () => {
    if (name.trim() && !error) create(full)
  }
  return (
    <Modal
      title={'新建' + kind}
      description={
        isFolder
          ? '目录只整理知识页，不移动原始文件。'
          : '每个库有自己的内容、知识源和授权范围。新库默认不对会话开放。'
      }
      close={close}
      className="organize-modal"
    >
      {isFolder && (
        <div className="org-line">
          <span>上级目录</span>
          <Folders book={book} value={root} set={move} asParent />
        </div>
      )}
      <Input
        aria-label={kind + '名称'}
        autoFocus
        placeholder={kind + '名称'}
        maxLength={32}
        value={name}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
        }}
      />
      {error && <p className="error">{error}</p>}
      <footer>
        <Btn tip="取消创建" onClick={close}>
          取消
        </Btn>
        <Btn className="primary" tip={'创建' + kind} disabled={!!error || !name.trim()} onClick={submit}>
          创建
        </Btn>
      </footer>
    </Modal>
  )
}

export function FileEditor({
  book,
  page,
  save,
  close,
}: { book: Collection; page: Page; save: (p: Page) => void } & Close) {
  const [folder, move] = useState(page.folder || unfiled)
  const [tags, change] = useState(page.tags)
  const [q, type] = useState('')
  const options = [...new Set(book.pages.flatMap((p) => p.tags))].filter(
    (t) => !tags.includes(t) && t.toLowerCase().includes(q.trim().toLowerCase()),
  )
  const pick = (t: string) => {
    change(toggle(tags, t))
    type('')
  }
  const t = q.trim().replace(/^#/, '').trim()
  const pending = [...new Set([...tags, ...(t ? [t] : [])])]
  return (
    <Modal title="整理知识页" description={page.name} close={close} className="organize-modal">
      <div className="org-line">
        <span>分类目录</span>
        <Folders book={book} value={folder} set={move} />
      </div>
      <b>标签</b>
      <div className="chips">
        {tags.map((tag) => (
          <Btn key={tag} className="chip" tip={'删除页面标签 ' + tag} onClick={() => pick(tag)}>
            # {tag}
            <X />
          </Btn>
        ))}
        {!tags.length && <span className="hint">暂无标签</span>}
      </div>
      <div className="search-box">
        <Input
          aria-label="查找或新建标签"
          value={q}
          onChange={(e) => type(e.target.value)}
          maxLength={24}
          placeholder="搜索或输入新标签，按回车添加"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && t && !tags.includes(t) && !e.nativeEvent.isComposing) pick(t)
          }}
        />
        <Btn className="icon" disabled={!t || tags.includes(t)} tip="添加此标签" onClick={() => pick(t)}>
          <Plus />
        </Btn>
      </div>
      <div className="chips">
        {options.slice(0, 10).map((tag) => (
          <Btn className="chip" tip={'为页面添加标签 ' + tag} key={tag} onClick={() => pick(tag)}>
            # {tag}
          </Btn>
        ))}
      </div>
      <footer>
        <Btn tip="取消整理" onClick={close}>
          取消
        </Btn>
        <Btn
          className="primary"
          tip="保存分类与标签"
          onClick={() => save({ ...page, folder, tags: pending })}
        >
          保存
        </Btn>
      </footer>
    </Modal>
  )
}

const kinds: [Rule['kind'], string][] = [
  ['any', '所有知识页'],
  ['recent', '近 7 天更新'],
  ['stars', '已收藏'],
  ['multiple', '引用至少两份资料'],
  ['untagged', '没有标签'],
]
export function resolveRule(book: Collection, r: Rule) {
  const qualified = book.pages.filter(
    (p) =>
      inFolder(p, r.folder) &&
      (r.topic < 0 || r.topic === p.group) &&
      (!r.term || matches(p, r.term)) &&
      (r.kind === 'any' ||
        (r.kind === 'stars' && book.stars.includes(p.id)) ||
        (r.kind === 'recent' && (p.modified ?? 0) > Date.now() - 7 * day) ||
        (r.kind === 'multiple' && p.sources.length >= 2) ||
        (r.kind === 'untagged' && !p.tags.length)),
  )
  const result = filterPages(qualified, book.edges, r.filter)
  return r.kind === 'recent' ? result.sort((a, b) => (b.modified || 0) - (a.modified || 0)) : result
}
export function ruleText(book: Collection, r: Rule) {
  return [
    kinds.find(([v]) => v === r.kind)?.[1],
    pathText(r.folder),
    r.topic >= 0 ? book.topics[r.topic] : '',
    r.term,
    r.filter.tags.map((t) => '#' + t).join(r.filter.all ? ' 且 ' : ' 或 '),
    r.filter.edge,
  ]
    .filter(Boolean)
    .join(' · ')
}
export function RuleEditor({
  book,
  initial,
  save,
  drop,
  close,
}: { book: Collection; initial: Rule; save: (rule: Rule) => void; drop: () => void } & Close) {
  const [r, update] = useState(initial),
    [q, type] = useState(''),
    [ask, confirm] = useState(false)
  const change = (patch: Partial<Rule>) => update({ ...r, ...patch })
  const tag = (t: string) => change({ filter: { ...r.filter, tags: toggle(r.filter.tags, t) } })
  const options = [...new Set(book.pages.flatMap((p) => p.tags))].filter(
    (t) => !r.filter.tags.includes(t) && t.toLowerCase().includes(q.trim().toLowerCase()),
  )
  const duplicate = book.rules.some((o) => o.id !== r.id && o.name === r.name.trim())
  if (ask)
    return (
      <Modal
        title="删除智能集合？"
        description={'只删除「' + initial.name + '」的筛选规则，所有知识页都会保留。'}
        close={() => confirm(false)}
      >
        <footer>
          <Btn tip="保留集合" onClick={() => confirm(false)}>
            取消
          </Btn>
          <Btn className="primary" tip="确认删除集合" onClick={drop}>
            删除
          </Btn>
        </footer>
      </Modal>
    )
  return (
    <Modal
      title={initial.id ? '编辑智能集合' : '新建智能集合'}
      close={close}
      className="organize-modal"
      description="保存筛选规则，知识页变化时自动更新集合。"
    >
      <Input
        autoFocus
        aria-label="集合名称"
        value={r.name}
        maxLength={28}
        placeholder="集合名称"
        onChange={(e) => change({ name: e.target.value })}
      />
      {duplicate && <span className="error">已经有同名集合</span>}
      <div className="org-line">
        <span>分类范围</span>
        <Folders book={book} value={r.folder} set={(folder) => change({ folder })} all />
      </div>
      <div className="org-line">
        <span>条件</span>
        <Pick
          tip="选择集合条件"
          value={r.kind}
          options={kinds}
          set={(v) => change({ kind: v as Rule['kind'] })}
        />
      </div>
      <div className="org-line">
        <span>关键词</span>
        <Input
          aria-label="集合关键词"
          placeholder="标题或正文（可选）"
          value={r.term}
          onChange={(e) => change({ term: e.target.value })}
        />
      </div>
      <div className="org-line">
        <span>关系</span>
        <Pick
          tip="选择关联方式"
          value={r.filter.edge}
          options={['', ...new Set(book.edges.map((e) => edgeKind(e[2])))].map((edge) => [
            edge,
            edge || '不限',
          ])}
          set={(edge) => change({ filter: { ...r.filter, edge } })}
        />
      </div>
      {r.topic >= 0 && (
        <div className="org-line">
          <span>图谱主题</span>
          <Btn className="chip" tip="移除主题条件" onClick={() => change({ topic: -1 })}>
            {book.topics[r.topic]}
            <X />
          </Btn>
        </div>
      )}
      <div className="org-line">
        <span>标签</span>
        <div className="mini-tabs">
          {['任一满足', '全部满足'].map((s, i) => (
            <Btn
              key={s}
              aria-pressed={r.filter.all === !!i}
              tip={'集合标签' + s}
              onClick={() => change({ filter: { ...r.filter, all: !!i } })}
            >
              {s}
            </Btn>
          ))}
        </div>
      </div>
      <div className="search-box">
        <Input
          aria-label="搜索集合标签"
          value={q}
          placeholder="查找标签"
          onChange={(e) => type(e.target.value)}
        />
      </div>
      <div className="chips rule-tags scroll">
        {[...r.filter.tags, ...options.slice(0, 12)].map((t) => (
          <Btn
            className="chip"
            tip={(r.filter.tags.includes(t) ? '取消集合标签 ' : '添加集合标签 ') + t}
            aria-pressed={r.filter.tags.includes(t)}
            key={t}
            onClick={() => tag(t)}
          >
            {r.filter.tags.includes(t) ? <Check /> : '#'} {t}
          </Btn>
        ))}
      </div>
      <footer>
        {initial.id && (
          <Btn tip="删除此智能集合" className="icon" onClick={() => confirm(true)}>
            <Trash2 />
          </Btn>
        )}
        <span className="hint">匹配 {resolveRule(book, r).length} 页</span>
        <Btn
          className="primary"
          tip="保存智能集合"
          disabled={!r.name.trim() || duplicate}
          onClick={() =>
            save({ ...r, id: r.id || crypto.randomUUID(), name: r.name.trim(), term: r.term.trim() })
          }
        >
          保存
        </Btn>
      </footer>
    </Modal>
  )
}
