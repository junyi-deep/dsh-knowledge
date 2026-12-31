import { useState, useEffect, type ReactNode } from 'react'
import { Download, ArrowLeft, Square, RefreshCw } from 'lucide-react'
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
  const [state, set] = useState<Row>()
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
      set(next)
      timer = setTimeout(check, next.ready ? 1700 : 600)
    }
    void check()
    return () => {
      control.abort()
      clearTimeout(timer)
    }
  }, [call, active, cycle])
  if (state?.ready) return children
  const title = '准备知识库组件'
  async function act(cancel = false) {
    warn('')
    try {
      await call(cancel ? 'components.cancel' : 'components.install', { confirmed: !cancel })
      tick((n) => n + 1)
    } catch (e: any) {
      warn(e.message)
    }
  }
  const failure = error || state?.error
  const body = (
    <section className="k-prep">
      {network ? (
        <>
          <Btn tip="返回组件准备" onClick={() => show(false)}>
            <ArrowLeft />
            返回
          </Btn>
          <NetworkSettings
            call={call}
            notify={() => {
              show(false)
              tick((n) => n + 1)
            }}
          />
        </>
      ) : (
        <>
          <p>本机 XERJ 和 MiniLM 用于语义检索，CodeGraph 用于分析代码关系。所有知识库共用，不上传资料。</p>
          <p className="k-hint">
            {state?.platform} {state?.total > 0 ? ' · 需下载 ' + mib(state!.total) : ''} · 请预留 3 GiB
            可用空间
          </p>
          {failure && (
            <p role="alert" className="k-danger">
              {failure}
              {state?.retrying ? ' · 稍后自动重试' : ''}
            </p>
          )}
          {(!state || state.busy || state.paused) && (
            <div role="status">
              {state?.phase || (state?.paused ? '安装已取消，已保留下载进度' : '正在检查组件…')}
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
                <Btn tip="取消组件安装" onClick={() => void act(true)}>
                  <Square />
                  取消安装
                </Btn>
              ) : (
                <Btn
                  className="primary"
                  tip="下载并安装知识库组件"
                  disabled={state.supported === false}
                  onClick={() => void act()}
                >
                  {failure ? <RefreshCw /> : <Download />}
                  {failure ? '重试安装' : state.paused ? '继续安装' : '下载并安装'}
                </Btn>
              )}
              <DownloadNetwork settings={state.network} open={() => show(true)} />
            </div>
          )}
          <p className="k-hint">从项目发行页或官方来源下载。可关闭页面继续普通对话，准备完成后自动返回。</p>
        </>
      )}
    </section>
  )
  return close ? (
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
  )
}
