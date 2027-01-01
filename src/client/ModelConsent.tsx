import { useState, useEffect } from 'react'
import { Btn } from '../ui'
import { modelName } from '../shared/model'
import type { Call } from './common'

// The default can change in another DSH window while this panel is open.
// This refresh updates labels only. Dispatch checks the live selection again.
export function useDefaultModel(call: Call, watch: boolean) {
  const [current, set] = useState('')
  useEffect(() => {
    if (!watch) return
    const controller = new AbortController()
    let pending = false
    const refresh = async () => {
      if (pending || document.hidden) return
      pending = true
      const next = await call('model.default', {}, controller.signal).catch(() => '')
      if (!controller.signal.aborted) set(next)
      pending = false
    }
    void refresh()
    const timer = setInterval(refresh, 4000)
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [call, watch])
  return current
}

export function permissionStatus(grant: string | boolean, current: string) {
  if (!grant) return '未授权'
  if (grant === true) return '旧版未记录授权模型，已暂停'
  if (grant !== current) return '仅授权 ' + modelName(grant) + '，已暂停'
  return modelName(grant)
}

export function ModelConsent({
  grant,
  current,
  review,
  purpose,
  confirm,
}: {
  grant: boolean | string
  current: string
  review: boolean
  purpose: string
  confirm: (key: string) => void
}) {
  const changed = !!grant && grant !== current
  const label = '确认启用模型' + purpose
  return (
    <>
      <p className="k-hint">
        默认模型 · {modelName(current)}
        {changed && <>。{permissionStatus(grant, current)}。</>}
        {changed && current && grant !== true && '确认后将替换本项授权。'}
      </p>
      {(changed || (!grant && review)) &&
        (current ? (
          <Btn tip={label} onClick={() => confirm(current)}>
            {label}
          </Btn>
        ) : (
          <span role="status">请先在 DSH 选择默认模型。</span>
        ))}
    </>
  )
}
