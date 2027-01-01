import { fail, type Row, type Store } from './store.ts'

type Purpose = 'answer' | 'rerank'
export type ModelCheck = 'ready' | 'changed' | 'denied'
export type ModelRequest = {
  libraryId: string
  purpose: Purpose
  target: string
  seq: number
  prompt: string
}

export function modelTarget(s: Store, l: string, purpose: Purpose): string {
  return s.one('SELECT target FROM kb_model_access WHERE libraryId=? AND purpose=?', l, purpose)?.target || ''
}

// Only an explicit change can grant access. Saving unrelated settings must
// preserve an old binding, including the unbound preferences of earlier builds.
export function saveTarget(s: Store, l: string, purpose: Purpose, before: boolean, enabled: boolean, i: Row) {
  if (!enabled) {
    s.run('DELETE FROM kb_model_access WHERE libraryId=? AND purpose=?', l, purpose)
    return ''
  }
  const previous = modelTarget(s, l, purpose)
  if (before && (i.target === undefined || i.target === previous)) return previous
  if (!i.target || i.target !== i.currentModel) fail('DSH 默认模型已变化，请重新核对后确认。')
  s.run(
    'INSERT OR REPLACE INTO kb_model_access(libraryId,purpose,target) VALUES(?,?,?)',
    l,
    purpose,
    i.target,
  )
  return i.target as string
}
