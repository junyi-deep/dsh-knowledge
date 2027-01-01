import { ModelConsent } from './ModelConsent'
import { Diagnostics } from './Diagnostics'
import { SessionAccess } from './SessionAccess'
import { basic, librarySnapshot, useAutosave } from './Autosave'
import { Preferences } from './Preferences'
import { useState, useEffect, useId } from 'react'
import { Copy, Download, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Btn, Input, Modal, Textarea } from '../ui'
import { RetrievalSettings } from './RetrievalSettings'
import { Processing, ModelCosts } from './Processing'
import { Storage } from './Storage'
import { NetworkSettings } from './Network'
import { CodeGraphSettings } from './CodeGraph'
import { ScopePicker, serialize, selected, scopeLabel } from './Grant'
import {
  Save,
  NameDialog,
  Paged,
  useData,
  useEngineStatus,
  usePages,
  Filter,
  date,
  download,
  type Shared,
  type PanelProps,
  type Call,
  type Row,
} from './common'

function Tabs({ names, tab, set }: { names: string[]; tab: string; set: (v: string) => void }) {
  return (
    <div className="k-tabs">
      {names.map((n) => (
        <Btn key={n} aria-pressed={n === tab} tip={'查看' + n} onClick={() => set(n)}>
          {n}
        </Btn>
      ))}
    </div>
  )
}
function Session(props: Shared & { sessionId?: string }) {
  const { call, lib, epoch, sessionId } = props
  const [id, set] = useState(sessionId || ''),
    [q, query] = useState('')
  const {
    items,
    pager,
    page,
    loading,
    error: listError,
  } = usePages(call, 'session.list', { query: q, limit: 20 }, epoch)
  useEffect(() => {
    if (sessionId) set(sessionId)
  }, [sessionId])
  return (
    <>
      <p className="k-hint">选择可读取「{lib.name}」的主会话。撤销后，已发送的内容仍会保留在会话中。</p>
      <Filter query={q} set={query} hint="搜索 DSH 会话" />
      {id && (
        <div className="k-setting">
          <div>
            <strong>{items.find((i) => i.id === id)?.name || '已选会话'}</strong>
            <span className="k-hint"> · {id.slice(-8)}</span>
          </div>
          <SessionAccess key={id} {...props} sessionId={id} />
        </div>
      )}
      <div className="k-settings-list scroll" key={page}>
        {items.map((i) => (
          <Btn
            key={i.id}
            className="nav"
            tip={'设置「' + i.name + '」的知识库权限'}
            aria-pressed={i.id === id}
            onClick={() => set(i.id)}
          >
            <span className="k-truncate">{i.name}</span>
            <small>{i.id.slice(-8)}</small>
          </Btn>
        ))}
        {!listError && !loading && !items.length && (
          <p className="k-hint">{q ? '没有匹配的会话。' : '未找到会话，请先在 DSH 新建会话。'}</p>
        )}
      </div>
      {pager}
    </>
  )
}
const permissions = {
  read: { label: '只读', hint: '可检索和连续阅读授权范围内的资料。' },
  manage: { label: '管理知识', hint: '可读取和新增资料。不能修改、删除已有资料或管理权限。' },
}
type Permission = keyof typeof permissions
function CreateConnection({
  initial,
  suggestion,
  call,
  library,
  close,
  save,
}: {
  initial?: Row
  suggestion: string
  library: string
  close: () => void
  call: Call
  save: (name: string, access: Permission, raw: Row) => Promise<void>
}) {
  const group = useId()
  const [access, setAccess] = useState<Permission>(initial?.access === 'manage' ? 'manage' : 'read')
  const [raw, setRaw] = useState(selected(initial))
  const [name, setName] = useState<string>(initial?.name || suggestion)
  const [pending, setPending] = useState(false)
  const manage = access === 'manage'
  return (
    <Modal
      title={initial ? '重新配置连接' : '新建连接'}
      description={
        '授权外部 Agent 访问「' + library + '」内所选资料。片段可能发送给外部模型。连接长期有效，可随时撤销。'
      }
      close={() => !pending && close()}
    >
      {initial && <p>确认后原连接立即失效。请在客户端替换原配置。</p>}
      <Input
        aria-label="连接名称"
        placeholder="输入连接名称"
        value={name}
        autoFocus
        maxLength={64}
        disabled={pending}
        onChange={(e) => setName(e.target.value)}
      />
      <fieldset className="k-connection-access" disabled={pending}>
        <legend className="sr-only">MCP 连接权限</legend>
        {(['read', 'manage'] as const).map((key) => (
          <label key={key}>
            <input
              name={group}
              type="radio"
              value={key}
              checked={access === key}
              aria-label={permissions[key].label}
              aria-describedby={group + 'hint'}
              onChange={() => setAccess(key)}
            />
            {permissions[key].label}
          </label>
        ))}
        <p id={group + 'hint'} className="k-hint">
          {permissions[access].hint}
        </p>
      </fieldset>
      <ScopePicker value={raw} onChange={setRaw} call={call} busy={pending} manage={manage} />
      <footer>
        <Btn tip="放弃并关闭" disabled={pending} disabledReason="正在更新权限" onClick={close}>
          取消
        </Btn>
        <Save
          tip={initial ? '确认替换连接' : '创建'}
          run={async () => {
            if (!name.trim()) throw new Error('请输入连接名称')
            const scope = serialize(manage ? { ...raw, sources: [] } : raw)
            if (!scope) throw Error(manage ? '请选择整个知识库或标签' : '请选择整个知识库、知识源或标签')
            setPending(true)
            try {
              await save(name.trim(), access, scope)
            } finally {
              setPending(false)
            }
          }}
        >
          {initial ? '确认替换连接' : '创建'}
        </Save>
      </footer>
    </Modal>
  )
}

function ClientConfig({
  replace,
  target,
  choose,
  call,
  row,
  bin,
  file,
  notify,
}: {
  replace: () => void
  target: string
  choose: (value: string) => void
  bin: string
  file: string
  call: Call
  row: Row
} & Pick<Shared, 'notify'>) {
  const server = 'knowledge_' + row.id.replaceAll('-', '').slice(0, 12)
  const [test, report] = useState<Row>()
  const lastCall = test?.lastCall || row.lastCall
  const permission = row.access === 'manage' ? permissions.manage : permissions.read
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(bin)
  const shell = (value: string) => "'" + value.replaceAll("'", windows ? "''" : "'\\''") + "'"
  const args = [bin, 'mcp', '--connection', file]
  const toml = JSON.stringify(args).replaceAll('\u007f', '\\u007f')
  const code =
    target === 'Claude Code'
      ? JSON.stringify({ mcpServers: { [server]: { command: 'node', args } } }, null, 2)
      : target === 'Codex'
        ? '[mcp_servers.' + server + ']\ncommand = "node"\nargs = ' + toml
        : 'node ' + shell(bin) + ' search ' + shell('关键词') + ' --connection ' + shell(file)
  const copy =
    target === 'CLI' ? '复制 CLI 命令' : target === 'Claude Code' ? '复制 MCP 配置' : '复制 Codex 配置'
  return (
    <section className="k-connection-code">
      <p className="k-connection-scope scroll">
        <strong>{permission.label}</strong> · {scopeLabel(row)} ·{' '}
        {row.raw?.includeCode ? '含已纳入的源码' : '不含源码'}
      </p>
      {row.access === 'manage' && <p className="k-hint">{permission.hint}请保管好连接文件。</p>}
      <div className="k-inline">
        <Save
          className=""
          tip="测试连接"
          run={async () => {
            report(undefined)
            report(await call('connection.test', { id: row.id }))
          }}
        >
          测试连接
        </Save>
        <Btn tip="重新配置连接" onClick={replace}>
          重新配置
        </Btn>
        <span role="status" className="k-hint">
          {test ? '宿主可达' : '配置已生成'} ·{' '}
          {lastCall ? '本连接收到调用 · ' + date(lastCall) : '尚未收到调用'}
          {test && !test.readable && ' · 当前范围无可读资料'}
        </span>
      </div>
      <div className="k-tabs">
        {['Claude Code', 'Codex', 'CLI'].map((label) => (
          <Btn
            key={label}
            tip={'查看' + label + '配置'}
            aria-pressed={target === label}
            onClick={() => choose(label)}
          >
            {label}
          </Btn>
        ))}
      </div>
      <p className="k-hint">
        {target === 'Claude Code'
          ? '将 ' + server + ' 合并到 Claude Code 的 mcpServers。'
          : target === 'Codex'
            ? '在 Codex 的 config.toml 中添加下方配置。已有同名配置时请替换对应段落。'
            : '在 ' + (windows ? 'PowerShell' : '终端') + ' 中运行，将“关键词”替换为查询内容。'}
      </p>
      <pre className="k-pre">{code}</pre>
      <Save
        className=""
        tip={copy}
        run={async () => {
          await navigator.clipboard.writeText(code)
          notify(target === 'CLI' ? 'CLI 命令已复制' : target + ' ' + permission.label + '配置已复制')
        }}
      >
        <Copy />
        {target === 'CLI' ? '复制命令' : '复制配置'}
      </Save>
    </section>
  )
}

function Connections({ call, epoch, refresh, lib, notify }: Shared) {
  const { value, error } = useData(call, 'connection.list', {}, epoch)
  const [snapshot, preview] = useState<Row>()
  const [create, show] = useState<{ initial?: Row }>()
  const [preference, selectClient] = useState('')
  const [failure, fail] = useState('')
  const target = preference || value?.target || 'Claude Code'
  async function choose(label: string) {
    selectClient(label)
    fail('')
    try {
      await call('connection.preference', { target: label })
    } catch {
      fail('未能记住客户端类型。')
    }
  }
  const used = new Set(value?.items.map((item: Row) => item.name))
  let suggestion = target
  for (let n = 2; used.has(suggestion); n++) suggestion = target + ' ' + n
  const [active, select] = useState('')
  return (
    <>
      <p className="k-hint">
        仅授权访问「{lib.name}」。连接文件含凭据，请保留在本机。DSH
        需保持运行，调用记录无法区分使用同一配置的客户端。
      </p>
      <div className="k-inline">
        <Btn
          className="primary"
          tip="新建连接，默认只读，可选管理知识"
          disabled={!value}
          disabledReason="正在读取连接"
          onClick={() => show({})}
        >
          <Plus /> 新建连接
        </Btn>
        <Save
          className=""
          tip="下载原文的独立副本，撤权后仍可使用"
          run={async () => preview(await call('snapshot'))}
        >
          <Download /> 导出离线快照
        </Save>
      </div>
      {error && (
        <span role="alert">
          {error}
          <Btn tip="重新读取连接" onClick={refresh}>
            重试
          </Btn>
        </span>
      )}
      {failure && (
        <span role="alert">
          {failure}
          <Btn tip="重试保存客户端类型" onClick={() => void choose(target)}>
            重试
          </Btn>
        </span>
      )}
      {snapshot && (
        <Modal
          title="导出离线快照"
          close={() => preview(undefined)}
          description="导出本库全部可用资料的明文全文，不受会话和连接范围限制。副本不含原始文件，撤销权限后仍能读取。"
        >
          <p>
            「{lib.name}」 · {snapshot.documents.length} 份资料
          </p>
          <Paged className="k-choices" items={snapshot.documents} size={25}>
            {(p: Row) => <div key={p.id}>{p.name}</div>}
          </Paged>
          <p className="k-hint">请核对原文中是否包含隐私、敏感路径或链接。</p>
          <footer>
            <Btn tip="放弃并关闭" onClick={() => preview(undefined)}>
              取消
            </Btn>
            <Save
              tip="确认下载明文快照"
              run={async () => {
                const current = await call('snapshot')
                if (JSON.stringify(current) !== JSON.stringify(snapshot)) {
                  preview(current)
                  throw new Error('内容已变化，请重新核对后导出。')
                }
                download(current, lib.name)
                preview(undefined)
              }}
            >
              确认导出
            </Save>
          </footer>
        </Modal>
      )}
      <Paged key={value?.items[0]?.id} items={value?.items || []} size={10}>
        {(r: Row) => {
          const unscoped = r.status === 'unscoped' || r.access === 'off'
          const expired = r.status === 'expired' || unscoped
          const permission = r.access === 'manage' ? permissions.manage : permissions.read
          return (
            <div className="k-connection" key={r.id}>
              <div className="k-inline">
                {expired ? (
                  <div className="k-connection-expired">
                    <span className="k-truncate">{r.name}</span>
                    <small>{unscoped ? '未选择资料' : '已失效'} · 如需继续使用，请新建连接</small>
                  </div>
                ) : (
                  <Btn
                    className="nav"
                    tip={'查看 ' + r.name + ' 的接入配置'}
                    aria-pressed={active === r.id}
                    aria-description={permission.label + '，长期有效'}
                    onClick={() => select(r.id)}
                  >
                    <span className="k-truncate">{r.name}</span>
                    <strong>{permission.label}</strong>
                    <small>长期有效</small>
                  </Btn>
                )}
                <Save
                  className=""
                  tip={expired ? '移除此失效连接记录' : '立即撤销此连接'}
                  run={async () => {
                    await call('connection.revoke', { id: r.id })
                    refresh()
                  }}
                >
                  {expired ? '移除记录' : '撤销'}
                </Save>
              </div>
              {!expired && active === r.id && (
                <ClientConfig
                  replace={() => show({ initial: r })}
                  target={target}
                  choose={choose}
                  call={call}
                  row={r}
                  bin={value.bin}
                  file={r.file}
                  notify={notify}
                />
              )}
            </div>
          )
        }}
      </Paged>
      {create && (
        <CreateConnection
          call={call}
          library={lib.name}
          initial={create.initial}
          suggestion={suggestion}
          close={() => show(undefined)}
          save={async (name, access, raw) => {
            const result = await call('connection.create', {
              name,
              access,
              raw,
              replaceId: create.initial?.id,
            })
            select(result.createdId ?? result.items[0].id)
            show(undefined)
            refresh()
          }}
        />
      )}
    </>
  )
}
function Engine({ call, epoch, refresh }: Shared) {
  const { value, error } = useEngineStatus(call, 'index.status', epoch)
  const [cfg, set] = useState<Row>({})
  const { value: local, error: problem } = useEngineStatus(call, 'index.local', epoch)
  const config = { ...value, ...cfg }
  const managed = cfg.managed ?? (value?.managed || (!value?.enabled && !value?.credentialRef))
  const change = (managed: boolean) =>
    set({
      managed,
      includeRaw: false,
      enabled: false,
      url: value?.managed ? 'http://127.0.0.1:9200' : value?.url,
      credentialRef: value?.managed ? '' : value?.credentialRef,
    })
  const save = async (op: string) => {
    if (op === 'index.config' && config.enabled && !config.includeRaw)
      throw Error('请先同意将本库原文用于索引')
    await call(
      op,
      op === 'index.config'
        ? {
            background: true,
            managed,
            enabled: !!config.enabled,
            includeRaw: !!config.includeRaw,
            ...(!managed ? { url: config.url, credentialRef: config.credentialRef } : {}),
          }
        : { background: true },
    )
    set({})
    refresh()
  }
  return (
    <>
      <h3>原文语义检索</h3>
      <p className="k-hint">新建库默认使用已验证的本机组件。这里仅设置当前库的语义索引。</p>
      {error && <span role="alert">{error}</span>}
      {value && (
        <>
          <p>
            {value.ready ? 'XERJ · ' + value.backend : '本地关键词检索'} · 已索引 {value.indexed} · 排队{' '}
            {value.pending}
            {value.rebuilding ? ' · 重建中' : ''}
          </p>
          {value.activity && (
            <p role="status" className="k-hint">
              {value.activity.phase} · 已处理 {value.activity.documents} 条记录 · 已提交{' '}
              {value.activity.blocks} 个分块操作 · 用时{' '}
              {Math.floor((Date.now() - value.activity.started) / 1000)} 秒 · 最近进展{' '}
              {new Date(value.activity.updated).toLocaleTimeString()}
              {value.rebuilding && '。校验完成后才会切换索引并更新排队数。'}
            </p>
          )}
          {value.rebuildError && (
            <p role={value.rebuildState === 'failed' ? 'alert' : 'status'} className="k-danger">
              {value.rebuildState === 'failed'
                ? '重建失败'
                : value.rebuilding
                  ? '正在恢复重建'
                  : '重建等待中'}{' '}
              · {value.rebuildError} ·{value.hasActive ? '仍使用上次验证通过的索引' : '尚无可用索引'}
              {value.rebuildRetryAt > Date.now() &&
                ' · 下次重试 ' + new Date(value.rebuildRetryAt).toLocaleString()}
            </p>
          )}
          {value.error && (
            <p role="alert" className="k-danger">
              {value.error}
              {!value.activity &&
                value.retryAt > Date.now() &&
                ' · 下次重试 ' + new Date(value.retryAt).toLocaleTimeString()}
            </p>
          )}
          {!!value.logs?.length && (
            <details>
              <summary data-tip="查看本库最近索引日志">索引日志（最近 {value.logs.length} 条）</summary>
              {value.logs.map((entry: Row, i: number) => (
                <div key={i} className="k-hint">
                  {new Date(entry.time).toLocaleTimeString()} · {entry.message}
                </div>
              ))}
            </details>
          )}
          <div className="k-inline">
            <Btn
              tip="使用插件管理的本机 XERJ"
              aria-pressed={managed}
              onClick={() => !managed && change(true)}
            >
              托管本机组件
            </Btn>
            <Btn
              tip="连接已有的本机或远程服务"
              aria-pressed={!managed}
              onClick={() => managed && change(false)}
            >
              已有服务
            </Btn>
          </div>
          {managed ? (
            <div className="k-setting">
              {problem && (
                <p className="k-danger" role="alert">
                  {problem}
                </p>
              )}
              {!local && !problem ? (
                <span role="status">正在检查本机组件…</span>
              ) : (
                local && (
                  <>
                    <strong>已验证 · XERJ {local.version} · MiniLM</strong>
                    <p className="k-hint" style={{ overflowWrap: 'anywhere' }}>
                      {local.folder}
                    </p>
                    {local.error && (
                      <p role="alert" className="k-danger">
                        {local.error}
                      </p>
                    )}
                  </>
                )
              )}
            </div>
          ) : (
            <>
              <label>
                XERJ 地址
                <Input
                  value={config.url || ''}
                  onChange={(e) => set({ ...cfg, url: e.target.value, includeRaw: false })}
                />
              </label>
              <label>
                DSH 凭据名称
                <Input
                  value={config.credentialRef || ''}
                  placeholder="XERJ_API_KEY"
                  onChange={(e) => set({ ...cfg, credentialRef: e.target.value })}
                />
              </label>
            </>
          )}
          {(!managed || local?.installed || value.enabled) && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={!!config.enabled}
                  onChange={(e) => set({ ...cfg, enabled: e.target.checked })}
                />{' '}
                启用 XERJ
              </label>
              {config.enabled && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!config.includeRaw}
                    onChange={(e) => set({ ...cfg, includeRaw: e.target.checked })}
                  />{' '}
                  {managed ? '允许在本机为本库原文建立索引' : '允许向指定 XERJ 发送原文用于索引'}
                </label>
              )}
              <p className="k-hint">
                {managed ? '服务仅监听本机，首次检索或建索引时启动。' : '启用后将发送本库原文和查询词。'}
                切换后自动清理本机托管的旧索引，外部服务中的索引由服务方保管。
              </p>
              <div className="k-inline">
                <Save tip="保存并连接索引服务" run={() => save('index.config')}>
                  保存
                </Save>
                {value.enabled && value.managed === managed && (
                  <>
                    <Save
                      className=""
                      disabled={!!value.activity}
                      disabledReason="索引任务正在进行"
                      tip="重试未完成的索引任务"
                      run={() => save('index.sync')}
                    >
                      <RefreshCw />
                      同步
                    </Save>
                    <Save
                      className=""
                      disabled={!!value.activity}
                      disabledReason="索引任务正在进行"
                      tip="新建索引，成功后切换"
                      run={() => save('index.rebuild')}
                    >
                      重建索引
                    </Save>
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
    </>
  )
}
function Log({ call, epoch }: Shared) {
  const [stack, set] = useState<number[]>([])
  const size = 30
  const { value, error } = useData(call, 'audit.list', { before: stack.at(-1), limit: size + 1 }, epoch)
  const items = value?.items.slice(0, size) || []
  const next = value?.items.length > size
  return (
    <>
      {error && <span>{error}</span>}
      <div className="k-settings-list scroll" key={stack.length}>
        {items.map((r: Row) => (
          <div className="k-inline" key={r.id}>
            <span className="k-hint">{date(r.ts)}</span>
            {r.event}
            <span className="k-hint k-truncate">{r.subject}</span>
          </div>
        ))}
      </div>
      {(stack.length > 0 || next) && (
        <div className="k-pager">
          <Btn
            tip="返回较新的记录"
            disabled={!stack.length}
            disabledReason="已是最新记录"
            onClick={() => set(stack.slice(0, -1))}
          >
            上一页
          </Btn>
          <Btn
            tip="查询更早的记录"
            disabled={!next}
            disabledReason="没有更早的记录"
            onClick={() => set([...stack, items.at(-1).id])}
          >
            下一页
          </Btn>
        </div>
      )}
    </>
  )
}
const localTabs = ['基本信息', '使用权限', '检索与处理', '数据管理']
const globalTabs = ['通用偏好', '模型与外发', '存储空间', '组件与网络']
const advancedTabs = ['外部连接', '诊断与记录', '关于']
type Navigation = { tab: string; set: (tab: string) => void }
function SettingsNav({ tab, set, library }: Navigation & { library?: string }) {
  const parent =
    tab === '手动资料与图片' || tab === '重排'
      ? '检索与处理'
      : ['XERJ', 'CodeGraph'].includes(tab)
        ? '诊断与记录'
        : tab
  const groups = [
    ...(library ? [{ name: '本库', tabs: localTabs }] : []),
    { name: '全部知识库', tabs: globalTabs },
    { name: '高级', tabs: library ? advancedTabs : advancedTabs.slice(1) },
  ]
  const group = groups.find((g) => g.tabs.includes(parent)) || groups[0]
  return (
    <>
      <div className="k-inline k-settings-scope">
        <div className="k-tabs">
          {groups.map(({ name, tabs }) => (
            <Btn
              key={name}
              tip={'查看' + name + '设置'}
              aria-pressed={group.name === name}
              onClick={() => set(tabs[0])}
            >
              {name}
            </Btn>
          ))}
        </div>
        {library && !globalTabs.includes(parent) && tab !== '关于' && (
          <strong className="k-truncate">{library}</strong>
        )}
      </div>
      <Tabs names={group.tabs} tab={parent} set={set} />
      {parent === '检索与处理' && (
        <div className="k-tabs">
          <Btn
            tip="查看检索方式"
            aria-pressed={tab === '检索与处理' || tab === '重排'}
            onClick={() => set('检索与处理')}
          >
            检索方式
          </Btn>
          <Btn
            tip="查看手动资料与图片"
            aria-pressed={tab === '手动资料与图片'}
            onClick={() => set('手动资料与图片')}
          >
            手动资料与图片
          </Btn>
        </div>
      )}
      {parent === '诊断与记录' && library && (
        <div className="k-tabs">
          <Btn tip="查看操作记录" aria-pressed={tab === '诊断与记录'} onClick={() => set('诊断与记录')}>
            操作记录
          </Btn>
          <Btn tip="查看语义检索" aria-pressed={tab === 'XERJ'} onClick={() => set('XERJ')}>
            语义检索
          </Btn>
          <Btn tip="查看代码关系分析" aria-pressed={tab === 'CodeGraph'} onClick={() => set('CodeGraph')}>
            代码关系分析
          </Btn>
        </div>
      )}
    </>
  )
}

type GlobalProps = Omit<Shared, 'lib'> &
  Pick<PanelProps, 'pickDirectory'> & {
    openLibrary?: (id: string) => void
    lib?: Row
    storageCall?: Call
  }
function GlobalSection(props: GlobalProps & Navigation) {
  const { call, lib, tab, set } = props
  if (tab === '通用偏好')
    return (
      <>
        <p className="k-hint">同类来源共用这些偏好。本库设置、来源例外优先生效。</p>
        <Preferences call={call} scope="type" />
      </>
    )
  if (tab === '模型与外发')
    return (
      <>
        <ModelCosts call={call} library={lib?.name} current={lib?.currentModel} sequence={lib?.seq} />
        {lib && (
          <>
            <strong>本库授权设置 · {lib.name}</strong>
            <div className="k-inline">
              <Btn tip="调整本库模型问答授权" onClick={() => set('基本信息')}>
                模型问答
              </Btn>
              <Btn tip="调整本库模型重排授权" onClick={() => set('重排')}>
                模型重排
              </Btn>
              <Btn tip="调整本库语义索引授权" onClick={() => set('XERJ')}>
                语义索引
              </Btn>
              <Btn tip="查看本库手动资料与图片" onClick={() => set('手动资料与图片')}>
                本库手动资料与图片
              </Btn>
            </div>
          </>
        )}
      </>
    )
  if (tab === '存储空间')
    return (
      <Storage
        {...props}
        call={props.storageCall || call}
        section={lib ? 'plugin' : undefined}
        libraryId={lib?.id}
      />
    )
  if (tab === '组件与网络')
    return (
      <>
        <div className="k-inline">
          <span>本机组件已验证，按需启动。</span>
          <Btn tip="查看组件版本与运行状态" onClick={() => set('关于')}>
            组件详情
          </Btn>
        </div>
        <NetworkSettings {...props} />
      </>
    )
  return <Diagnostics call={call} about={tab === '关于'} jump={set} />
}

export function GlobalSettings(props: GlobalProps) {
  const [tab, set] = useState('存储空间')
  return (
    <>
      <SettingsNav tab={tab} set={set} />
      <GlobalSection {...props} tab={tab} set={set} />
    </>
  )
}

export function Settings(
  props: Shared &
    Pick<PanelProps, 'pickDirectory'> & {
      removed: () => void
      trash: () => void
      storageCall: Call
      openLibrary?: (id: string) => void
      watchModels: (watch: boolean) => void
      initialTab?: string
      settingsRequest?: number
      sessionId?: string
    },
) {
  const { lib, call, notify, refresh, removed } = props
  const form = useAutosave(props, basic, librarySnapshot(lib))
  const config = form.value
  const [tab, set] = useState(props.initialTab || '基本信息'),
    [del, show] = useState(false)
  const [options, expand] = useState(false)
  const [authorize, review] = useState(false)
  useEffect(() => {
    if (tab !== '模型与外发') return
    props.watchModels(true)
    return () => props.watchModels(false)
  }, [tab, props.watchModels])
  useEffect(() => {
    if (props.settingsRequest && props.initialTab === '使用权限') set('使用权限')
  }, [props.settingsRequest])
  return (
    <div className="k-settings scroll">
      <SettingsNav tab={tab} set={set} library={lib.name} />
      {tab === '基本信息' ? (
        <>
          <label>
            知识库名称
            <Input
              {...form.input}
              value={config.name}
              maxLength={64}
              onChange={(e) => form.edit({ name: e.target.value })}
            />
          </label>
          <details className="k-answer-options" open={options} onToggle={(e) => expand(e.currentTarget.open)}>
            <summary data-tip="调整本库问答要求和单次引用上限">问答要求与引用</summary>
            <label>
              问答要求
              <Textarea
                rows={5}
                placeholder="例如，保留术语原文，注明冲突信息的来源和日期。"
                {...form.input}
                maxLength={5000}
                value={config.rules}
                onChange={(e) => form.edit({ rules: e.target.value })}
              />
            </label>
            <label>
              单次引用上限（字符）
              <Input
                type="number"
                min={1000}
                max={20000}
                {...form.input}
                value={Number.isNaN(config.budget) ? '' : config.budget}
                onChange={(e) => form.edit({ budget: e.target.valueAsNumber })}
              />
            </label>
            <Btn tip="恢复问答要求与引用默认值" onClick={() => form.edit({ rules: '', budget: 6000 }, true)}>
              恢复默认
            </Btn>
          </details>
          <label>
            <input
              type="checkbox"
              checked={!!config.model || authorize}
              onChange={(e) => {
                review(e.target.checked)
                if (!e.target.checked && config.model) form.edit({ model: false }, true)
              }}
            />{' '}
            允许使用 DSH 默认模型回答库内提问
          </label>
          <p className="k-hint">
            开启后，提问时会把问题、问答要求和命中的资料发送至当前 DSH
            模型提供商，可能产生费用。关闭时仅在本地提取片段。
          </p>
          <ModelConsent
            grant={config.model}
            current={lib.currentModel}
            review={authorize}
            purpose="问答"
            confirm={(model) => {
              review(false)
              form.edit({ model }, true)
            }}
          />
          {form.feedback()}
          <div className="k-inline">
            <Btn tip="移除知识库并撤销授权" className="k-danger" onClick={() => show(true)}>
              <Trash2 />
              移除知识库
            </Btn>
          </div>
          <Preferences call={call} scope="library" />
          {del && (
            <NameDialog
              title="输入库名以确认移除"
              label="移除"
              description="停止同步并撤销授权。托管资料移入回收站，保留 30 天。同步资料将清退，外部原件和导出文件不受影响。"
              close={() => show(false)}
              save={async (name) => {
                await call('library.delete', { name, expectedRevision: form.base.version })
                removed()
              }}
            />
          )}
        </>
      ) : tab === '使用权限' ? (
        <Session {...props} />
      ) : tab === '外部连接' ? (
        <Connections {...props} />
      ) : tab === '检索与处理' || tab === '重排' ? (
        <RetrievalSettings {...props} advanced={tab === '重排'} />
      ) : tab === '手动资料与图片' ? (
        <Processing call={call} sourceId="manual" refresh={refresh} costs={() => set('模型与外发')} />
      ) : tab === '数据管理' ? (
        <>
          <div className="k-inline">
            <Btn tip="打开托管资料回收站" onClick={props.trash}>
              <Trash2 />
              托管资料回收站
            </Btn>
            <span className="k-hint">默认保留 30 天</span>
            <Btn tip="查看所有知识库的空间和存储目录" onClick={() => set('存储空间')}>
              空间明细
            </Btn>
          </div>
          <Storage
            section="library"
            openLibrary={props.openLibrary}
            call={props.storageCall}
            libraryId={lib.id}
            pickDirectory={props.pickDirectory}
            epoch={props.epoch}
            refresh={refresh}
            notify={notify}
          />
        </>
      ) : tab === 'XERJ' ? (
        <Engine {...props} />
      ) : tab === 'CodeGraph' ? (
        <CodeGraphSettings {...props} />
      ) : tab === '诊断与记录' ? (
        <>
          <Diagnostics call={call} about={false} jump={set} />
          <h3>本库操作记录</h3>
          <Log {...props} />
        </>
      ) : (
        <GlobalSection {...props} tab={tab} set={set} />
      )}
    </div>
  )
}
