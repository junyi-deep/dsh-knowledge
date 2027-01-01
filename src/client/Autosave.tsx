import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { Btn } from '../ui'
import type { Call, Row, Shared } from './common'

type Snapshot = { version: number; fields: Row }
export type Form = {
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
  private error = ''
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
        this.conflicts.delete(key)
      } else if (!sent && !Object.is(this.base.fields[key], next.fields[key])) this.conflicts.add(key)
    }
    this.base = next
  }
  edit = (patch: Row, immediate = false) => {
    this.error = ''
    Object.assign(this.changes, patch)
    for (const key of Object.keys(patch)) {
      if (!this.busy && Object.is(this.base.fields[key], patch[key])) {
        delete this.changes[key]
        this.conflicts.delete(key)
      }
    }
    this.update()
    if (immediate) void this.flush()
  }
  flush = () => {
    if (!this.composing && Object.keys(this.changes).length) return this.commit({ ...this.changes })
  }
  // A later keystroke waits for its own blur, even when another save is pending.
  private async commit(submitted: Row) {
    if (this.busy) {
      this.queued = submitted
      return
    }
    this.error = ''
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
      this.error = e.message || '请检查连接并重试。'
    } finally {
      this.busy = false
      this.update()
      if (this.queued) {
        const next = this.queued
        this.queued = undefined
        if (!this.error) void this.commit(next)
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
    if (!keep) delete this.changes[key]
    this.conflicts.delete(key)
    this.update()
    void this.flush()
  }
  feedback() {
    const invalid = this.form.validate(this.value)
    if (this.conflicts.size)
      return Array.from(this.conflicts, (key) => {
        const label = this.form.names[key]
        return (
          <div key={key} role="alert" className="k-inline">
            <span>
              {label}已被修改为「{String(this.base.fields[key] ?? '不限')}」
            </span>
            <Btn tip={'采用最新' + label} onClick={() => this.resolve(key, false)}>
              采用最新
            </Btn>
            <Btn tip={'保留我的' + label} onClick={() => this.resolve(key, true)}>
              保留我的
            </Btn>
          </div>
        )
      })
    if (invalid)
      return (
        <span role="alert" className="k-danger">
          {invalid}
        </span>
      )
    if (this.error)
      return (
        <div className="k-inline" role="alert">
          保存失败，已保留草稿。{this.error}
          <Btn tip="重试保存" onClick={this.flush}>
            重试
          </Btn>
        </div>
      )
    return this.busy ? (
      <small role="status" className="k-hint">
        正在保存…
      </small>
    ) : null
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

export function librarySnapshot({ version, name, budget, rules, model }: Row) {
  return { version, fields: { name, budget, rules: rules || '', model: !!model } }
}
export const basic: Form = {
  read: async (call) => librarySnapshot(await call('library.info')),
  save: async (call, { fields, version }) =>
    librarySnapshot(await call('library.save', { ...fields, expectedRevision: version })),
  validate: ({ name, budget }) =>
    !name.trim()
      ? '请填写知识库名称。'
      : !Number.isInteger(budget) || budget < 1000 || budget > 20000
        ? '单次引用上限应为 1000 至 20000 的整数。'
        : '',
  names: { name: '知识库名称', budget: '单次引用上限', rules: '问答要求', model: '模型问答' },
}
