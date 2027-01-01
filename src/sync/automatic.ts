import { watch, type FSWatcher } from 'node:fs'
import type { Row, SyncStore } from './store.ts'
import type { Environment, Source } from './types.ts'
import { checkedLocal } from './files.ts'
import { storage } from './storage.ts'

const minute = 60000
const hour = 60 * minute
// Delay depends on the time of the last *completed* check, so merely
// restarting the host cannot keep pushing the next check into the future.
export function nextCheck(row: Row) {
  if (
    row.kind === 'wiki' ||
    row.frequency === 'off' ||
    row.message === '来源变化需要确认，请查看差异' ||
    ['running', 'queued'].includes(row.status)
  )
    return
  const base = Math.max(row.ended || row.updated, row.resumed || 0)
  let interval = row.frequency === 'daily' ? 24 * hour : hour
  if (row.frequency === 'auto') {
    if (row.kind === 'local') interval = 15 * minute
    else {
      const quiet = base - (row.changedAt ?? base)
      const day = 24 * hour
      if (quiet >= 30 * day) interval = day
      else if (quiet >= 7 * day) interval = 12 * hour
      else if (quiet >= day) interval = 3 * hour
    }
  }
  if (row.kind === 'git' && row.status === 'failed') interval = Math.max(interval, 2 * hour)
  const spread = row.kind === 'git' ? (parseInt(row.id.slice(0, 8), 16) || 0) % (5 * minute) : 0
  return base + interval + spread
}

type Listener = {
  scope: string
  handle?: FSWatcher
  retryAt: number
  changed: number
  due: number
  latest: number
}

// A notification is only a hint. The normal scanner revalidates location,
// device, scope and exclusions before reading or publishing anything.
export class Automatic {
  private listeners = new Map<string, Listener>()
  private startup = true
  private remoteAfter = 0
  constructor(
    private db: SyncStore,
    private env: Environment,
    private wake: () => void,
  ) {}

  close() {
    for (const state of this.listeners.values()) state.handle?.close()
    this.listeners.clear()
  }

  private async listen(row: Row, state: Listener) {
    const current = () => this.listeners.get(row.id) === state
    try {
      const { privateRoots } = await storage(this.env, row.libraryId)
      if (!current()) return
      const { canonical, isFile } = await checkedLocal(row.location, privateRoots)
      if (!current() || canonical !== row.proof) return
      const recursive = !isFile && !!row.recursive && ['darwin', 'win32'].includes(process.platform)
      const watcher = watch(canonical, { persistent: false, recursive }, (event, file) => {
        if (!current() || state.handle !== watcher) return
        if (file && /(^|[\\/])(?:\.git|node_modules)(?:[\\/]|$)/.test(file)) return
        const now = Date.now()
        const first = !state.changed
        if (first) state.changed = now
        state.latest = now
        state.due = Math.min(state.changed + 30000, now + 1800)
        if (isFile && event === 'rename') {
          watcher.close()
          state.handle = undefined
          state.retryAt = state.due
        }
        if (first) this.wake()
      })
      state.handle = watcher
      watcher.on('error', () => {
        watcher.close()
        if (state.handle === watcher) state.handle = undefined
      })
    } catch {
      // Removable volume, unavailable watcher, or exhausted watch slots.
      // Periodic scans remain enabled and use the normal recovery queue.
    } finally {
      state.retryAt = Date.now() + minute
    }
  }

  tick(now: number, enqueue: (source: Source) => void) {
    let next = now + minute
    const sources = this.db.rows(`SELECT s.id,s.libraryId,s.kind,s.proof,s.updated,
        json_extract(s.config,'$.recursive') AS recursive,json_extract(s.config,'$.location') AS location,
        coalesce(o.frequency,b.frequency,t.frequency,'auto') AS frequency,
        r.status,r.started,r.ended,r.message,a.changedAt,u.resumed
      FROM sync_sources s
      LEFT JOIN kb_preferences o ON (o.l,o.kind,o.source)=(s.libraryId,s.kind,s.id)
      LEFT JOIN kb_preferences b ON (b.l,b.kind,b.source)=(s.libraryId,s.kind,'')
      LEFT JOIN kb_preferences t ON (t.l,t.kind,t.source)=('',s.kind,'')
      LEFT JOIN sync_runs r ON r.id=s.latestId
      LEFT JOIN sync_resumed u ON u.sourceId=s.id
      LEFT JOIN sync_auto a ON a.sourceId=s.id
      WHERE s.kind IN ('local','git') AND s.enabled=1 AND s.deleted=0 AND s.proof<>''
        AND NOT EXISTS(SELECT 1 FROM sync_schedules p WHERE p.sourceId=s.id)
        AND NOT EXISTS(SELECT 1 FROM sync_holds h WHERE h.sourceId=s.id)`)
    const keep = new Set<string>()
    const allowed = new Set<string>()
    for (const row of sources) {
      if (row.frequency === 'off' || !this.env.hasLibrary(row.libraryId)) continue
      allowed.add(row.id)
      let state: Listener | undefined
      if (row.kind === 'local' && row.frequency === 'auto') {
        keep.add(row.id)
        state = this.listeners.get(row.id)
        const scope = JSON.stringify([row.proof, row.location, row.recursive])
        if (!state || state.scope !== scope) {
          state?.handle?.close()
          // The source may have changed while the host or automatic
          // updates were stopped. Catch up once, including on resumption.
          const catchup = row.status === 'success' && (!row.resumed || row.ended > row.resumed)
          state = {
            scope,
            retryAt: 0,
            latest: now,
            changed: catchup ? now : 0,
            due: catchup ? now + (this.startup ? 4000 : 1800) : 0,
          }
          this.listeners.set(row.id, state)
        }
        if (!state.handle && state.retryAt <= now) {
          state.retryAt = Infinity
          void this.listen(row, state)
        }
        if (state.changed && state.latest <= row.started) state.changed = state.due = 0
      }
      const check = nextCheck(row)
      if (!check) continue
      const due =
        row.kind === 'git' ? Math.max(check, this.remoteAfter) : Math.min(state?.due || Infinity, check)
      if (due <= now) {
        enqueue(this.db.source(row.libraryId, row.id))
        if (row.kind === 'git') this.remoteAfter = now + 10000
        if (state) state.changed = state.due = 0
      } else next = Math.min(next, due)
    }
    this.startup = false
    for (const [id, state] of this.listeners)
      if (!keep.has(id)) {
        state.handle?.close()
        this.listeners.delete(id)
      }
    // Frequency changes leave active sync and OCR alone. A waiting automatic
    // retry must not run after a pause or a switch to an advanced plan.
    for (const row of this.db.rows(
      "SELECT id,sourceId,libraryId FROM sync_runs WHERE status='queued' AND reason='automatic'",
    )) {
      if (allowed.has(row.sourceId)) continue
      this.db.run(
        "UPDATE sync_runs SET status='canceled',ended=?,message='自动更新已关闭' WHERE id=?",
        now,
        row.id,
      )
      this.db.bump(row.libraryId)
    }
    return next
  }
}
