import { useEffect, useState } from 'react'
import { Download, RefreshCw, Settings2 } from 'lucide-react'
import { Btn } from '../ui'
import { DownloadNetwork } from './Network'
import { Save, useData, useEngineStatus, type Row, type Shared } from './common'

export function CodeProgress({
  call,
  epoch,
  sourceId,
  enabled = true,
  settings,
}: Pick<Shared, 'call' | 'epoch'> & { sourceId?: string; enabled?: boolean; settings?: () => void }) {
  const [cycle, tick] = useState(0)
  const { value, error } = useData(call, 'code.status', { sourceId }, cycle + epoch)
  const [previous, remember] = useState<Row>()
  useEffect(() => {
    if (!value) return
    remember(value)
    if (!value.busy && (!value.pending || value.error || !enabled)) return
    const timer = setTimeout(() => tick((n) => n + 1), 1800)
    return () => clearTimeout(timer)
  }, [value, enabled])
  const status = value || previous
  const problem = error || (enabled && status?.error)
  return (
    <div className="k-code-progress">
      {status && (
        <span className="k-hint" role="status">
          {enabled
            ? (status.busy ? '建图中 ' : '已建图 ') +
              status.indexed +
              ' / ' +
              status.total +
              ' 份源码 · ' +
              status.symbols +
              ' 个符号 · ' +
              status.edges +
              ' 条关系'
            : '源码 ' + (status.files ?? status.total) + ' 份 · 未启用代码关系'}
          {enabled && status.files > status.total && ' · ' + (status.files - status.total) + ' 份未启用建图'}
        </span>
      )}
      {problem && (
        <span className="k-danger" role="alert">
          {problem}
        </span>
      )}
      {settings && enabled && problem && (
        <Btn tip="前往库设置，检查或安装 CodeGraph" onClick={settings}>
          <Settings2 />
          设置 CodeGraph
        </Btn>
      )}
    </div>
  )
}

export function CodeGraphSettings({
  call,
  epoch,
  network,
}: Pick<Shared, 'call' | 'epoch'> & { network: () => void }) {
  const { value: local, error, checking, reload } = useEngineStatus(call, 'codegraph.status', epoch)
  async function install(cancel: boolean) {
    const status = await call(
      cancel ? 'codegraph.cancel' : 'codegraph.install',
      cancel ? {} : { confirmed: true },
    )
    reload(status)
  }
  return (
    <>
      <div>
        <h3>代码关系</h3>
        <p className="k-hint">
          CodeGraph 在本机提取函数、类和静态调用关系。未安装时仍可按文件名和源码全文检索。
        </p>
      </div>
      <div className="k-setting k-code-engine">
        <div className="k-inline">
          <strong role="status">
            {checking || (!local && !error)
              ? '正在检测本机 CodeGraph…'
              : local?.phase
                ? '正在安装 CodeGraph，切换页面后将继续'
                : local?.available
                  ? (local.installed ? '插件已安装' : '已检测到本机组件') + ' · CodeGraph ' + local.version
                  : '未检测到可用的 CodeGraph'}
          </strong>
          <Btn
            tip="重新检测本机 CodeGraph"
            disabled={checking || !!local?.phase}
            className="icon ml-auto"
            onClick={() => reload()}
          >
            <RefreshCw />
          </Btn>
        </div>
        {local && (
          <>
            <p className="k-hint" style={{ overflowWrap: 'anywhere' }}>
              {local.externalPath || local.folder}
            </p>
            {!local.installed && !local.phase && (
              <p className="k-hint">
                {local.available
                  ? '可直接使用本机组件。也可单独安装插件管理的副本，安装后优先使用。'
                  : local.supported
                    ? '从 GitHub 下载并校验 CodeGraph ' +
                      local.version +
                      '，安装到插件管理的本机目录。所有知识库共用，安装时需至少 512 MiB 可用空间。'
                    : '当前系统暂不支持一键安装，请安装兼容的 CodeGraph 后重新检测。'}
              </p>
            )}
            <div className="k-inline k-download-actions">
              <DownloadNetwork settings={local.network} open={network} />
              {local.phase ? (
                <>
                  <span role="status">
                    {local.phase} · {(local.bytes / 1048576).toFixed(1)} MiB
                  </span>
                  <Save tip="取消安装 CodeGraph" className="" run={() => install(true)}>
                    取消安装
                  </Save>
                </>
              ) : (
                !local.installed &&
                local.supported && (
                  <Save
                    tip="下载并校验 CodeGraph"
                    className={local.available ? '' : 'primary'}
                    disabled={checking}
                    run={() => install(false)}
                  >
                    <Download />
                    {local.available ? '安装独立副本' : '一键安装'}
                  </Save>
                )
              )}
            </div>
          </>
        )}
        {!!(error || local?.error) && (
          <p className="k-danger" role="alert">
            {error || local?.error}
          </p>
        )}
      </div>
      <div>
        <h3>当前知识库</h3>
        <CodeProgress call={call} epoch={epoch} key={String(local?.available)} />
        <p className="k-hint">
          在「知识源」添加本地目录或 Git
          仓库。选择「自动识别」或「仅源码」，确认源码范围后同步。已导入的文档来源可在编辑时调整。
        </p>
      </div>
    </>
  )
}
