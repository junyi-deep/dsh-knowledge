import { useId, useState } from 'react'
import { RefreshCw, Settings2, TriangleAlert } from 'lucide-react'
import { Btn, Input } from '../ui'
import { useData, type Shared } from './common'
import type { DownloadNetwork as Network, NetworkPreferences } from '../search/download-network'

type Status = Awaited<ReturnType<NetworkPreferences['detail']>>
const names = { system: '系统代理', http: 'HTTP 代理', direct: '无代理' }

export function DownloadNetwork({ settings, open }: { settings?: Network; open: () => void }) {
  return (
    <Btn className="k-download-network" tip="打开组件下载网络设置" onClick={open}>
      <Settings2 />
      {settings ? (
        <span>
          {names[settings.mode]} ·{' '}
          {settings.ignoreTls ? <span className="k-danger">忽略证书校验</span> : '校验证书'}
        </span>
      ) : (
        '网络设置'
      )}
    </Btn>
  )
}

function Switch({
  name,
  hint,
  checked,
  disabled,
  toggle,
  description,
}: {
  name: string
  hint: string
  checked: boolean
  disabled: boolean
  toggle: () => void
  description?: string
}) {
  return (
    <Btn
      role="switch"
      className="k-network-switch"
      tip={hint}
      aria-label={name}
      aria-checked={checked}
      aria-describedby={description}
      disabled={disabled}
      disabledReason="正在处理网络设置"
      onClick={toggle}
    >
      {name}
      <span aria-hidden="true" />
    </Btn>
  )
}

export function NetworkSettings({ call, notify }: Pick<Shared, 'call' | 'notify'>) {
  const [retry, reload] = useState(0)
  const { value, error } = useData(call, 'network.get', {}, retry)
  if (error)
    return (
      <div className="k-inline">
        <span className="k-danger" role="alert">
          {error}
        </span>
        <Btn tip="重新读取网络设置" onClick={() => reload((n) => n + 1)}>
          重试
        </Btn>
      </div>
    )
  if (!value) return <span role="status">正在读取网络设置…</span>
  return <NetworkForm initial={value} call={call} notify={notify} />
}

function NetworkForm({ initial, call, notify }: Pick<Shared, 'call' | 'notify'> & { initial: Status }) {
  const [saved, store] = useState(initial)
  const [mode, setMode] = useState(initial.mode)
  const [last, remember] = useState<'system' | 'http'>(initial.mode === 'http' ? 'http' : 'system')
  const [proxy, address] = useState(initial.proxy)
  const [ignoreTls, ignore] = useState(initial.ignoreTls)
  const [busy, wait] = useState<'read' | 'write'>()
  const [error, warn] = useState('')
  const certificateId = useId()
  const helpId = useId()
  const update = async (action: 'read' | 'write') => {
    if (busy) return
    wait(action)
    warn('')
    try {
      if (action === 'read') {
        const result: Status = await call('network.get', {})
        store({ ...saved, system: result.system })
        return
      }
      let url = saved.proxy
      if (mode === 'http') {
        const input = proxy.trim()
        if (!input || input.includes('@'))
          throw Error('请填写 HTTP 代理地址和端口，地址中不能包含账号或密码。')
        url = input.includes('://') ? input : 'http://' + input
      }
      const result: Status = await call('network.set', { mode, proxy: url, ignoreTls })
      store(result)
      address(result.proxy)
      notify('网络设置已保存')
    } catch (e: any) {
      warn(e.message || '网络设置更新失败，请重试。')
    } finally {
      wait(undefined)
    }
  }
  const { system } = saved
  return (
    <div className="k-network">
      <div>
        <h3>组件下载</h3>
        <p className="k-hint">
          所有知识库共用。用于下载本机 XERJ、模型和 CodeGraph，保存后在下次下载时生效。
        </p>
        {saved.error && (
          <p role="alert" className="k-danger">
            {saved.error}
          </p>
        )}
      </div>
      <section>
        <Switch
          name="使用代理"
          hint={mode === 'direct' ? '开启组件下载代理' : '关闭代理，直接下载组件'}
          checked={mode !== 'direct'}
          disabled={!!busy}
          toggle={() => {
            warn('')
            setMode(mode === 'direct' ? last : 'direct')
          }}
        />
        {mode === 'direct' ? (
          <p className="k-hint">不使用代理，直接连接下载站点。</p>
        ) : (
          <>
            <div className="k-inline k-network-modes" role="group" aria-label="代理类型">
              {(['system', 'http'] as const).map((m) => (
                <Btn
                  key={m}
                  tip={'使用' + (m === 'http' ? ' ' : '') + names[m]}
                  aria-pressed={m === mode}
                  disabled={!!busy}
                  disabledReason="正在处理网络设置"
                  onClick={() => {
                    warn('')
                    remember(m)
                    setMode(m)
                  }}
                >
                  {names[m]}
                </Btn>
              ))}
            </div>
            {mode === 'system' ? (
              <div className="k-inline k-network-detect">
                <span role="status" className={system.status === 'error' ? 'k-danger' : 'k-hint'}>
                  {busy === 'read' ? '正在检测系统代理…' : system.detail}
                </span>
                <Btn
                  tip="重新检测系统代理"
                  className="icon"
                  disabled={!!busy}
                  disabledReason="正在处理网络设置"
                  onClick={() => void update('read')}
                >
                  <RefreshCw />
                </Btn>
              </div>
            ) : (
              <label>
                HTTP 代理地址
                <Input
                  aria-label="HTTP 代理地址"
                  aria-describedby={helpId}
                  placeholder="http://127.0.0.1:7890"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={1024}
                  disabled={!!busy}
                  value={proxy}
                  onChange={(e) => {
                    warn('')
                    address(e.target.value)
                  }}
                />
                <span id={helpId} className="k-hint">
                  填写主机名和端口即可。请勿填写账号或密码。
                </span>
              </label>
            )}
          </>
        )}
      </section>
      <section>
        <Switch
          name="忽略证书校验"
          hint={ignoreTls ? '恢复 HTTPS 证书校验' : '跳过组件下载的 HTTPS 证书校验'}
          checked={ignoreTls}
          disabled={!!busy}
          description={certificateId}
          toggle={() => {
            warn('')
            ignore(!ignoreTls)
          }}
        />
        <p id={certificateId} className={ignoreTls ? 'k-danger k-network-warning' : 'k-hint'}>
          {ignoreTls ? (
            <>
              <TriangleAlert aria-hidden="true" />
              <span>无法验证下载站点的身份。仅下载内置 SHA-256 校验值的组件。关闭开关可恢复证书校验。</span>
            </>
          ) : (
            '下载时验证 HTTPS 证书，并核对组件的 SHA-256 校验值。'
          )}
        </p>
      </section>
      {error && (
        <span role="alert" className="k-danger">
          {error}
        </span>
      )}
      <div className="k-inline">
        <Btn
          tip="保存网络设置"
          className="primary"
          disabled={!!busy}
          disabledReason="正在处理网络设置"
          onClick={() => void update('write')}
        >
          {busy === 'write' ? '正在保存…' : '保存网络设置'}
        </Btn>
      </div>
    </div>
  )
}
