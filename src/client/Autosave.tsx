import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { modelName, modelGrant, grantTarget, legacyGrant } from '../shared/model'
import { Btn } from '../ui'
import type { Call, Row, Shared } from './common'

type Snapshot = { version: number; fields: Row }
export type Form = {
  grant: 'model' | 'rerank'
  read: (call: Call) => Promise<Snapshot>
  save: (call: Call, next: Snapshot) => Promise<Snapshot>
  validate: (row: Row) => string
  names: Record<string, string>
}

// One editor per library-scoped call. Tabs may unmount while a save is in
// flight. Keep uncommitted changes in memory only, never in browser storage.
const forms = new WeakMap<Call, Map<Form, Editor>>()
class Editor {
  private subscribers = new Set<() => void>()
  private revision = 0
  private busy = false
  private queued?: Row
  private failures = new Map<string, string>()
  private conflicts = new Set<string>()
  private changes: Row = {}
  private composing = false
  constructor(
    private shared: Shared,
    private form: Form,
    public base: Snapshot,
  ) {}
  subscribe = (fn: () => void) => {
    this.subscribers.add(fn)
    return () => {
      this.subscribers.delete(fn)
    }
  }
  snapshot = () => this.revision
  private update() {
    this.revision++
    this.subscribers.forEach((fn) => fn())
  }
  get value() {
    return { ...this.base.fields, ...this.changes }
  }
  receive(next: Snapshot) {
    if (this.busy || next.version <= this.base.version) return
    this.merge(next)
    this.update()
  }
  private merge(next: Snapshot, sent?: Row) {
    for (const [key, v] of Object.entries(this.changes)) {
      if (Object.is(v, next.fields[key]) || (sent && Object.is(v, sent[key]))) {
        delete this.changes[key]
        this.failures.delete(key)
        this.conflicts.delete(key)
      } else if (key === this.form.grant && v === false) {
        // Revocation narrows access even if a peer replaced the binding.
        this.conflicts.delete(key)
      } else if (!sent && !Object.is(this.base.fields[key], next.fields[key])) this.conflicts.add(key)
    }
    this.base = next
  }
  edit = (patch: Row, immediate = false) => {
    Object.assign(this.changes, patch)
    for (const key of Object.keys(patch)) {
      if (!this.busy && Object.is(this.base.fields[key], patch[key])) {
        delete this.changes[key]
        this.failures.delete(key)
        this.conflicts.delete(key)
      }
    }
    this.update()
    if (immediate) {
      const { grant } = this.form
      if (patch[grant] === false) {
        this.conflicts.delete(grant)
        void this.commit({ [grant]: false })
      } else void this.flush()
    }
  }
  flush = () => {
    if (!this.composing && Object.keys(this.changes).length) return this.commit({ ...this.changes })
  }
  // A later keystroke waits for its own blur, even when another save is pending.
  private async commit(submitted: Row) {
    if (this.busy) {
      this.queued = { ...this.queued, ...submitted }
      return
    }
    // Never couple a revocation to another draft, including a queued blur
    // or a retry following an ambiguous connection failure.
    const { grant } = this.form
    if (submitted[grant] === false && this.changes[grant] === false) {
      const { [grant]: _, ...rest } = submitted
      if (Object.keys(rest).length) this.queued = rest
      submitted = { [grant]: false }
    }
    let sending = submitted
    this.busy = true
    this.update()
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const patch = Object.fromEntries(
          Object.entries(submitted).filter(
            ([key, value]) => !this.conflicts.has(key) && Object.is(value, this.changes[key]),
          ),
        )
        if (!Object.keys(patch).length) return
        let fields = { ...this.base.fields, ...patch }
        if (this.form.validate(fields)) {
          // Keep invalid inputs as drafts. In particular, a bad reference
          // budget must never block revoking an existing model permission.
          fields = this.base.fields
          for (const [key, value] of Object.entries(patch)) {
            const next = { ...fields, [key]: value }
            if (!this.form.validate(next)) fields = next
          }
          if (fields === this.base.fields) return
        }
        try {
          sending = Object.fromEntries(Object.entries(patch).filter(([key, v]) => Object.is(fields[key], v)))
          const result = await this.form.save(this.shared.call, { version: this.base.version, fields })
          this.merge(result, fields)
          this.shared.refresh()
          return
        } catch (e: any) {
          if (e.code !== 'CONFLICT' || attempt === 2) throw e
          this.merge(await this.form.read(this.shared.call))
        }
      }
    } catch (e: any) {
      for (const key of Object.keys(sending))
        if (key in this.changes) this.failures.set(key, e.message || '请检查连接并重试。')
    } finally {
      this.busy = false
      this.update()
      if (this.queued) {
        const next = this.queued
        this.queued = undefined
        const revoke = next[grant] === false && this.changes[grant] === false && sending[grant] !== false
        if (revoke || !this.failures.size) void this.commit(next)
      }
    }
  }
  input = {
    onBlur: () => {
      if (!this.composing) void this.flush()
    },
    onCompositionStart: () => {
      this.composing = true
    },
    onCompositionEnd: () => {
      this.composing = false
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (
        event.key === 'Enter' &&
        !event.nativeEvent.isComposing &&
        !(event.target instanceof HTMLTextAreaElement)
      )
        void this.flush()
    },
  }
  private resolve(key: string, keep: boolean) {
    if (!keep) {
      delete this.changes[key]
      this.failures.delete(key)
    }
    this.conflicts.delete(key)
    this.update()
    void this.flush()
  }
  feedback() {
    const invalid = this.form.validate(this.value)
    const { grant, names } = this.form
    const authorization = this.changes[grant]
    return (
      <>
        {authorization !== undefined && (
          <div className="k-inline" role="alert">
            {names[grant]}
            {authorization ? '启用尚未确认。' : '撤销尚未确认，原授权可能仍有效。'}
            {!authorization && !this.busy && (
              <Btn tip={'单独重试撤销' + names[grant]} onClick={() => void this.commit({ [grant]: false })}>
                重试撤销
              </Btn>
            )}
          </div>
        )}
        {Array.from(this.conflicts, (key) => {
          const label = this.form.names[key]
          const saved = this.base.fields[key]
          const display =
            key === grant
              ? !saved
                ? '未授权'
                : saved === legacyGrant
                  ? '待核对模型'
                  : modelName(saved)
              : String(saved ?? '不限')
          return (
            <div key={key} role="alert" className="k-inline">
              <span>
                {label}已被修改为「{display}」
              </span>
              <Btn tip={'采用最新' + label} onClick={() => this.resolve(key, false)}>
                采用最新
              </Btn>
              <Btn tip={'保留我的' + label} onClick={() => this.resolve(key, true)}>
                保留我的
              </Btn>
            </div>
          )
        })}
        {invalid && (
          <span role="alert" className="k-danger">
            {invalid}
          </span>
        )}
        {!!this.failures.size && (
          <div className="k-inline" role="alert">
            {Array.from(this.failures.keys(), (key) => this.form.names[key]).join('、')}保存失败，已保留草稿。
            {Array.from(new Set(this.failures.values())).join(' ')}
            <Btn tip="重试保存" onClick={this.flush}>
              重试
            </Btn>
          </div>
        )}
        {this.busy && (
          <small role="status" className="k-hint">
            正在保存…
          </small>
        )}
      </>
    )
  }
}

export function useAutosave(shared: Shared, form: Form, initial: Snapshot) {
  let editors = forms.get(shared.call)
  if (!editors) forms.set(shared.call, (editors = new Map()))
  let editor = editors.get(form)
  if (!editor) editors.set(form, (editor = new Editor(shared, form, initial)))
  useSyncExternalStore(editor.subscribe, editor.snapshot)
  useLayoutEffect(
    () => () => {
      editor.input.onBlur()
    },
    [editor],
  )
  useEffect(() => editor.receive(initial), [editor, initial.version])
  return editor
}

// Use one editable value so an autosave conflict cannot merge the switch
// from one window with a model identity from another.
export function librarySnapshot({ version, name, budget, rules, model, answerTarget }: Row) {
  return { version, fields: { name, budget, rules: rules || '', model: modelGrant(model, answerTarget) } }
}
export const basic: Form = {
  grant: 'model',
  read: async (call) => librarySnapshot(await call('library.info')),
  save: async (call, { fields, version }) =>
    librarySnapshot(
      await call('library.save', {
        ...fields,
        model: !!fields.model,
        target: grantTarget(fields.model),
        expectedRevision: version,
      }),
    ),
  validate: ({ name, budget }) =>
    !name.trim()
      ? '请填写知识库名称。'
      : !Number.isInteger(budget) || budget < 1000 || budget > 20000
        ? '单次引用上限应为 1000 至 20000 的整数。'
        : '',
  names: { name: '知识库名称', budget: '单次引用上限', rules: '问答要求', model: '模型问答' },
}
