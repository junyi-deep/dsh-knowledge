import { useState, useEffect, useMemo } from 'react'
import { Btn } from '../ui'
import { modelName, type ModelGrant, legacyGrant } from '../shared/model'
import type { Call, Row } from './common'

// This selection can only narrow the host's live permissions. A missing
// selection (including a pending refresh) means local model-free retrieval.
export function modelScope(lib: Row, local: boolean) {
  const current = local ? '' : lib.currentModel?.key || ''
  return {
    answerTarget: lib.model && current === lib.answerTarget ? current : '',
    rerankTarget: lib.retrieval?.rerank && current === lib.rerankTarget ? current : '',
  }
}

type Selection = { key: string; error?: string }
export type DefaultModel = { key?: string; error?: string; retry: () => void }

// Disabled, pending and failed reads all block model requests. Keep looking
// in the background so a recovered host needs no manual intervention.
export function useDefaultModel(call: Call, watch: boolean): DefaultModel {
  const [selection, set] = useState<Selection>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!watch) {
      set(undefined)
      return
    }
    const controller = new AbortController()
    let pending = false
    const refresh = async () => {
      if (pending || document.hidden) return
      pending = true
      try {
        const key = await call('model.default', {}, controller.signal)
        if (!controller.signal.aborted) set({ key })
      } catch (e: any) {
        if (!controller.signal.aborted) set({ key: '', error: e.message || '请检查与 DSH 的连接。' })
      } finally {
        pending = false
      }
    }
    void refresh()
    const timer = setInterval(refresh, 4000)
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [call, watch, attempt])
  const { key, error } = selection || {}
  return useMemo(() => ({ key, error, retry: () => retry((n) => n + 1) }), [key, error])
}

export function ModelLabel({ current }: { current: DefaultModel }) {
  if (current.error)
    return (
      <span role="alert">
        默认模型读取失败。{current.error}
        <Btn tip="重新读取 DSH 默认模型" onClick={current.retry}>
          重试
        </Btn>
      </span>
    )
  return <span>默认模型 · {current.key === undefined ? '正在读取…' : modelName(current.key)}</span>
}

export function permissionStatus(grant: ModelGrant, current?: string) {
  if (!grant) return '未授权'
  if (grant === legacyGrant) return '旧版未记录授权模型，已暂停'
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
  grant: ModelGrant
  current: DefaultModel
  review: boolean
  purpose: string
  confirm: (key: string) => void
}) {
  const key = current.key
  const changed = !!grant && grant !== key
  const label = '确认启用模型' + purpose
  return (
    <>
      <p className="k-hint">
        <ModelLabel current={current} />
        {changed && <>。{permissionStatus(grant, key)}。</>}
        {changed && key && grant !== legacyGrant && '确认后将替换本项授权。'}
      </p>
      {(changed || (!grant && review)) &&
        (key ? (
          <Btn tip={label} onClick={() => confirm(key)}>
            {label}
          </Btn>
        ) : key === '' && !current.error ? (
          <span role="status">请先在 DSH 选择默认模型。</span>
        ) : null)}
    </>
  )
}
