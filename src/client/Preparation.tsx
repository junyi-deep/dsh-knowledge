import { Activity, useState, useEffect, useRef, type ReactNode } from 'react'
import { Download, ArrowLeft, Square, Pause, RefreshCw, PackageOpen } from 'lucide-react'
import { Btn, Modal } from '../ui'
import { DownloadNetwork, NetworkSettings } from './Network'
import type { Call, Row } from './common'

const mib = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MiB'
export function Prepared({
  call,
  active = true,
  close,
  children,
}: {
  call: Call
  active?: boolean
  close?: () => void
  children: ReactNode
}) {
  const picker = useRef<HTMLInputElement>(null)
  const transfer = useRef(false)
  const [state, set] = useState<Row>()
  const [opened, markOpened] = useState(false)
  const [network, show] = useState(false)
  const [error, warn] = useState('')
  const [cycle, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const control = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      const next = await call('components.status', {}, control.signal).catch((e) => ({ error: e.message }))
      if (control.signal.aborted) return
      if (next.ready) markOpened(true)
      set(next)
      timer = setTimeout(check, next.ready ? 1700 : 600)
    }
    void check()
    return () => {
      control.abort()
      clearTimeout(timer)
    }
  }, [call, active, cycle])
  const title = '准备知识库组件'
  async function upload(file?: File) {
    if (!file || transfer.current || state?.busy) return
    transfer.current = true
    warn('')
    try {
      const { token } = await call('components.offline', { size: file.size })
      const step = 192 * 1024
      for (let offset = 0; offset < file.size && transfer.current; offset += step) {
        const bytes = new Uint8Array(await file.slice(offset, offset + step).arrayBuffer())
        let chunk = ''
        for (let j = 0; j < bytes.length; j += 8192)
          chunk += String.fromCharCode(...bytes.subarray(j, j + 8192))
        await call('components.chunk', { token, offset, data: btoa(chunk) })
      }
    } catch (e: any) {
      if (transfer.current) warn(e.message)
    } finally {
      transfer.current = false
      tick((n) => n + 1)
    }
  }
  async function act(action: 'install' | 'cancel' | 'recheck') {
    if (action === 'cancel') transfer.current = false
    warn('')
    try {
      await call('components.' + action, { confirmed: action === 'install' })
      tick((n) => n + 1)
    } catch (e: any) {
      warn(e.message)
    }
  }
  const failure = error || state?.error
  const reselect = state?.offline && !!failure
  const body = (
    <section
      className="k-prep"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void upload(e.dataTransfer.files[0])
      }}
    >
      {network ? (
        <>
          <Btn tip="返回组件准备" onClick={() => show(false)}>
            <ArrowLeft />
            返回
          </Btn>
          <NetworkSettings
            call={call}
            onSaved={() => {
              show(false)
              tick((n) => n + 1)
            }}
          />
        </>
      ) : (
        <>
          <p>本机 XERJ 和 MiniLM 用于语义检索，CodeGraph 用于分析代码关系。所有知识库共用，不上传资料。</p>
          <p className="k-hint">
            {state?.platform}
            {state?.remaining > 0 && !state?.busy ? ' · 需下载 ' + mib(state!.remaining) : ''}
            {state?.required > 0 && !state?.busy ? ' · 预留 ' + mib(state!.required) : ''}
          </p>
          {failure && (
            <p role="alert" className="k-danger">
              {failure}
              {state?.retrying ? ' · 稍后自动重试' : ''}
            </p>
          )}
          {(!state || state.busy || state.paused) && (
            <div role="status">
              {state?.phase || (state?.paused ? '下载已暂停，已保留 ' + mib(state.bytes) : '正在检查组件…')}
              {state?.busy && state.total > 0 && (
                <>
                  {' '}
                  · {mib(state.bytes)}
                  <progress aria-label="组件下载进度" max={state.total} value={state.bytes} />
                </>
              )}
            </div>
          )}
          {state && (
            <div className="k-inline">
              {state.busy ? (
                state.downloading ? (
                  <Btn tip="暂停组件下载" onClick={() => void act('cancel')}>
                    <Pause />
                    暂停下载
                  </Btn>
                ) : (
                  <Btn tip="取消组件安装" onClick={() => void act('cancel')}>
                    <Square />
                    取消安装
                  </Btn>
                )
              ) : (
                <Btn
                  className={reselect ? undefined : 'primary'}
                  tip="下载并安装知识库组件"
                  disabled={state.supported === false}
                  disabledReason="此设备暂不支持安装"
                  onClick={() => void act('install')}
                >
                  {failure && !reselect ? <RefreshCw /> : <Download />}
                  {failure && !reselect ? '重试安装' : state.paused ? '继续安装' : '下载并安装'}
                </Btn>
              )}
              {!state.busy && (
                <Btn
                  className={reselect ? 'primary' : undefined}
                  tip={reselect ? '重新选择离线组件包' : '选择离线组件包'}
                  onClick={() => picker.current?.click()}
                >
                  <PackageOpen />
                  {reselect ? '重新选包' : '离线安装'}
                </Btn>
              )}
              <input
                hidden
                type="file"
                accept=".zip"
                ref={picker}
                onChange={(e) => {
                  void upload(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              {!state.busy && (
                <Btn tip="重新检测本机组件" onClick={() => void act('recheck')}>
                  <RefreshCw />
                  重新检测
                </Btn>
              )}
              <DownloadNetwork settings={state.network} open={() => show(true)} />
            </div>
          )}
          <p className="k-hint">
            下载即授权从 GitHub 和 Hugging Face
            获取并自动修复本版组件。也可拖入本平台离线包。关闭后可继续对话。
          </p>
        </>
      )}
    </section>
  )
  return (
    <>
      {opened && <Activity mode={state?.ready ? 'visible' : 'hidden'}>{children}</Activity>}
      {state &&
        !state.ready &&
        (close ? (
          <Modal title={title} className="k-prep-modal" close={close}>
            {body}
          </Modal>
        ) : (
          <div className="dsk-root">
            <main className="k-prep-page scroll">
              <section>
                <h2>{title}</h2>
                {body}
              </section>
            </main>
          </div>
        ))}
    </>
  )
}
