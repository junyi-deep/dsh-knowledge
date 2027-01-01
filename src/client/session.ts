import type { ComposerBlocks } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { useSyncExternalStore } from 'react'
import type { Call, Row } from './common'

export type Entry = Row & { id: string; kind: string; libraryId: string; name: string }
export const same = (a: Entry, b: Entry) => a.libraryId === b.libraryId && a.kind === b.kind && a.id === b.id
export function selection(
  { id, kind, sourceId, sourceRevision, revision, code }: Entry,
  add: boolean,
  focus = true,
  action = 'choose',
) {
  return {
    item: {
      id,
      kind,
      sourceId,
      sourceRevision: sourceRevision ?? undefined,
      revision: String(revision),
      code: !!code,
    },
    add,
    focus,
    action,
  }
}
export function change(item: Entry, add: boolean, focus = true, action = 'choose') {
  const edit = selection(item, add, focus, action)
  return { visual: { item, edit }, groups: [{ libraryId: item.libraryId, changes: [edit] }] }
}
export function entries(snapshot?: Row): Entry[] {
  return (
    snapshot?.grants.flatMap((g: Row) =>
      (g.picked || []).map((p: Entry) => ({ ...p, libraryName: g.name })),
    ) || []
  )
}

type Status = {
  pending: boolean
  error?: string
  snapshot?: Row
  undo?: { token: string; clear: boolean; version: number; libraryId?: string }
}

export function treePosition() {
  return {
    expanded: [] as string[],
    collapsed: [] as string[],
    query: '',
    scroll: 0,
    filteredScroll: 0,
    current: '',
  }
}

// Scope edits outlive the popup. Consecutive edits share only the revision
// returned by the prior write, never one from a background refresh.
export class SessionScope {
  state: Status = { pending: false }
  view = {
    ...treePosition(),
    page: 'library',
    searches: new Map<string, string>(),
    caret: undefined as number[] | undefined,
  }
  private listeners = new Set<() => void>()
  private queue: Row[] = []
  private sequence = 0
  private held?: { reason: string }
  constructor(
    readonly call: Call,
    readonly sessionId: string,
    private blocks?: ComposerBlocks,
  ) {}
  subscribe = (notify: () => void) => {
    this.listeners.add(notify)
    return () => {
      this.listeners.delete(notify)
    }
  }
  get = () => this.state
  private publish(status: Status) {
    this.state = status
    for (const listener of this.listeners) listener()
  }
  private project(snapshot: Row, input: Row) {
    if (input.clear) return { ...snapshot, strict: false, grants: [] }
    if (input.strict !== undefined) return { ...snapshot, strict: input.strict }
    if (!input.visual) return snapshot
    const {
      item,
      edit: { add, focus, action },
    } = input.visual
    const { libraryId } = item
    this.view.current = libraryId
    const grants = snapshot.grants.filter((g: Row) => g.libraryId !== libraryId)
    const group = snapshot.grants.find((g: Row) => g.libraryId === libraryId) || {
      libraryId,
      name: item.libraryName || item.name,
    }
    const picked = (group.picked || []).filter((p: Entry) =>
      action === 'exclude' ? p.kind !== 'library' : !same(p, item),
    )
    if (add) picked.push({ ...item, focus, added: action !== 'focus' || item.added })
    // Preserve all other inherited checks, including unloaded rows. A
    // second click on a converted row is now a remove, not an add.
    let converted = group.converted
    if (action === 'exclude') converted = new Set([item.id])
    else if (converted && item.kind === 'source' && !add) converted = new Set([...converted, item.id])
    else if (item.kind === 'library' && add) converted = undefined
    return { ...snapshot, grants: [...grants, { ...group, picked, converted }] }
  }
  // Do not flash old labels, selections or citations on re-entry. An
  // in-flight edit owns its snapshot until its revision has been checked.
  reopen() {
    if (this.state.pending) return
    ++this.sequence
    this.publish({ ...this.state, snapshot: undefined })
  }
  async refresh(acknowledge = false) {
    if (this.state.pending) return
    const stamp = ++this.sequence
    try {
      const snapshot = await this.call('grant.session', { sessionId: this.sessionId })
      if (stamp === this.sequence)
        this.publish({
          ...this.state,
          error: acknowledge ? undefined : this.state.error,
          snapshot,
          undo: this.state.undo?.version === snapshot.version ? this.state.undo : undefined,
        })
    } catch (e: any) {
      if (stamp === this.sequence) this.publish({ pending: false, error: this.state.error || e.message })
    }
  }
  async edit(input: Row) {
    const { blocks } = this
    const sessionId = this.sessionId as Parameters<ComposerBlocks['set']>[0]
    if (!this.state.snapshot) return
    const snapshot = this.project(this.state.snapshot, input)
    const { visual, ...request } = input
    this.queue.push(request)
    if (this.state.pending) {
      this.publish({ snapshot, pending: true })
      return
    }
    ++this.sequence
    let expectedRevision = this.state.snapshot.version
    const block = { reason: '正在确认会话读取范围…' }
    const current = () => blocks?.storeFor(sessionId).getSnapshot()
    // A retry supersedes our own short error block. Never clear or replace
    // a block owned by another DSH feature.
    const existing = current()
    if (!existing || existing === this.held) {
      this.held = block
      blocks?.set(sessionId, block)
    }
    this.publish({ snapshot, pending: true })
    let error: string | undefined, undo: Status['undo']
    let confirmed: Row | undefined
    try {
      const deadline = AbortSignal.timeout(6500)
      while (this.queue.length) {
        const data = this.queue.shift()
        const result = await this.call('grant.pick', { ...data, sessionId, expectedRevision }, deadline)
        expectedRevision = result.version
        undo = result.undo
          ? {
              token: result.undo,
              clear: !!data?.clear,
              version: expectedRevision,
              libraryId:
                data?.bulk?.libraryId ?? (data?.groups?.length === 1 ? data.groups[0].libraryId : undefined),
            }
          : undefined
        if (!this.queue.length) {
          confirmed = await this.call('grant.session', { sessionId }, deadline)
          if (confirmed?.version !== expectedRevision) throw Error('会话权限已变化。')
        }
      }
    } catch (e: any) {
      this.queue = []
      error = '选择未生效，请核对当前范围。' + e.message
    } finally {
      const release = () => {
        if (current() === block) blocks?.set(sessionId, undefined)
        if (this.held === block) this.held = undefined
      }
      if (error) setTimeout(release, 1500)
      else release()
      this.publish({
        pending: false,
        error,
        undo,
        snapshot: error ? undefined : confirmed,
      })
      if (undo)
        setTimeout(() => {
          if (this.state.undo === undo) this.publish({ ...this.state, undo: undefined })
        }, 14500)
      if (error) await this.refresh()
    }
  }
}
export function useScope(session: SessionScope) {
  return useSyncExternalStore(session.subscribe, session.get)
}
