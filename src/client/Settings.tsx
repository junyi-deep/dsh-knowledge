import { useState, useEffect, useId } from 'react'
import { ChevronDown, Copy, Download, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Btn, Input, Modal, Textarea } from '../ui'
import { Processing } from './Processing'
import { Storage } from './Storage'
import { ScopePicker, serialize, selected, scopeLabel, notifyGrants } from './Grant'
import {
  Choose,
  Save,
  NameDialog,
  useData,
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
  const { items, pager, loading } = usePages(call, 'session.list', { query: q, limit: 20 }, epoch)
  const { value, error } = useData(call, id ? 'grant.get' : '', { sessionId: id }, epoch)
  const [access, change] = useState('')
  const [raw, setRaw] = useState(selected(undefined))
  useEffect(() => {
    if (sessionId) set(sessionId)
  }, [sessionId])
  useEffect(() => {
    change('')
    setRaw(selected(value))
  }, [id, value])
  return (
    <>
      <p className="k-hint">
        为主会话单独设置「{lib.name}」的知识主题权限和原文范围。子会话不会继承，撤销后已进入对话的内容仍保留。
      </p>
      {id && (
        <div className="k-setting">
          <div>
            <strong>{items.find((i) => i.id === id)?.name || '已选会话'}</strong>
            <p className="k-hint">{id}</p>
          </div>
          {error && <span role="alert">{error}</span>}
          {value && (
            <div className="k-session-access">
              <label>
                已发布知识主题（{value.inventory?.pages ?? lib.pages} 篇可读）
                <select
                  data-tip="设置此会话的知识主题权限"
                  aria-label="会话权限"
                  value={access || value.access}
                  onChange={(e) => change(e.target.value)}
                >
                  <option value="off">未授权</option>
                  <option value="read">只读</option>
                  <option value="propose">读取并提议修改</option>
                </select>
              </label>
              {!(raw.documents.length + raw.sources.length) && (
                <p className="k-hint">
                  {value.inventory?.docs ? '本库有 ' + value.inventory.docs + ' 份可用原文。' : ''}
                  {value.inventory && !value.inventory.pages && (access || value.access) !== 'off'
                    ? '当前没有可读知识主题。请选择资料或知识源，让会话直接检索原文。'
                    : '知识主题权限不包含同步的原文。需要问文档时，请在下方单独选择。'}
                </p>
              )}
              <ScopePicker value={raw} call={call} onChange={setRaw} />
              <div className="k-inline">
                <Save
                  tip="保存会话权限"
                  run={async () => {
                    await call('grant.set', {
                      sessionId: id,
                      access: access || value.access,
                      raw: serialize(raw),
                      expectedRevision: value.version,
                    })
                    notifyGrants()
                    refresh()
                  }}
                >
                  保存权限
                </Save>
                {(value.access !== 'off' || value.raw) && (
                  <Save
                    className=""
                    tip="撤销当前会话对本库的全部权限"
                    run={async () => {
                      await call('grant.set', {
                        sessionId: id,
                        access: 'off',
                        expectedRevision: value.version,
                      })
                      notifyGrants()
                      refresh()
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
      <Filter query={q} set={query} hint="搜索 DSH 会话" />
      <div>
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
        {!loading && !items.length && <p className="k-hint">未找到会话，请先在 DSH 新建会话。</p>}
      </div>
      {pager}
    </>
  )
}
const permissions = {
  read: {
    label: '只读',
    hint: '可搜索、读取本库已发布的知识主题，查看直接关联的页面。',
  },
  manage: {
    label: '管理知识',
    hint: '含只读权限，可直接发布新知识主题，设置标签、分类和来源。已有页只能提交修改草稿，需审核后发布。不能删除知识或修改权限。',
  },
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
  const [raw, setRaw] = useState(selected(undefined))
  const [name, setName] = useState('')
  const [access, setAccess] = useState<Permission>('read')
  const [pending, setPending] = useState(false)
  const label = access === 'manage' ? '创建管理连接' : '创建'
  return (
    <Modal
      title="新建连接"
      description={'授权外部 Agent 访问「' + library + '」。连接长期有效，可随时撤销。'}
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
              type="radio"
              name={group}
              value={key}
              checked={access === key}
              aria-label={permissions[key].label}
              aria-describedby={group + key}
              onChange={() => setAccess(key)}
            />
            <span>
              {permissions[key].label}
              <span className="k-hint" id={group + key}>
                {permissions[key].hint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <ScopePicker value={raw} onChange={setRaw} call={call} />
      <footer>
        <Btn tip="放弃并关闭" disabled={pending} onClick={close}>
          取消
        </Btn>
        <Save
          tip={label}
          run={async () => {
            if (!name.trim()) throw new Error('请输入连接名称')
            setPending(true)
            try {
              await save(name.trim(), access, serialize(raw))
            } finally {
              setPending(false)
            }
          }}
        >
          {label}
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
  access,
  notify,
}: { bin: string; file: string; access: Permission; call: Call; row: Row } & Pick<Shared, 'notify'>) {
  const [target, setTarget] = useState('Claude Code')
  const manage = access === 'manage'
  const server = (manage ? 'knowledge_manage_' : 'knowledge_') + row.id.replaceAll('-', '').slice(0, 12)
  const [status, report] = useState('')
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
    target === 'CLI'
      ? '复制 CLI 命令'
      : manage
        ? '复制 ' + target + ' 管理配置'
        : target === 'Claude Code'
          ? '复制 MCP 配置'
          : '复制 Codex 配置'
  return (
    <section className="k-connection-code">
      <p>
        <strong>{permissions[access].label}</strong>
        {' · '}
        {target === 'CLI'
          ? '此命令仅查询。' + (manage ? '此连接文件仍可通过 MCP 发布新页，请勿共享。' : '')
          : permissions[access].hint}
      </p>
      <p className="k-hint">原文 · {scopeLabel(row)}</p>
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
          notify(
            target === 'CLI' ? 'CLI 命令已复制' : target + ' ' + permissions[access].label + '配置已复制',
          )
        }}
      >
        <Copy />
        {target === 'CLI' ? '复制命令' : manage ? '复制管理配置' : '复制配置'}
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
      <p className="k-hint">
        MCP 默认只读，选择「管理知识」可在本库直接发布新页。CLI 查询和离线快照均为只读。实时连接需要 DSH
        保持运行。连接文件含访问凭据，请仅保留在本机。
      </p>
      <div className="k-inline">
        <Btn className="primary" tip="新建连接，默认只读，可选管理知识" onClick={() => show(true)}>
          <Plus /> 新建连接
        </Btn>
        <Save
          className=""
          tip="下载已发布内容的独立副本，撤权后仍可使用"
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
          description="导出的是明文副本，不含原件。撤销权限后仍能读取，无法远程收回。"
        >
          <p>
            「{lib.name}」 · {snapshot.pages.length} 个已发布页 · {snapshot.sources.length} 条引文
          </p>
          <div className="k-choices scroll">
            {snapshot.pages.map((p: Row) => (
              <div key={p.id}>{p.name}</div>
            ))}
          </div>
          <p className="k-hint">请核对正文和引文中是否包含隐私、敏感路径或链接。</p>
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
      {value?.items.map((r: Row) => {
        const access = r.access === 'manage' ? 'manage' : 'read'
        const expired = r.status === 'expired'
        return (
          <div className="k-connection" key={r.id}>
            <div className="k-inline">
              {expired ? (
                <div className="k-connection-expired">
                  <span className="k-truncate">{r.name}</span>
                  <small>已失效 · 如需继续使用，请新建连接</small>
                </div>
              ) : (
                <Btn
                  className="nav"
                  tip={'查看 ' + r.name + ' 的接入配置'}
                  aria-pressed={active === r.id}
                  aria-description={permissions[access].label + '，长期有效'}
                  onClick={() => select(r.id)}
                >
                  <span className="k-truncate">{r.name}</span>
                  <strong data-access={access}>{permissions[access].label}</strong>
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
                call={call}
                row={r}
                bin={value.bin}
                file={r.file}
                access={access}
                notify={notify}
              />
            )}
          </div>
        )
      })}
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
function Engine({ call, epoch, refresh, notify }: Shared) {
  const { value, error } = useData(call, 'index.status', {}, epoch)
  const [cfg, set] = useState<Row>({})
  const config = { ...value, ...cfg }
  const save = async (op: string) => {
    const r = await call(
      op,
      op === 'index.config'
        ? {
            url: config.url,
            enabled: !!config.enabled,
            includeRaw: !!config.includeRaw,
            credentialRef: config.credentialRef,
          }
        : {},
    )
    set({})
    refresh()
    notify(r.error || '索引状态已更新')
  }
  return (
    <>
      <h3>语义检索与图谱索引</h3>
      <p className="k-hint">
        默认本地关键词检索。启用后向指定 XERJ
        实例写入已发布知识主题、分块和关联，原始资料需另行开启。停用后需在服务端清理已有副本。
      </p>
      {error && <span role="alert">{error}</span>}
      {value && (
        <>
          <p>
            {value.ready ? 'XERJ · ' + value.backend : '本地检索'} · 已索引 {value.indexed} · 排队{' '}
            {value.pending} {value.rebuilding ? ' · 重建中' : ''}
          </p>
          {value.error && <p className="k-danger">{value.error}</p>}
          <label>
            XERJ 地址
            <Input value={config.url} onChange={(e) => set({ ...cfg, url: e.target.value })} />
          </label>
          <label>
            DSH 凭据名称
            <Input
              value={config.credentialRef}
              placeholder="XERJ_API_KEY"
              onChange={(e) => set({ ...cfg, credentialRef: e.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!config.enabled}
              onChange={(e) => set({ ...cfg, enabled: e.target.checked })}
            />{' '}
            启用 XERJ
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!config.includeRaw}
              onChange={(e) => set({ ...cfg, includeRaw: e.target.checked })}
            />{' '}
            同时索引原始资料
          </label>
          <div className="k-inline">
            <Save tip="保存并连接索引服务" run={() => save('index.config')}>
              保存
            </Save>
            {value.enabled && (
              <>
                <Save className="" tip="重试未完成的索引任务" run={() => save('index.sync')}>
                  <RefreshCw />
                  同步
                </Save>
                <Save className="" tip="新建索引，成功后切换" run={() => save('index.rebuild')}>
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
        备份包含当前 DSH 配置下所有库的数据库、知识主题和提取文本。原始文件、凭据和外部索引请单独备份。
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
      {value?.items.map((r: Row) => (
        <div className="k-setting" key={r.id}>
          <div>
            {new Date(r.ts).toLocaleString()} · {r.count} 个文件<p className="k-hint">{r.id}</p>
          </div>
          <Btn tip="准备恢复所有库" disabled={value.pending} onClick={() => set(r.id)}>
            恢复
          </Btn>
        </div>
      ))}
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
  const { value, error } = useData(call, 'audit.list', { before: stack.at(-1), limit: 50 }, epoch)
  return (
    <>
      {error && <span>{error}</span>}
      {value?.items.map((r: Row) => (
        <div className="k-inline" key={r.id}>
          <span className="k-hint">{date(r.ts)}</span>
          {r.event}
          <span className="k-hint k-truncate">{r.subject}</span>
        </div>
      ))}
      <div className="k-inline">
        <Btn tip="返回较新的记录" disabled={!stack.length} onClick={() => set(stack.slice(0, -1))}>
          上一页
        </Btn>
        <Btn
          tip="查询更早的记录"
          disabled={value?.items.length !== 50}
          onClick={() => set([...stack, value.items.at(-1).id])}
        >
          下一页
        </Btn>
      </div>
    </>
  )
}
export function Settings(
  props: Shared & Pick<PanelProps, 'pickDirectory'> & { removed: () => void; storageCall: Call },
) {
  const { lib, call, notify, refresh, removed } = props
  const [tab, set] = useState('常规'),
    [config, edit] = useState(lib),
    [del, show] = useState(false)
  return (
    <div className="k-settings scroll">
      <Tabs
        names={['常规', '手动资料与图片', '存储管理', 'XERJ', '备份与恢复', '操作记录']}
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
            整理规则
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
            使用 DSH 默认模型整理与问答
          </label>
          <p className="k-hint">
            开启后，提问时会把问题、整理规则和命中的资料发送至当前 DSH 模型提供商。关闭时仅在本地提取片段。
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
              description="停止同步并撤销授权。库数据保留在本机，原件和已导出副本不受影响。"
              close={() => show(false)}
              save={async (name) => {
                await call('library.delete', { name, expectedRevision: lib.version })
                removed()
              }}
            />
          )}
        </>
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
        <Engine {...props} />
      ) : tab === '备份与恢复' ? (
        <Backups {...props} />
      ) : (
        <Log {...props} />
      )}
    </div>
  )
}
