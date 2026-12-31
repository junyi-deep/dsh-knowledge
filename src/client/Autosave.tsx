import { useEffect, useSyncExternalStore } from 'react'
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
  private queued = false
  private timer?: ReturnType<typeof setTimeout>
  private saved = false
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
    this.saved = false
    this.error = ''
    Object.assign(this.changes, patch)
    for (const key of Object.keys(patch)) {
      if (!this.busy && Object.is(this.base.fields[key], patch[key])) {
        delete this.changes[key]
        this.conflicts.delete(key)
      }
    }
    this.update()
    clearTimeout(this.timer)
    if (immediate) void this.flush()
    else if (!this.composing) this.timer = setTimeout(this.flush, 850)
  }
  flush = async () => {
    clearTimeout(this.timer)
    if (this.busy) {
      this.queued = true
      return
    }
    if (
      this.composing ||
      this.conflicts.size ||
      !Object.keys(this.changes).length ||
      this.form.validate(this.value)
    )
      return
    this.error = ''
    this.busy = true
    this.update()
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const fields = this.value
        try {
          const result = await this.form.save(this.shared.call, { version: this.base.version, fields })
          this.merge(result, fields)
          this.saved = true
          this.shared.refresh()
          return
        } catch (e: any) {
          if (e.code !== 'CONFLICT' || attempt === 2) throw e
          this.merge(await this.form.read(this.shared.call))
          if (this.conflicts.size || this.form.validate(this.value) || !Object.keys(this.changes).length)
            return
        }
      }
    } catch (e: any) {
      this.error = e.message || '请检查连接并重试。'
    } finally {
      this.busy = false
      this.update()
      if (this.queued) {
        this.queued = false
        if (!this.error) void this.flush()
      }
    }
  }
  input = {
    onBlur: () => {
      this.composing = false
      void this.flush()
    },
    onCompositionStart: () => {
      this.composing = true
      clearTimeout(this.timer)
    },
    onCompositionEnd: () => {
      this.composing = false
      this.timer = setTimeout(this.flush, 850)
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
    return (
      <small role="status" className="k-hint">
        {this.busy ? '正在保存…' : Object.keys(this.changes).length ? '尚未保存' : this.saved ? '已保存' : ''}
      </small>
    )
  }
}

export function useAutosave(shared: Shared, form: Form, initial: Snapshot) {
  let editors = forms.get(shared.call)
  if (!editors) forms.set(shared.call, (editors = new Map()))
  let editor = editors.get(form)
  if (!editor) editors.set(form, (editor = new Editor(shared, form, initial)))
  useSyncExternalStore(editor.subscribe, editor.snapshot)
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
