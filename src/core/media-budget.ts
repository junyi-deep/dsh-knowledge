import type { Row, Store } from './store.ts'
import { check } from './paths.ts'

export const uncertain = '模型请求结果不明，请先核对账单'
const today = () => new Date().toISOString().slice(0, 10)
export function limits(s: Store, l: string) {
  const global = s.one("SELECT * FROM kb_media_limits WHERE l=''")
  const local = l ? s.one('SELECT * FROM kb_media_limits WHERE l=?', l) : undefined
  const usage = s.one(
    'SELECT coalesce(sum(n),0) totalUsed,coalesce(sum(n) FILTER(WHERE l=?),0) libraryUsed FROM kb_media_usage WHERE day=?',
    l,
    today(),
  )
  return {
    total: global?.daily ?? 20,
    library: local?.daily ?? null,
    version: String(global?.version || 0) + '/' + String(local?.version || 0),
    totalUsed: Number(usage?.totalUsed || 0),
    libraryUsed: Number(usage?.libraryUsed || 0),
  }
}
export function setLimits(s: Store, l: string, input: Row) {
  return s.tx(() => {
    const previous = limits(s, l)
    check(input.version === previous.version, '额度已改变，请刷新后重新核对')
    const { total, library } = input
    check(Number.isInteger(total) && total >= 1 && total <= 10000, '每日总额度应在 1 至 10000 次之间')
    check(
      library === null || (Number.isInteger(library) && library >= 1 && library <= total),
      '本库额度须为不超过总额度的正整数，留空则沿用总额度',
    )
    const update = (scope: string, daily: number | null) =>
      s.run(
        'INSERT INTO kb_media_limits VALUES(?,?,1) ON CONFLICT(l) DO UPDATE SET daily=excluded.daily,version=version+1',
        scope,
        daily,
      )
    if (total !== previous.total) update('', total)
    if (library !== previous.library) update(l, library)
    if (total > previous.total || (library ?? total) > (previous.library ?? previous.total))
      s.run(
        "UPDATE kb_media_jobs SET retryAt=0 WHERE state='waiting' AND reason='quota' AND (? OR l=?)",
        Number(total > previous.total),
        l,
      )
    return limits(s, l)
  })
}

// Reserve the call and its uncertainty marker in one transaction. A crash
// anywhere between this transaction and the response cannot replay a charge.
export function reserve(s: Store, j: Row, page: number, daily: number | null) {
  return s.tx(() => {
    const day = today()
    const usage = limits(s, j.l)
    const n =
      s.one('SELECT n FROM kb_media_usage WHERE l=? AND source=? AND day=?', j.l, j.source, day)?.n || 0
    const scope =
      usage.totalUsed >= usage.total
        ? '全部知识库'
        : usage.library !== null && usage.libraryUsed >= usage.library
          ? '本库'
          : daily !== null && n >= daily
            ? '本来源'
            : ''
    if (scope)
      return {
        retryAt: Date.parse(day + 'T00:00:00Z') + 86400000,
        message: scope + '已达每日图片额度，UTC 次日自动继续',
      }
    s.run(
      'INSERT INTO kb_media_usage VALUES(?,?,?,1) ON CONFLICT(l,source,day) DO UPDATE SET n=n+1',
      j.l,
      j.source,
      day,
    )
    s.run("INSERT OR REPLACE INTO kb_media_steps VALUES(?,'vision',?,'[]',?)", j.token, page, uncertain)
    return null
  })
}
