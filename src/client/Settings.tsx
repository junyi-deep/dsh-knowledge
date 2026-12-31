import { useState, useEffect, useId } from 'react'
import { Copy, Download, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Btn, Input, Modal, Textarea } from '../ui'
import { RetrievalSettings } from './RetrievalSettings'
import { Processing } from './Processing'
import { Storage } from './Storage'
import { DownloadNetwork, NetworkSettings } from './Network'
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
              <ScopePicker
                value={raw}
                call={call}
                busy={busy}
                onChange={(choice) => !busy && setEdit({ session: id, version: value.version, choice })}
              />
              <p className="k-hint">
                {raw.includeCode
                  ? '已纳入的源码片段可能发送给会话模型。'
                  : '当前仅授权文档，勾选后保存即可读取源码。'}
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
        <Btn tip="放弃并关闭" disabled={pending} onClick={close}>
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
function Engine({ call, epoch, refresh, notify, network }: Shared & { network: () => void }) {
  const { value, error } = useEngineStatus(call, 'index.status', epoch)
  const [cfg, set] = useState<Row>({})
  const { value: local, error: problem, reload } = useEngineStatus(call, 'index.local', epoch)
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
  const install = async (cancel: boolean) => {
    reload(
      await call(cancel ? 'index.cancel' : 'index.install', {
        confirmed: !cancel,
        repair: !!local?.installed,
      }),
    )
  }
  const save = async (op: string) => {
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
    notify(r.activity ? '索引任务已在后台运行' : r.error || '索引状态已更新')
  }
  return (
    <>
      <h3>原文语义检索</h3>
      <p className="k-hint">不启用 XERJ 也能全文检索和查看图谱。启用后仅为当前库建立语义索引。</p>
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
              本机安装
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
                    {local.external && !local.installed && (
                      <p className="k-hint">
                        已检测到本机 XERJ · {local.externalPath}
                        。如服务已启动，可切换至「已有服务」。插件管理的引擎与模型使用独立副本。
                      </p>
                    )}
                    {local.phase ? (
                      <div className="k-inline">
                        <span role="status">
                          后台安装中，切换页面后将继续 · {local.phase} · {(local.bytes / 1048576).toFixed(1)}{' '}
                          MiB
                        </span>
                        <Save className="" tip="取消本次安装" run={() => install(true)}>
                          取消安装
                        </Save>
                      </div>
                    ) : !local.supported ? (
                      <p>当前系统缺少支持的安装包或 tar 解压工具，请连接已有服务。</p>
                    ) : (
                      <>
                        <strong>
                          {local.installed ? '插件已安装' : '插件独立副本未安装'} · XERJ {local.version}
                        </strong>
                        {!local.installed && (
                          <p className="k-hint">
                            从 GitHub 和 Hugging Face 下载引擎与 MiniLM 模型，约 125
                            MB。校验后安装到本机，不上传资料。安装后可在下方启用。
                          </p>
                        )}
                        <p className="k-hint" style={{ overflowWrap: 'anywhere' }}>
                          {local.folder}
                        </p>
                        {(!local.installed || (!local.running && local.error)) && (
                          <div className="k-inline k-download-actions">
                            <DownloadNetwork settings={local.network} open={network} />
                            <Save tip="下载并校验 XERJ 与本机模型" run={() => install(false)}>
                              <Download />
                              {local.installed ? '重新安装' : local.external ? '安装独立副本' : '一键安装'}
                            </Save>
                          </div>
                        )}
                      </>
                    )}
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
                停用或切换服务不会删除已有索引副本。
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
                      tip="重试未完成的索引任务"
                      run={() => save('index.sync')}
                    >
                      <RefreshCw />
                      同步
                    </Save>
                    <Save
                      className=""
                      disabled={!!value.activity}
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
export function Access(props: Shared & { sessionId?: string }) {
  const [tab, set] = useState('DSH 会话')
  useEffect(() => {
    if (props.sessionId) set('DSH 会话')
  }, [props.sessionId])
  return (
    <div className="k-settings scroll">
      <Tabs tab={tab} set={set} names={['DSH 会话', 'CLI 与 MCP']} />
      {tab === 'DSH 会话' ? <Session {...props} /> : <Connections {...props} />}
    </div>
  )
}
function Backups({ call, epoch, refresh }: Shared) {
  const { value, error } = useData(call, 'backup.list', {}, epoch)
  const [restore, set] = useState('')
  return (
    <>
      <p className="k-hint">
        备份包含当前 DSH 配置下所有库的数据库和提取文本。原始文件、凭据和外部索引请单独备份。
      </p>
      <p className="k-hint">{value?.folder || error}</p>
      <Save
        tip="备份全部知识库并校验"
        run={async () => {
          await call('backup.create')
          refresh()
        }}
      >
        立即备份
      </Save>
      {value?.pending && (
        <>
          <p>重启 DSH 后将恢复选定备份。</p>
          <Save
            className=""
            tip="撤销下次启动时自动恢复的安排"
            run={async () => {
              await call('backup.cancel')
              refresh()
            }}
          >
            取消恢复
          </Save>
        </>
      )}
      <Paged key={value?.items[0]?.id} items={value?.items || []} size={10}>
        {(r: Row) => (
          <div className="k-setting" key={r.id}>
            <div>
              {new Date(r.ts).toLocaleString()} · {r.count} 个文件<p className="k-hint">{r.id}</p>
            </div>
            <Btn tip="准备恢复所有库" disabled={value.pending} onClick={() => set(r.id)}>
              恢复
            </Btn>
          </div>
        )}
      </Paged>
      {restore && (
        <Modal
          title="恢复全部知识库？"
          close={() => set('')}
          description="重启 DSH 后，所有库将回到此备份时间点。当前数据库会单独保留，授权、模型、索引与同步将停用。"
        >
          <Save
            tip="确认重启后恢复"
            run={async () => {
              await call('backup.restore', { id: restore, confirmed: true })
              set('')
              refresh()
            }}
          >
            确认恢复
          </Save>
        </Modal>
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
          <Btn tip="返回较新的记录" disabled={!stack.length} onClick={() => set(stack.slice(0, -1))}>
            上一页
          </Btn>
          <Btn tip="查询更早的记录" disabled={!next} onClick={() => set([...stack, items.at(-1).id])}>
            下一页
          </Btn>
        </div>
      )}
    </>
  )
}
export function Settings(
  props: Shared &
    Pick<PanelProps, 'pickDirectory'> & { removed: () => void; storageCall: Call; initialTab?: string },
) {
  const { lib, call, notify, refresh, removed } = props
  const [tab, set] = useState(props.initialTab || '常规'),
    [config, edit] = useState(lib),
    [del, show] = useState(false)
  return (
    <div className="k-settings scroll">
      <Tabs
        names={[
          '常规',
          '检索设置',
          '手动资料与图片',
          '存储管理',
          'XERJ',
          'CodeGraph',
          '网络',
          '备份与恢复',
          '操作记录',
        ]}
        tab={tab}
        set={set}
      />
      {tab === '常规' ? (
        <>
          <label>
            知识库名称
            <Input
              value={config.name}
              maxLength={64}
              onChange={(e) => edit({ ...config, name: e.target.value })}
            />
          </label>
          <label>
            问答要求
            <Textarea
              rows={5}
              placeholder="例如，保留术语原文，注明冲突信息的来源和日期。"
              value={config.rules}
              onChange={(e) => edit({ ...config, rules: e.target.value })}
            />
          </label>
          <label>
            单次引用上限（字符）
            <Input
              type="number"
              min={1000}
              max={20000}
              value={config.budget}
              onChange={(e) => edit({ ...config, budget: e.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!config.model}
              onChange={(e) => edit({ ...config, model: e.target.checked })}
            />{' '}
            使用 DSH 默认模型回答库内提问
          </label>
          <p className="k-hint">
            开启后，提问时会把问题、问答要求和命中的资料发送至当前 DSH 模型提供商。关闭时仅在本地提取片段。
          </p>
          <div className="k-inline">
            <Save
              tip="保存本库设置"
              run={async () => {
                const data = await call('library.save', {
                  name: config.name,
                  rules: config.rules,
                  model: !!config.model,
                  budget: Number(config.budget),
                  expectedRevision: config.version,
                })
                edit(data)
                refresh()
                notify('设置已保存')
              }}
            >
              保存设置
            </Save>
            <Btn tip="移除知识库并撤销授权" className="k-danger" onClick={() => show(true)}>
              <Trash2 />
              移除知识库
            </Btn>
          </div>
          {del && (
            <NameDialog
              title="输入库名以确认移除"
              label="移除"
              description="停止同步并撤销授权。托管资料移入回收站，保留 30 天。同步资料将清退，外部原件和导出文件不受影响。"
              close={() => show(false)}
              save={async (name) => {
                await call('library.delete', { name, expectedRevision: lib.version })
                removed()
              }}
            />
          )}
        </>
      ) : tab === '检索设置' ? (
        <RetrievalSettings {...props} />
      ) : tab === '手动资料与图片' ? (
        <Processing call={call} sourceId="manual" refresh={refresh} />
      ) : tab === '存储管理' ? (
        <Storage
          call={props.storageCall}
          libraryId={lib.id}
          pickDirectory={props.pickDirectory}
          epoch={props.epoch}
          refresh={refresh}
          notify={notify}
        />
      ) : tab === 'XERJ' ? (
        <Engine {...props} network={() => set('网络')} />
      ) : tab === 'CodeGraph' ? (
        <CodeGraphSettings {...props} network={() => set('网络')} />
      ) : tab === '网络' ? (
        <NetworkSettings {...props} />
      ) : tab === '备份与恢复' ? (
        <Backups {...props} />
      ) : (
        <Log {...props} />
      )}
    </div>
  )
}
