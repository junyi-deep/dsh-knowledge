import { useState } from 'react'
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Clock3,
  FileCode2,
  Files,
  FolderOpen,
  GitBranch,
  History,
  LockKeyhole,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
} from 'lucide-react'
import { Btn, Input, Menu, Modal } from './ui'

type Props = {
  libraryId: string
  libraryName: string
  notify: (msg: string) => void
  onFiles: () => void
}
const types = {
  local: { label: '本地目录', icon: FolderOpen },
  wiki: { label: 'Wiki 脚本', icon: FileCode2 },
  git: { label: '托管 Git', icon: GitBranch },
}
type Kind = keyof typeof types
type Config = {
  id: string
  kind: Kind
  name: string
  location: string
  enabled: boolean
  frequency: string
  credential: string
  cron: string
  mode: '全量快照' | '增量变更'
  externalId: string
  branch: string
  subdir: string
}
type Run = { sourceId: string; time: number; action: string; result: string }
type Library = { sources: Config[]; runs: Run[] }

// Only this in-memory store survives a view switch. No credential values, file access, or timers.
const frequencies = ['每 5 分钟', '每 15 分钟', '每小时', '每天']
const libraries = new Map<string, Library>(['personal', 'work'].map((id) => [id, seed(id)]))
function empty(kind: Kind): Config {
  return {
    id: '',
    name: '',
    kind,
    location: '',
    enabled: true,
    frequency: frequencies[kind === 'local' ? 0 : 1],
    credential: '',
    cron: '0 9 * * 1-5',
    mode: '全量快照',
    externalId: 'id',
    branch: 'main',
    subdir: '',
  }
}
function seed(libraryId: string): Library {
  const work = libraryId === 'work'
  const sources: Config[] = [
    {
      ...empty('local'),
      id: 'notes',
      name: work ? '平台工程资料' : '研究笔记',
      location: work ? '~/Work/Platform' : '~/Documents/Obsidian/Research',
    },
    {
      ...empty('wiki'),
      id: 'wiki',
      name: work ? '团队 Wiki' : '个人 Wiki',
      location: work ? '~/Work/scripts/wiki.mjs' : '~/Scripts/pull-wiki.mjs',
      mode: work ? '增量变更' : '全量快照',
      credential: 'WIKI_TOKEN',
      externalId: 'page.id',
      enabled: work,
    },
    {
      ...empty('git'),
      id: 'git',
      name: work ? '工程规范' : 'Agent 工具文档',
      location: work
        ? 'https://git.example.com/platform/standards.git'
        : 'https://github.com/example/agent-tools.git',
      subdir: work ? 'messaging' : 'docs',
      credential: work ? 'GIT_READ_TOKEN' : '',
    },
  ]
  const now = Date.now()
  const runs = sources
    .map((s, i) => ({
      sourceId: s.id,
      action: s.kind === 'wiki' ? '手动同步' : '自动同步',
      time: now - [3, 85, 12][i] * 60_000,
      result: ['更新 1 篇', '新增 2 篇 · 更新 1 篇', '没有变化'][i],
    }))
    .sort((a, b) => b.time - a.time)
  return { sources, runs }
}
function schedule(s: Config) {
  if (s.kind !== 'wiki') return s.frequency
  return s.cron === '0 9 * * 1-5' ? '周一至周五 09:00' : s.cron
}
function date(time: number) {
  return new Date(time).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
function validCron(value: string) {
  const fields = value.trim().split(/\s+/)
  return (
    fields.length === 5 &&
    fields.every((field, index) => {
      const min = index === 2 || index === 3 ? 1 : 0
      const max = [59, 23, 31, 12, 7][index]
      return field.split(',').every((item) => {
        const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(item)
        if (!match) return false
        const start = Number(match[1] ?? min)
        const end = Number(match[2] ?? start)
        return start >= min && end >= start && end <= max
      })
    })
  )
}
function validate(s: Config, sources: Config[]) {
  if (!s.name.trim() || !s.location.trim()) return '请填写来源名称和地址。'
  if (sources.some((x) => x.id !== s.id && x.name === s.name.trim()))
    return '本库已有同名来源，请换一个名称。'
  if (s.kind !== 'local' && s.credential && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(s.credential))
    return '凭据只填写环境变量名，请勿输入密钥。'
  if (s.kind === 'git') {
    if (!/^(https:\/\/|ssh:\/\/(git@)?|git@)[\w.-]+[/:][\w./-]+$/.test(s.location.trim()))
      return '填写不含密码、令牌或查询参数的 HTTPS 或 SSH 仓库地址。'
    if (!s.branch.trim() || /\s|\.\./.test(s.branch)) return '请填写有效的分支名。'
    if (/^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$)/.test(s.subdir))
      return '子目录须位于仓库内，留空即为根目录。'
  }
  if (s.kind === 'wiki') {
    if (!validCron(s.cron)) return '请填写五段数字 Cron 表达式，如 0 9 * * 1-5。'
    if (!/^[\w-]+(\.[\w-]+)*$/.test(s.externalId)) return '请指定稳定的上游 ID 字段，如 page.id。'
  }
}
function preview(s: Config, work: boolean) {
  if (s.kind === 'local')
    return work ? ['支付回调规范.pdf', '任务巡检手册.docx'] : ['检索方案评审.md', '个人笔记实践.md']
  if (s.kind === 'wiki')
    return [
      (work ? '支付接入手册' : '知识页维护约定') + ' · ' + s.externalId + ' = 1036',
      s.externalId + ' = 1024',
    ]
  return ['guide.md', 'README.md'].map((file) => [s.subdir, file].filter(Boolean).join('/'))
}

export default function Sources(props: Props) {
  return <Manager key={props.libraryId} {...props} />
}
function Manager({ libraryId, libraryName, notify, onFiles }: Props) {
  const [library, update] = useState<Library>(() => libraries.get(libraryId) ?? { sources: [], runs: [] })
  const [draft, edit] = useState<Config>()
  const [error, warn] = useState('')
  const [trial, showTrial] = useState(false)
  const [log, showLog] = useState<Config>()
  const { sources, runs } = library
  function store(data: Library) {
    libraries.set(libraryId, data)
    update(data)
  }
  function change(next?: Config) {
    edit(next)
    warn('')
    showTrial(false)
  }
  function record(s: Config, action: string, result: string, list = sources) {
    const run = { sourceId: s.id, time: Date.now(), action, result }
    store({ sources: list, runs: [run, ...runs] })
  }
  function save(s: Config, test = false) {
    const invalid = validate(s, sources)
    if (invalid) {
      warn(invalid)
      return
    }
    if (test) {
      showTrial(true)
      if (s.id) record(s, '试运行', '预览 2 篇 · 未写入')
      return
    }
    const next = { ...s, id: s.id || crypto.randomUUID(), name: s.name.trim(), location: s.location.trim() }
    const list = s.id ? sources.map((x) => (x.id === s.id ? next : x)) : [next, ...sources]
    record(next, s.id ? '修改配置' : '添加来源', next.enabled ? '已启用自动同步' : '自动同步已暂停', list)
    change()
    notify('演示配置已保存')
  }
  function toggle(s: Config) {
    const next = { ...s, enabled: !s.enabled }
    record(
      s,
      '修改配置',
      next.enabled ? '已启用自动同步' : '自动同步已暂停',
      sources.map((x) => (x === s ? next : x)),
    )
  }
  function sync(s: Config) {
    record(s, '手动同步', '新增 1 篇 · 更新 1 篇')
    showLog(s)
    notify('模拟同步完成')
  }
  const history = (selected?: Config) => {
    const entries = selected ? runs.filter((r) => r.sourceId === selected.id) : runs.slice(0, 5)
    return (
      <div className="ks-history">
        {entries.map((r, i) => (
          <div className="ks-event" key={i}>
            <time>{date(r.time)}</time>
            <div>
              {!selected && <b>{sources.find((s) => s.id === r.sourceId)?.name}</b>}
              <span>{r.action}</span>
            </div>
            <span>{r.result}</span>
          </div>
        ))}
      </div>
    )
  }
  const field = (
    key: 'name' | 'location' | 'cron' | 'externalId' | 'credential' | 'branch' | 'subdir',
    label: string,
    placeholder = '',
  ) =>
    draft && (
      <label className="ks-field">
        {label}
        <Input
          aria-label={label}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          maxLength={key === 'name' ? 52 : 280}
          value={draft[key]}
          onChange={(e) => change({ ...draft, [key]: e.target.value })}
        />
      </label>
    )
  return (
    <section className="ks-view" aria-label={libraryName + '的知识源'}>
      <div className="ks-inner">
        <div className="ks-toolbar">
          <div className="ks-title">
            <strong>{libraryName}</strong>
            <span>{sources.length} 个来源</span>
          </div>
          <Btn tip="查看原始资料" onClick={onFiles}>
            <Files />
            原始资料
          </Btn>
          <Btn className="primary" tip="添加知识源" onClick={() => change(empty('local'))}>
            <Plus />
            添加知识源
          </Btn>
        </div>
        <p className="ks-safety">
          <LockKeyhole />
          离线演示。不会读取目录、运行脚本或连接仓库，刷新后恢复示例。
        </p>
        {sources.length === 0 && (
          <div className="ks-empty">
            <FolderOpen />
            <b>这个知识库还没有来源</b>
            <p>添加本地目录、Wiki 脚本或托管 Git 仓库。</p>
          </div>
        )}
        {sources.map((s) => {
          const { icon: Icon, label } = types[s.kind]
          const latest = runs.find((r) => r.sourceId === s.id && r.action.endsWith('同步'))
          return (
            <div className="ks-row" key={s.id}>
              <span className="ks-symbol">
                <Icon />
              </span>
              <div className="ks-name">
                <div>
                  <b>{s.name}</b>
                  <span>{label}</span>
                </div>
                <p>
                  {s.location}
                  {s.kind === 'git' && ' · ' + s.branch + (s.subdir ? '/' + s.subdir : '')}
                </p>
              </div>
              <div className="ks-status">
                <div>
                  {s.enabled ? <CheckCircle2 /> : <Pause />}
                  {s.enabled ? schedule(s) : '已暂停'}
                </div>
                <span>{latest ? date(latest.time) + ' 同步' : '尚未同步'}</span>
              </div>
              <div className="ks-actions">
                <Btn
                  tip={'手动同步「' + s.name + '」并预览变更'}
                  onClick={() => {
                    change(s)
                    save(s, true)
                  }}
                >
                  <RefreshCw />
                  同步
                </Btn>
                <Btn className="icon" tip={'编辑知识源「' + s.name + '」'} onClick={() => change(s)}>
                  <Pencil />
                </Btn>
                <Btn
                  className="icon"
                  tip={(s.enabled ? '暂停' : '启用') + '「' + s.name + '」自动同步'}
                  onClick={() => toggle(s)}
                >
                  {s.enabled ? <Pause /> : <Play />}
                </Btn>
                <Btn className="icon" tip={'查看「' + s.name + '」运行日志'} onClick={() => showLog(s)}>
                  <History />
                </Btn>
              </div>
            </div>
          )
        })}
        {runs.length > 0 && (
          <section className="ks-recent">
            <h2>
              <Clock3 />
              最近活动
            </h2>
            {history()}
          </section>
        )}
      </div>
      {draft && (
        <Modal
          title={trial ? '试运行预览' : draft.id ? '编辑知识源' : '添加知识源'}
          className="ks-modal"
          description={libraryName + ' · 仅模拟配置，请勿填写任何密钥或私密内容。'}
          close={() => change()}
        >
          {trial ? (
            <>
              <div>
                <b>{draft.name}</b>
                <p className="ks-sub">
                  {types[draft.kind].label} · {draft.location}
                </p>
              </div>
              <div className="ks-preview">
                {preview(draft, libraryId === 'work').map((item, i) => (
                  <div key={item}>
                    <span>{i ? '更新' : '新增'}</span>
                    {item}
                  </div>
                ))}
              </div>
              <p className="ks-sub">
                {draft.kind === 'wiki'
                  ? draft.mode + ' · '
                  : draft.kind === 'git'
                    ? draft.branch + ' · '
                    : '只读扫描 · '}
                以上为示例结果。模拟同步仅写入运行日志，原始资料保持不变。
              </p>
              <footer>
                <Btn tip="返回编辑知识源" onClick={() => showTrial(false)}>
                  返回编辑
                </Btn>
                {sources.includes(draft) ? (
                  <Btn
                    className="primary"
                    tip="确认模拟同步并查看日志"
                    onClick={() => {
                      change()
                      sync(draft)
                    }}
                  >
                    <RefreshCw />
                    模拟同步
                  </Btn>
                ) : (
                  <Btn className="primary" tip="保存知识源配置" onClick={() => save(draft)}>
                    保存配置
                  </Btn>
                )}
              </footer>
            </>
          ) : (
            <>
              {!draft.id && (
                <div className="ks-types" role="group" aria-label="知识源类型">
                  {(Object.keys(types) as Kind[]).map((kind) => {
                    const { label, icon: Icon } = types[kind]
                    return (
                      <Btn
                        key={kind}
                        aria-pressed={draft.kind === kind}
                        tip={'使用' + label}
                        onClick={() => {
                          if (draft.kind !== kind) change({ ...empty(kind), name: draft.name })
                        }}
                      >
                        <Icon />
                        {label}
                      </Btn>
                    )
                  })}
                </div>
              )}
              {field('name', '来源名称', '如「研究笔记」')}
              {draft.kind === 'local' && (
                <>
                  {field('location', '只读目录', '~/Documents/Notes')}
                  <p className="ks-sub">引用目录中的原文，仅收录可读资料，保留本地文件。</p>
                </>
              )}
              {draft.kind === 'git' && (
                <>
                  {field('location', '仓库 URL', 'https://github.com/example/notes.git')}
                  <div className="ks-pair">
                    {field('branch', '分支')}
                    {field('subdir', '子目录', '留空表示根目录')}
                  </div>
                  <p className="ks-sub">使用独立副本，只允许快进合并。仓库地址中请勿包含凭据。</p>
                </>
              )}
              {draft.kind === 'wiki' && (
                <>
                  {field('location', 'Wiki 拉取脚本路径', '~/Scripts/pull-wiki.mjs')}
                  <div className="ks-pair">
                    {field('cron', 'Cron（本地时区）')}
                    {field('externalId', '稳定字段 externalId', 'page.id')}
                  </div>
                  <div className="ks-choice">
                    <span>同步方式</span>
                    {(['全量快照', '增量变更'] as const).map((mode) => (
                      <Btn
                        key={mode}
                        aria-pressed={draft.mode === mode}
                        tip={'使用' + mode}
                        onClick={() => change({ ...draft, mode })}
                      >
                        {mode}
                      </Btn>
                    ))}
                  </div>
                  <p className="ks-sub">
                    {draft.mode === '全量快照'
                      ? '完整导出后按外部 ID 比较差异。快照不完整时保留旧资料。'
                      : '按游标读取变更，仅处理明确标记的删除。'}{' '}
                    同一页面改名后需沿用原 ID。
                  </p>
                </>
              )}
              {draft.kind !== 'local' &&
                field('credential', '凭据引用（可选）', '只填环境变量名，如 WIKI_TOKEN')}
              <div className="ks-choice">
                <span>自动同步</span>
                {draft.kind !== 'wiki' && (
                  <Menu
                    tip="选择自动同步频率"
                    align="end"
                    items={frequencies.map((frequency) => ({
                      label: frequency,
                      selected: frequency === draft.frequency,
                      action: () => change({ ...draft, frequency }),
                    }))}
                  >
                    {draft.frequency}
                    <ChevronDown />
                  </Menu>
                )}
                <Btn
                  aria-pressed={draft.enabled}
                  tip={draft.enabled ? '暂停自动同步' : '启用自动同步'}
                  onClick={() => change({ ...draft, enabled: !draft.enabled })}
                >
                  {draft.enabled ? <CheckCircle2 /> : <Pause />}
                  {draft.enabled ? '已启用' : '已暂停'}
                </Btn>
              </div>
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <footer>
                <Btn tip="试运行并预览示例变更" onClick={() => save(draft, true)}>
                  试运行
                  <ArrowUpRight />
                </Btn>
                <Btn className="primary" tip="保存知识源配置" onClick={() => save(draft)}>
                  保存配置
                </Btn>
              </footer>
            </>
          )}
        </Modal>
      )}
      {log && (
        <Modal
          title="运行日志"
          className="ks-modal"
          description={log.name + ' · 仅演示本次打开期间的记录'}
          close={() => showLog(undefined)}
        >
          {history(log)}
        </Modal>
      )}
    </section>
  )
}
