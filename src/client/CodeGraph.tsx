import { useEffect, useState } from 'react'
import { Settings2 } from 'lucide-react'
import { Btn } from '../ui'
import { useData, useEngineStatus, type Row, type Shared } from './common'

export function CodeProgress({
  call,
  epoch,
  sourceId,
  enabled = true,
  settings,
  diagnostics,
}: Pick<Shared, 'call' | 'epoch'> & {
  sourceId?: string
  enabled?: boolean
  diagnostics?: boolean
  settings?: () => void
}) {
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
              ' 份源码' +
              (diagnostics ? ' · ' + status.symbols + ' 个符号 · ' + status.edges + ' 条关系' : '')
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
        <Btn tip="前往库设置，查看代码关系进度" onClick={settings}>
          <Settings2 />
          设置 CodeGraph
        </Btn>
      )}
    </div>
  )
}

export function CodeGraphSettings({ call, epoch }: Pick<Shared, 'call' | 'epoch'>) {
  const { value: local, error } = useEngineStatus(call, 'codegraph.status', epoch)
  return (
    <>
      <div>
        <h3>代码关系</h3>
        <p className="k-hint">CodeGraph 在本机提取函数、类和静态调用关系。</p>
        {local && (
          <div className="k-setting">
            <strong>已验证 · CodeGraph {local.version}</strong>
            <p className="k-hint" style={{ overflowWrap: 'anywhere' }}>
              {local.folder}
            </p>
          </div>
        )}
        {error && (
          <p className="k-danger" role="alert">
            {error}
          </p>
        )}
      </div>
      <div>
        <h3>当前知识库</h3>
        <CodeProgress diagnostics call={call} epoch={epoch} key={String(local?.available)} />
        <p className="k-hint">
          在「知识源」添加本地目录或 Git
          仓库。选择「自动识别」或「仅源码」，确认源码范围后同步。已导入的文档来源可在编辑时调整。
        </p>
      </div>
    </>
  )
}
