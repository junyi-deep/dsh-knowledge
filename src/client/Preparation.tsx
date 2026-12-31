import { useState, useEffect, type ReactNode } from 'react'
import { Modal } from '../ui'
import type { Call, Row } from './common'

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
  useEffect(() => {
    if (!active) return
    const control = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      const next = await call('components.status', {}, control.signal).catch((e) => ({ error: e.message }))
      if (control.signal.aborted) return
      set(next)
      timer = setTimeout(check, next.ready ? 2000 : 750)
    }
    void check()
    return () => {
      control.abort()
      clearTimeout(timer)
    }
  }, [call, active])
  if (state?.ready) return children
  const title = '准备知识库组件'
  const body = (
    <p role="status" className="k-hint">
      {state?.error || state?.phase || '正在检查本机 XERJ、语义模型和 CodeGraph…'}
    </p>
  )
  return close ? (
    <Modal title={title} close={close}>
      {body}
    </Modal>
  ) : (
    <div className="dsk-root">
      <main className="k-empty">
        <h2>{title}</h2>
        {body}
      </main>
    </div>
  )
}
