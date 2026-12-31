import { useEffect, useRef, useState } from 'react'
import { Btn, Input } from '../ui'
import type { Call } from './common'

export function SourceName({
  call,
  id,
  name,
  refresh,
}: {
  call: Call
  id: string
  name: string
  refresh: () => void
}) {
  const [draft, edit] = useState(name)
  const [saved, remember] = useState(name)
  const [message, status] = useState('')
  const [error, report] = useState('')
  const [composing, compose] = useState(false)
  const saving = useRef(false)
  const previous = useRef(name)
  useEffect(() => {
    if (previous.current === name) return
    previous.current = name
    if (draft === saved && !saving.current) {
      remember(name)
      edit(name)
    }
  }, [name, draft, saved])
  async function commit() {
    const value = draft.trim()
    if (composing || saving.current || value === saved) return
    if (!value) {
      report('请填写来源名称')
      return
    }
    saving.current = true
    report('')
    status('正在保存…')
    try {
      await call('source.rename', { id, name: value, expectedName: saved, requestId: crypto.randomUUID() })
      remember(value)
      edit((current) => (current === draft ? value : current))
      status('名称已保存')
      refresh()
    } catch (e: any) {
      report(e.message || '名称保存失败')
      status('')
    } finally {
      saving.current = false
    }
  }
  useEffect(() => {
    if (composing || draft.trim() === saved || error) return
    const timer = setTimeout(commit, 850)
    return () => clearTimeout(timer)
  }, [draft, saved, composing, error])
  return (
    <div className="sync-line">
      <label>
        来源名称
        <Input
          aria-label="修改来源名称"
          value={draft}
          maxLength={100}
          onCompositionStart={() => compose(true)}
          onCompositionEnd={() => compose(false)}
          onChange={(e) => {
            edit(e.target.value)
            report('')
            status('')
          }}
          onBlur={() => {
            if (!error) void commit()
          }}
          onKeyDown={(e) => {
            if (!composing && e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </label>
      {error ? (
        <span role="alert">
          {error}
          <Btn tip="重试保存来源名称" onClick={() => void commit()}>
            重试
          </Btn>
        </span>
      ) : (
        <small role="status">{draft.trim() === saved || saving.current ? message : ''}</small>
      )}
    </div>
  )
}
