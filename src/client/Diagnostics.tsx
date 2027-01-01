import { useState } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import { Btn } from '../ui'
import { Save, useData, type Call } from './common'

// Only these display lines can be copied. Never include the active library,
// model, search endpoint, actor, event log, filesystem location or raw errors.
export function Diagnostics({
  call,
  about,
  jump,
}: {
  call: Call
  about: boolean
  jump: (tab: string) => void
}) {
  const [epoch, reload] = useState(0)
  const [checked, mark] = useState('')
  const [updates, update] = useState('')
  const runtime = useData(call, 'diagnostics.versions', {}, epoch)
  const components = useData(call, 'components.status', {}, epoch)
  const status = useData(call, 'diagnostics.status', {}, epoch)
  const refresh = () => reload((n) => n + 1)
  const problem = runtime.error || components.error || status.error
  if (problem)
    return (
      <div role="alert">
        {problem}
        <Btn tip="重新读取诊断状态" onClick={refresh}>
          重试
        </Btn>
      </div>
    )
  const info = runtime.value
  const v = components.value?.versions
  const s = status.value
  if (!info || !s || !components.value) return <span role="status">正在读取状态…</span>
  const index = s.index
  const tasks = [s.syncing && '同步', s.processing && '图片处理', s.analyzing && '代码分析'].filter(Boolean)
  const lines = [
    'DSH Knowledge ' + (info.version || '版本未知') + ' · 运行中',
    'DSH 内核 ' + (info.host || '版本未提供'),
    info.installed
      ? '插件已安装 ' + info.installed + (info.installed !== info.version ? ' · 与运行版本不同' : '')
      : '宿主未提供安装版本',
    'XERJ ' + (v?.xerj || '版本未知') + (s.xerj ? ' · 运行中' : ' · 已安装，按需启动'),
    '语义模型 ' + (v?.model || '版本未知') + (components.value.ready ? ' · 已验证' : ' · 待检测'),
    'CodeGraph ' + (v?.codegraph || '版本未知') + (s.codegraph ? ' · 运行中' : ' · 已安装，按需启动'),
    index
      ? '本库语义索引 · ' +
        (index.problem
          ? '需检查'
          : index.rebuilding
            ? '重建中'
            : index.ready
              ? '可用'
              : !index.enabled
                ? '未启用'
                : '等待索引') +
        ' · 已索引 ' +
        index.indexed +
        ' · 排队 ' +
        index.pending
      : '尚未选择知识库',
    '存储 · 数据卷可用 ' + s.freeMiB + ' MiB' + (s.storageWarning ? ' · 需检查' : ''),
    '后台任务 · ' +
      (tasks.length ? tasks.join('、') : '空闲') +
      (s.waiting ? ' · 等待处理 ' + s.waiting : ''),
  ]
  return (
    <>
      <section className="k-setting k-diagnostic">
        {lines.map((line, i) => (i === 0 ? <strong key={i}>{line}</strong> : <div key={i}>{line}</div>))}
      </section>
      <div className="k-inline">
        {about && (
          <Save
            className=""
            tip="检查插件更新"
            run={async () => {
              update('')
              update((await call('diagnostics.updates')).message)
            }}
          >
            检查更新
          </Save>
        )}
        <Save
          className=""
          tip="重新检测核心组件"
          run={async () => {
            mark('')
            if (!(await call('components.recheck')).ready) throw Error('组件尚未就绪，请查看准备进度。')
            mark(new Date().toLocaleTimeString())
            refresh()
          }}
        >
          <RefreshCw />
          重新检测
        </Save>
        <Save
          className=""
          tip="复制脱敏诊断"
          run={async () => {
            await navigator.clipboard.writeText(lines.join('\n'))
          }}
        >
          <Copy />
          复制脱敏诊断
        </Save>
        {index?.problem && (
          <Btn tip="查看本库索引问题" onClick={() => jump('XERJ')}>
            检查索引
          </Btn>
        )}
        {s.storageWarning && (
          <Btn tip="查看存储问题" onClick={() => jump('存储空间')}>
            检查存储
          </Btn>
        )}
      </div>
      {checked && (
        <span className="k-hint" role="status">
          最近检测 {checked}
        </span>
      )}
      {about && updates && <p role="status">{updates}</p>}
      {!about && <p className="k-hint">复制仅包含上方版本和状态，不含操作记录、路径或资料内容。</p>}
    </>
  )
}
