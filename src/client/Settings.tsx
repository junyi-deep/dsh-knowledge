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
function Session({ call, refresh, epoch, sessionId, lib }: Shared & { sessionId?: string }) {
  const [id, set] = useState(sessionId || ''),
    [q, query] = useState('')
  const {
    items,
    pager,
    page,
    loading,
    error: listError,
  } = usePages(call, 'session.list', { query: q, limit: 20 }, epoch)
  const { value, error } = useData(call, id ? 'grant.get' : '', { sessionId: id }, epoch)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<{
    session: string
    version: number
    choice: ReturnType<typeof selected>
  }>()
  const raw = edit?.session === id && edit.version === value?.version ? edit.choice : selected(value)
  useEffect(() => {
    if (sessionId) set(sessionId)
  }, [sessionId])
  async function save(revoke = false) {
    setBusy(true)
    try {
      await call('grant.set', {
        sessionId: id,
        raw: revoke ? null : serialize(raw),
        expectedRevision: value.version,
      })
      setEdit(undefined)
      refresh()
    } finally {
      setBusy(false)
    }
  }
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
          {error ? (
            <span role="alert">{error}</span>
          ) : !value ? (
            <span role="status">正在读取权限…</span>
          ) : (
            <div className="k-session-access">
              {value.raw && ['priority', 'manual'].includes(value.mode) && (
                <div className="k-inline">
                  <span className="k-hint">
                    此会话沿用旧设置，{value.mode === 'manual' ? '仅按需检索' : '优先检索资料'}。
                  </span>
                  <Save
                    className=""
                    tip="恢复此会话的智能检索"
                    run={async () => {
                      await call('grant.mode', { sessionId: id, mode: 'smart' })
                      refresh()
                    }}
                  >
                    恢复智能检索
                  </Save>
                </div>
              )}
              {!!value.picked?.length && (
                <p className="k-hint">
                  输入框另有 {value.picked.length} 项选择，可在会话中逐项移出。「撤销全部」同时撤销这些选择。
                </p>
              )}
              <ScopePicker
                value={raw}
                call={call}
                busy={busy}
                onChange={(choice) => !busy && setEdit({ session: id, version: value.version, choice })}
              />
              <p className="k-hint">
                {raw.includeCode
                  ? '已纳入的源码片段可能发送给会话模型。'
                  : '此处的授权仅含文档，单独选择的源码不受此开关影响。'}
              </p>
              <div className="k-inline">
                <Save
                  tip="保存会话权限"
                  run={async () => {
                    if (busy) return
                    if (!serialize(raw)) throw Error('请选择知识库、知识源或标签')
                    await save()
                  }}
                >
                  保存权限
                </Save>
                {value.raw && (
                  <Save
                    className=""
                    tip="撤销当前会话对本库的全部权限"
                    run={async () => {
                      if (!busy) await save(true)
                    }}
                  >
                    撤销全部
                  </Save>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="k-settings-list scroll" key={page}>
        {items.map((i) => (
          <Btn
            key={i.id}
            className="nav"
            tip={'设置「' + i.name + '」的知识库权限'}
            aria-pressed={i.id === id}
            disabled={busy}
            disabledReason="正在更新权限"
            onClick={() => {
              setEdit(undefined)
              set(i.id)
            }}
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
  call,
  library,
  close,
  save,
}: {
  library: string
  close: () => void
  call: Call
  save: (name: string, access: Permission, raw: Row) => Promise<void>
}) {
  const group = useId()
  const [access, setAccess] = useState<Permission>('read')
  const [raw, setRaw] = useState(selected(undefined))
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)
  const manage = access === 'manage'
  return (
    <Modal
      title="新建连接"
      description={
        '授权外部 Agent 访问「' + library + '」内所选资料。片段可能发送给外部模型。连接长期有效，可随时撤销。'
      }
      close={() => !pending && close()}
    >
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
          tip="创建"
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
          创建
        </Save>
      </footer>
    </Modal>
  )
}

function ClientConfig({
  call,
  row,
  bin,
  file,
  notify,
}: { bin: string; file: string; call: Call; row: Row } & Pick<Shared, 'notify'>) {
  const [target, setTarget] = useState('Claude Code')
  const server = 'knowledge_' + row.id.replaceAll('-', '').slice(0, 12)
  const [status, report] = useState('')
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
        {row.raw?.includeCode ? '含已纳入的源码' : '不含源码，需新建连接以授权源码'}
      </p>
      {row.access === 'manage' && <p className="k-hint">{permission.hint}请保管好连接文件。</p>}
      <div className="k-inline">
        <Save
          className=""
          tip="测试连接"
          run={async () => {
            report('')
            const test = await call('connection.test', { id: row.id })
            const current = (await call('connection.list')).items.find((r: Row) => r.id === row.id)
            report(
              '宿主可达 · ' +
                (current?.lastCall ? '客户端已调用' : '尚未收到客户端调用') +
                (test.readable ? '' : ' · 当前范围无可读资料'),
            )
          }}
        >
          测试连接
        </Save>
        <span role="status" className="k-hint">
          {status ||
            (row.lastCall ? '客户端已调用 · ' + date(row.lastCall) : '配置已生成 · 请在客户端完成接入')}
        </span>
      </div>
      <div className="k-tabs">
        {['Claude Code', 'Codex', 'CLI'].map((label) => (
          <Btn
            key={label}
            tip={'查看' + label + '配置'}
            aria-pressed={target === label}
            onClick={() => setTarget(label)}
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
  const [create, show] = useState(false),
    [active, select] = useState('')
  return (
    <>
      <p className="k-hint">连接需要 DSH 保持运行。连接文件含访问凭据，请仅保留在本机。</p>
      <div className="k-inline">
        <Btn className="primary" tip="新建连接，默认只读，可选管理知识" onClick={() => show(true)}>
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
      {error && <span role="alert">{error}</span>}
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
                <ClientConfig call={call} row={r} bin={value.bin} file={r.file} notify={notify} />
              )}
            </div>
          )
        }}
      </Paged>
      {create && (
        <CreateConnection
          call={call}
          library={lib.name}
          close={() => show(false)}
          save={async (name, access, raw) => {
            const result = await call('connection.create', { name, access, raw })
            select(result.createdId ?? result.items[0].id)
            show(false)
            refresh()
          }}
        />
      )}
    </>
  )
}
function Engine({ call, epoch, refresh }: Shared) {
  const [note, inform] = useState('')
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
    inform('')
    if (op === 'index.config' && config.enabled && !config.includeRaw)
      throw Error('请先同意将本库原文用于索引')
    const r = await call(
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
    inform(r.error || r.activity ? '' : '索引状态已更新')
  }
  return (
    <>
      <h3>原文语义检索</h3>
      {note && !error && !value?.error && <span role="status">{note}</span>}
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
              <summary>索引日志（最近 {value.logs.length} 条）</summary>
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
                <Btn className="icon" tip="刷新索引状态" onClick={refresh}>
                  <RefreshCw />
                </Btn>
              </div>
            </>
          )}
        </>
      )}
    </>
  )
}
function Access(props: Shared & { sessionId?: string }) {
  const [tab, set] = useState('DSH 会话')
  useEffect(() => {
    if (props.sessionId) set('DSH 会话')
  }, [props.sessionId])
  return (
    <>
      <Tabs tab={tab} set={set} names={['DSH 会话', 'CLI 与 MCP']} />
      {tab === 'DSH 会话' ? <Session {...props} /> : <Connections {...props} />}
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
export function Settings(
  props: Shared &
    Pick<PanelProps, 'pickDirectory'> & {
      removed: () => void
      trash: () => void
      storageCall: Call
      openLibrary?: (id: string) => void
      initialTab?: string
      sessionId?: string
    },
) {
  const { lib, call, notify, refresh, removed } = props
  const form = useAutosave(props, basic, librarySnapshot(lib))
  const config = form.value
  const [tab, set] = useState(props.initialTab || '基本信息'),
    [del, show] = useState(false)
  const pluginTabs = ['通用偏好', '模型与费用', '存储与迁移', '高级']
  const plugin = pluginTabs.includes(tab)
  const group = plugin ? tab : ['手动资料与图片', 'XERJ', 'CodeGraph'].includes(tab) ? '检索与处理' : tab
  return (
    <div className="k-settings scroll">
      <div className="k-inline k-settings-scope">
        <strong className="k-truncate">{plugin ? '插件 · 全部知识库' : '本库 · ' + lib.name}</strong>
        <Btn
          tip={plugin ? '查看本库设置' : '查看插件设置'}
          onClick={() => set(plugin ? '基本信息' : '通用偏好')}
        >
          {plugin ? '本库设置' : '插件设置'}
        </Btn>
      </div>
      <Tabs
        names={plugin ? pluginTabs : ['基本信息', '使用权限', '检索与处理', '数据管理', '操作记录']}
        tab={group}
        set={set}
      />
      {group === '检索与处理' && (
        <div className="k-tabs">
          {Object.entries({
            检索与处理: '检索方式',
            手动资料与图片: '手动资料与图片',
            XERJ: '语义检索',
            CodeGraph: '代码关系分析',
          }).map(([key, text]) => (
            <Btn key={key} tip={'查看' + text} aria-pressed={tab === key} onClick={() => set(key)}>
              {text}
            </Btn>
          ))}
        </div>
      )}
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
          <label>
            <input
              type="checkbox"
              checked={!!config.model}
              onChange={(e) => form.edit({ model: e.target.checked }, true)}
            />{' '}
            允许使用 DSH 默认模型回答库内提问
          </label>
          <p className="k-hint">
            开启后，提问时会把问题、问答要求和命中的资料发送至当前 DSH
            模型提供商，可能产生费用。关闭时仅在本地提取片段。
          </p>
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
        <Access {...props} />
      ) : tab === '检索与处理' ? (
        <RetrievalSettings {...props} />
      ) : tab === '手动资料与图片' ? (
        <Processing call={call} sourceId="manual" refresh={refresh} costs={() => set('模型与费用')} />
      ) : tab === '通用偏好' ? (
        <>
          <p className="k-hint">同类来源共用这些偏好。本库设置、来源例外优先生效。</p>
          <Preferences call={call} scope="type" />
        </>
      ) : tab === '模型与费用' ? (
        <>
          <ModelCosts call={call} library={lib.name} />
          <Btn tip="查看本库手动资料与图片" onClick={() => set('手动资料与图片')}>
            本库手动资料与图片
          </Btn>
        </>
      ) : tab === '数据管理' || tab === '存储与迁移' ? (
        <>
          {!plugin && (
            <div className="k-inline">
              <Btn tip="打开托管资料回收站" onClick={props.trash}>
                <Trash2 />
                托管资料回收站
              </Btn>
              <span className="k-hint">默认保留 30 天</span>
              <Btn tip="查看所有知识库的空间和存储目录" onClick={() => set('存储与迁移')}>
                空间明细
              </Btn>
            </div>
          )}
          <Storage
            section={plugin ? 'plugin' : 'library'}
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
      ) : tab === '高级' ? (
        <NetworkSettings {...props} />
      ) : (
        <Log {...props} />
      )}
    </div>
  )
}
