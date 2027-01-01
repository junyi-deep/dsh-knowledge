import { useMemo, useState, useSyncExternalStore } from 'react'
import { Btn } from '../ui'
import { useData, type Call } from './common'
import type { Choices, NewChoices } from '../sync/preferences'
export type { NewChoices }
const kinds = { local: '本地目录和文件', git: 'Git 仓库', wiki: '拉取脚本' }
type Kind = keyof typeof kinds
type Key = keyof Choices
type Scope = 'source' | 'type' | 'library'
const scopes = { source: '此来源', library: '本库', type: '同类来源' }
const labels = { ocr: '本机识别', frequency: '更新频率' }
const options = {
  ocr: { on: '开启', off: '关闭' },
  frequency: { auto: '自动', hourly: '每小时', daily: '每天', off: '仅手动' },
}
type Data = Record<Scope, Choices> & {
  followers?: Record<'type' | 'library', Record<Key, number>>
  effective: Choices
  plans: number
  activePlans: number
  enabled?: number
  nextAt?: number
}
const asValue = (v: Choices[Key] | null) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : (v ?? ''))

function Fields({
  kind,
  prefix,
  data,
  value,
  scope,
  change,
  disabled,
}: {
  kind: Kind
  prefix: string
  data: Data
  value: NewChoices
  scope: Scope
  change: (key: Key, v: Choices[Key]) => void
  disabled?: boolean
}) {
  const library = scope === 'source' ? data.library : {},
    type = scope === 'type' ? {} : data.type
  const disabledFrequency = scope === 'source' && data.plans > 0
  return (
    <div className="k-preference-fields">
      {(['frequency', 'ocr'] as const).map((key) => {
        if (key === 'frequency' && kind === 'wiki') return null
        const from = library[key] !== undefined ? '本库' : type[key] !== undefined ? '同类来源' : '产品默认'
        const inherited = library[key] ?? type[key] ?? (key === 'ocr' ? true : 'auto')
        const values: Record<string, string> = options[key]
        return (
          <label key={key} className="sync-field">
            {labels[key]}
            <select
              aria-label={prefix + labels[key]}
              data-tip={key === 'ocr' ? '在本机识别图片和扫描页' : '调整自动检查来源的频率'}
              disabled={disabled || (disabledFrequency && key === 'frequency')}
              value={asValue(value[key])}
              onChange={(e) =>
                change(
                  key,
                  e.target.value === ''
                    ? undefined
                    : key === 'ocr'
                      ? e.target.value === 'on'
                      : (e.target.value as Choices['frequency']),
                )
              }
            >
              <option value="">
                跟随{from} · {values[asValue(inherited)]}
              </option>
              {Object.entries(values).map(([v, text]) => (
                <option key={v} value={v}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        )
      })}
    </div>
  )
}

export function NewPreferences({
  call,
  kind,
  value,
  change,
}: {
  call: Call
  kind: Kind
  value: NewChoices
  change: (v: NewChoices) => void
}) {
  const { value: data, error } = useData(call, 'source.preferences', { kind })
  return (
    <details className="sync-code-options">
      <summary data-tip="查看或调整同类来源的通用设置">更新与识别</summary>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <Fields
            kind={kind}
            prefix="新来源"
            data={data}
            scope="source"
            value={{ ...data.suggested, ...value }}
            change={(key, v) => change({ ...value, [key]: v ?? null })}
          />
          <p className="hint">选择会预填到以后的同类来源，不修改已有来源。选择“跟随”可清除建议。</p>
        </>
      )}
    </details>
  )
}

// A failed write belongs to its own library, source kind and field.
// Switching pages never retries it or transfers it to another scope.
type Patch = {
  scope: Scope
  kind: Kind
  id?: string
  key: Key
  expected: unknown
  value: unknown
  requestId: string
}
type Pending = { patch: Patch; error?: string }
const writes = new WeakMap<Call, Map<string, ReturnType<typeof pendingWrites>>>()
function pendingWrites() {
  const listeners = new Set<() => void>()
  let current: Pending[] = []
  return {
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    read: () => current,
    change(patch: Patch, next?: Pending) {
      current = current.filter(({ patch: other }) => other.scope !== patch.scope || other.key !== patch.key)
      if (next) current.push(next)
      listeners.forEach((fn) => fn())
    },
  }
}

function Editor({
  call,
  kind,
  id,
  scopes: visible,
  version = 0,
}: {
  call: Call
  kind: Kind
  id?: string
  scopes: Scope[]
  version?: number
}) {
  const [epoch, reload] = useState(0)
  const load = useData(
    call,
    'source.preferences',
    { kind, id, scope: visible[0], showFollowers: !id },
    version + epoch,
  )
  const [saved, set] = useState<{ data: Data; key: string }>()
  const scopeKey = JSON.stringify([kind, id, visible])
  const queue = useMemo(() => {
    let map = writes.get(call)
    if (!map) writes.set(call, (map = new Map()))
    let q = map.get(scopeKey)
    if (!q) map.set(scopeKey, (q = pendingWrites()))
    return q
  }, [call, scopeKey])
  const pending = useSyncExternalStore(queue.subscribe, queue.read)
  const saving = pending.some((item) => !item.error)
  const data: Data = (saved?.key === load.key ? saved.data : load.value) || saved?.data
  async function save(patch: Patch) {
    queue.change(patch, { patch })
    try {
      set({ data: await call('source.preference', { ...patch, showFollowers: !id }), key: load.key })
      queue.change(patch)
    } catch (e: any) {
      queue.change(patch, { patch, error: e.message || '保存失败' })
      reload((n) => n + 1)
    }
  }
  if (!data)
    return load.error ? (
      <div role="alert">
        {load.error}
        <Btn tip="重新读取来源偏好" onClick={() => reload(epoch + 1)}>
          重试
        </Btn>
      </div>
    ) : null
  return (
    <>
      {visible.map((scope) => (
        <section key={scope}>
          {!id && (
            <strong>
              {scopes[scope]}
              {scope === 'type' ? ' · 所有知识库' : ''}
            </strong>
          )}
          {scope !== 'source' && data.followers && (
            <small>
              跟随{scopes[scope]}的设置 ·{' '}
              {kind !== 'wiki' && '更新频率 ' + data.followers[scope].frequency + ' 个来源 · '}本机识别{' '}
              {data.followers[scope].ocr} 个来源
            </small>
          )}
          <Fields
            prefix={scopes[scope]}
            kind={kind}
            scope={scope}
            data={data}
            disabled={saving}
            value={{
              ...data[scope],
              ...Object.fromEntries(
                pending
                  .filter(({ patch }) => patch.scope === scope)
                  .map(({ patch }) => [patch.key, patch.value]),
              ),
            }}
            change={(key, v) =>
              void save({
                id,
                kind,
                scope,
                key,
                value: v ?? null,
                expected: data[scope][key] ?? null,
                requestId: crypto.randomUUID(),
              })
            }
          />
        </section>
      ))}
      <p className="k-hint">
        {data.enabled === 0
          ? '来源已停用。'
          : data.plans
            ? data.activePlans
              ? '按定时任务更新。'
              : '定时任务已暂停。'
            : id && kind !== 'wiki' && data.effective.frequency === 'off'
              ? '仅在手动同步时检查来源。'
              : id && kind !== 'wiki' && data.effective.frequency !== 'auto'
                ? '按所选频率检查来源。'
                : kind === 'wiki'
                  ? '脚本仅按明确授权执行。'
                  : kind === 'local'
                    ? '自动更新会合并本地变化，定期补扫。'
                    : '自动更新从每小时开始，长期无变化时降低频率。'}
      </p>
      {kind === 'git' && data.nextAt && (
        <p className="k-hint">
          {data.nextAt <= Date.now()
            ? '等待错峰检查'
            : '下次检查约在 ' +
              (data.nextAt - Date.now() < 90 * 60000
                ? Math.ceil((data.nextAt - Date.now()) / 60000) + ' 分钟后'
                : Math.round((data.nextAt - Date.now()) / 3600000) + ' 小时后')}
        </p>
      )}
      {pending.map(({ patch, error }) => {
        if (!error) return null
        const latest = data[patch.scope][patch.key] ?? null
        const changed = latest !== patch.expected
        return (
          <div key={patch.scope + patch.key} role="alert" className="k-inline">
            {labels[patch.key]}未生效。{changed ? '其他窗口已修改此项。' : error}
            <Btn
              tip={'重试保存' + labels[patch.key]}
              disabled={saving}
              disabledReason="正在保存其他偏好"
              onClick={() =>
                void save(changed ? { ...patch, expected: latest, requestId: crypto.randomUUID() } : patch)
              }
            >
              {changed ? '保留我的' : '重试'}
            </Btn>
            <Btn
              tip={'采用最新' + labels[patch.key]}
              onClick={() => {
                queue.change(patch)
                reload((n) => n + 1)
              }}
            >
              采用最新
            </Btn>
          </div>
        )
      })}
      {saving && <small role="status">正在保存…</small>}
    </>
  )
}

export function Preferences({
  call,
  kind,
  sourceId,
  scope,
  version,
}: {
  call: Call
  kind?: Kind
  sourceId?: string
  version?: number
  scope?: 'library' | 'type'
}) {
  const [selected, choose] = useState<Kind>('local')
  if (kind && sourceId)
    return (
      <Editor key={sourceId} version={version} id={sourceId} kind={kind} call={call} scopes={['source']} />
    )
  return (
    <details className="sync-code-options">
      <summary data-tip="设置同类来源和本库的更新与识别偏好">来源偏好</summary>
      <label className="sync-field">
        来源类型
        <select
          aria-label="偏好来源类型"
          data-tip="选择要调整的来源类型"
          value={selected}
          onChange={(e) => choose(e.target.value as Kind)}
        >
          {Object.entries(kinds).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </select>
      </label>
      <Editor key={selected} kind={selected} call={call} scopes={scope ? [scope] : ['library', 'type']} />
    </details>
  )
}
