import { useState } from 'react'
import {
  ChevronDown,
  Copy,
  Download,
  Layers,
  LockKeyhole,
  Search,
  Terminal,
  BookOpen,
  Network,
  MessageSquare,
  Check,
  ArrowUpRight,
} from 'lucide-react'
import { snapshot, type Collection } from './catalog'
import { Btn, Input, Menu } from './ui'
import { matches } from './Explore'
import type { Page } from './data'

export type Grant = Record<string, string[]>
const sessions = ['知识库方案讨论', '支付回调排查']
export const clients = ['DSH 会话', 'Claude Code', 'Codex', 'CLI']
const tools = [
  [Search, 'knowledge_search', '搜索授权范围内的知识页'],
  [BookOpen, 'knowledge_read', '查看正文与原始出处'],
  [Network, 'knowledge_neighbors', '查看一跳关联与关系方向'],
] as const

export default function Access({
  books,
  book,
  grants,
  grant,
  session,
  setSession,
  notify,
  go,
  client,
  setClient,
}: {
  books: Collection[]
  book: Collection
  grants: Grant
  grant: (g: Grant) => void
  session: number
  setSession: (s: number) => void
  notify: (s: string) => void
  go: (libraryId: string, p: Page) => void
  client: number
  setClient: (c: number) => void
}) {
  const [q, type] = useState('')
  const [mine, choose] = useState(!['personal', 'work'].includes(book.id))
  const [copied, mark] = useState('')
  const authorized = grants[sessions[session]] || []
  const pool = books.filter((b) => authorized.includes(b.id))
  const matched = pool.flatMap((b) => b.pages.filter((p) => matches(p, q)).map((p) => ({ b, p }))).slice(0, 4)
  const filename = 'dsh-' + book.id + '.json'
  const path = mine ? '"$HOME/Downloads/' + filename + '"' : '"$PWD/examples/' + book.id + '.json"'
  const local = 'node "$PWD/bin/knowledge.mjs" '
  const launch = local + 'mcp --snapshot ' + path
  const command =
    client === 4
      ? 'DSH_KNOWLEDGE_SNAPSHOT=' + path + ' dsh web --patch "$PWD/examples/knowledge.cordis.yml"'
      : client === 1
        ? 'claude mcp add --transport stdio --scope local knowledge-' + book.id + ' -- ' + launch
        : client === 2
          ? 'codex mcp add knowledge-' + book.id + ' -- ' + launch
          : local +
            'search "' +
            (book.id === 'personal' ? 'LLM Wiki' : book.id === 'work' ? '幂等' : '关键词') +
            '" --snapshot ' +
            path +
            ' --json'
  const data = snapshot(book)
  const save = () => {
    const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    if (file.size > 10 * 1024 * 1024) {
      notify('快照超出 10 MiB，请减少内容后再试')
      return
    }
    const a = document.createElement('a')
    a.download = filename
    a.href = URL.createObjectURL(file)
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 3000)
    choose(true)
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      mark(command)
      setTimeout(() => mark(''), 2200)
    } catch {
      const el = document.querySelector('.agent-command code')
      if (el) {
        const r = document.createRange()
        r.selectNodeContents(el)
        window.getSelection()?.removeAllRanges()
        window.getSelection()?.addRange(r)
      }
      notify('命令已选中，请按 ⌘ C 或 Ctrl C 复制')
    }
  }
  return (
    <div className="agent scroll">
      <div className="agent-content">
        <div className="agent-tabs">
          {clients.map((name, i) => (
            <Btn
              key={name}
              tip={'查看 ' + name + ' 接入方式'}
              aria-pressed={client === i || (client === 4 && i === 0)}
              onClick={() => setClient(i)}
            >
              {name}
            </Btn>
          ))}
        </div>
        {client === 0 ? (
          <section>
            <div className="agent-cap">
              <h2>
                会话可读范围 <span className="agent-label">授权演示</span>
              </h2>
              <Btn tip="查看 DSH 临时接入命令" onClick={() => setClient(4)}>
                <Terminal />
                临时接入
              </Btn>
            </div>
            <p className="hint">这里模拟单个会话的授权。切换左侧知识库不会更改权限。</p>
            <Menu
              className="agent-session"
              tip="切换模拟 DSH 会话"
              items={sessions.map((label, i) => ({
                label,
                selected: i === session,
                action: () => {
                  setSession(i)
                  type('')
                },
              }))}
            >
              <MessageSquare />
              {sessions[session]}
              <ChevronDown />
            </Menu>
            {books.map((b) => {
              const linked = authorized.includes(b.id)
              return (
                <div className="agent-row" key={b.id}>
                  <Layers />
                  <div>
                    <b>{b.name}</b>
                    <small>
                      {b.pages.length} 页 · {linked ? '允许读取' : '未授权'}
                    </small>
                  </div>
                  <Btn
                    className={'access-switch ' + (linked ? 'linked' : '')}
                    role="switch"
                    aria-checked={linked}
                    tip={(linked ? '撤销会话访问 ' : '允许会话读取 ') + b.name}
                    onClick={() => {
                      grant({
                        ...grants,
                        [sessions[session]]: linked
                          ? authorized.filter((id) => id !== b.id)
                          : [...authorized, b.id],
                      })
                    }}
                  >
                    <span />
                  </Btn>
                </div>
              )
            })}
            <div className="agent-cap">
              <h2>测试会话检索</h2>
              <span className="hint">{pool.length} 个库可读</span>
            </div>
            {pool.length ? (
              <>
                <div className="search-box">
                  <Search />
                  <Input
                    placeholder="输入关键词，检查会话能查到的内容"
                    aria-label="测试授权范围"
                    value={q}
                    onChange={(e) => type(e.target.value)}
                  />
                </div>
                {matched.map(({ b, p }) => (
                  <Btn
                    key={b.id + p.id}
                    className="agent-hit"
                    tip={'打开授权结果 ' + p.name}
                    onClick={() => go(b.id, p)}
                  >
                    <BookOpen />
                    <span>{p.name}</span>
                    <small>{b.name}</small>
                    <ArrowUpRight />
                  </Btn>
                ))}
                {!matched.length && <p className="hint">可读范围内没有匹配内容。</p>}
              </>
            ) : (
              <div className="agent-off">
                <LockKeyhole />
                选择上方知识库后，可以在这里测试检索范围。
              </div>
            )}
          </section>
        ) : (
          <section>
            <div className="agent-cap">
              <h2>{client === 4 ? 'DSH 临时接入' : client === 3 ? '命令行查询' : '本地 MCP 服务'}</h2>
              {client === 4 && (
                <Btn tip="返回会话授权演示" onClick={() => setClient(0)}>
                  返回授权演示
                </Btn>
              )}
              <span className="agent-label">只读</span>
            </div>
            <p className="hint">
              {
                [
                  '',
                  'Claude Code 在当前项目下启动 stdio 子进程，仅当前用户可见。',
                  'Codex 默认将本地 stdio 服务写入用户配置，可跨项目使用。',
                  '通过命令行查询单库快照，可以将 JSON 结果传给其他脚本。',
                  '随本次 DSH Web 启动加载，只读快照对该配置作用域内的会话可见。此方式不受单会话演示开关控制。',
                ][client]
              }
              {client !== 4 && '无需启动 DSH。'}
            </p>
            <div className="agent-row">
              <Layers />
              <div>
                <b>{book.name}</b>
                <small>
                  当前有 {book.pages.length} 页已发布 · {data.sources.length} 份引用资料
                </small>
              </div>
              <Btn
                className="primary"
                tip="导出当前知识库只读快照"
                disabled={!book.pages.length}
                onClick={save}
              >
                <Download />
                导出快照
              </Btn>
            </div>
            <p className="hint">
              导出包含已发布正文和引用资料的摘要，排除待审草稿、知识源配置与凭据。请核对内容后再交给其他
              Agent。
            </p>
            <div className="agent-cap">
              <h2>{client === 4 ? '临时启动' : client === 3 ? '运行查询' : '注册服务'}</h2>
              {['personal', 'work'].includes(book.id) && (
                <div className="mini-tabs">
                  {['内置示例', '已导出快照'].map((n, i) => (
                    <Btn
                      key={n}
                      tip={'使用' + n + '生成命令'}
                      aria-pressed={!!i === mine}
                      onClick={() => choose(!!i)}
                    >
                      {n}
                    </Btn>
                  ))}
                </div>
              )}
            </div>
            <p className="hint">
              在项目根目录执行，需先安装依赖。
              {mine
                ? '请先导出快照。命令默认使用下载目录，文件改名或移动后请调整路径。'
                : '使用 examples 中的初始快照，不包含界面内的修改。'}
            </p>
            <div className="agent-command">
              <div>
                <Terminal />
                macOS / Linux
                <Btn tip="复制终端命令" onClick={copy}>
                  {command === copied ? <Check /> : <Copy />}
                  {command === copied ? '已复制' : '复制'}
                </Btn>
              </div>
              <code>{command}</code>
            </div>
            {client !== 3 && (
              <p className="hint">
                服务只读取启动时指定的快照。更新文件后需重启 MCP 服务。撤销 DSH 授权不会删除已导出的文件。
              </p>
            )}
          </section>
        )}
        <div className="agent-cap">
          <h2>{client === 3 ? '只读命令' : '只读工具'}</h2>
        </div>
        <div className="agent-tools">
          {tools.map(([Icon, name, desc]) => (
            <div key={name}>
              <Icon />
              <code>{client === 4 ? 'mcp__kb__' + name : client === 3 ? name.slice(10) : name}</code>
              <span>{desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
