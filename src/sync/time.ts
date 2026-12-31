import { z } from 'zod'

export const timing = z.strictObject({
  kind: z.enum(['interval', 'cron']),
  minutes: z.number().int().min(1).max(525600).default(60),
  cron: z.string().trim().max(150).default('0 9 * * 1-5'),
  timeZone: z.string().trim().min(1).max(90).default('Asia/Shanghai'),
  catchUp: z.boolean().default(true),
  retries: z.int().min(0).max(3).default(3),
})
export type Timing = z.infer<typeof timing>

function slots(field: string, low: number, high: number) {
  const found = new Set<number>()
  for (const part of field.split(',')) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(part)
    if (!match) throw new Error('Cron 只接受数字、范围、列表、星号和步长')
    const start = Number(match[1] ?? low)
    const end = Number(match[2] ?? (match[1] && !match[3] ? start : high))
    const step = Number(match[3] ?? 1)
    if (start < low || end > high || end < start || step > high + 1) throw new Error('Cron 数字超出范围')
    for (let i = start; i <= end; i += step) found.add(i)
  }
  return [...found].sort((a, b) => a - b)
}

const day = 86_400_000
const minute = 60_000
// Treat civil dates as UTC coordinates, then resolve each matching minute
// against both offsets of the local day. A skipped minute has no inverse.
export function upcoming(rule: Timing, after: number, count = 3): number[] {
  let fmt: Intl.DateTimeFormat
  try {
    fmt = new Intl.DateTimeFormat('sv-SE', {
      timeZone: rule.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
  } catch {
    throw new Error('请输入有效的 IANA 时区，例如 Asia/Shanghai')
  }
  if (rule.kind === 'interval')
    return Array.from({ length: count }, (_, i) => after + (i + 1) * rule.minutes * minute)
  const fields = rule.cron.split(/\s+/)
  if (fields.length !== 5) throw new Error('Cron 需要五段，依次为分、时、日、月、星期')
  const minutes = slots(fields[0], 0, 59),
    hours = slots(fields[1], 0, 23)
  const days = slots(fields[2], 1, 31),
    months = slots(fields[3], 1, 12),
    weekdays = slots(fields[4], 0, 7).map((n) => n % 7)
  const civil = (ms: number) => Date.parse(fmt.format(ms).replace(' ', 'T') + ':00Z')
  const localNow = civil(after)
  const results: number[] = []
  for (let date = Math.floor(localNow / day) * day; date < localNow + 32 * 366 * day; date += day) {
    const d = new Date(date)
    if (!months.includes(d.getUTCMonth() + 1)) continue
    const dom = days.includes(d.getUTCDate()),
      dow = weekdays.includes(d.getUTCDay())
    if (fields[2].startsWith('*') || fields[4].startsWith('*') ? !(dom && dow) : !(dom || dow)) continue
    const offsets = [
      ...new Set([date - day, date, date + day, date + day * 2].map((v) => civil(v) - v)),
    ].sort((a, b) => b - a)
    for (const h of hours)
      for (const m of minutes) {
        const target = date + (h * 60 + m) * minute
        if (target <= localNow) continue
        for (const offset of offsets) {
          const t = target - offset
          if (civil(t) !== target) continue
          if (t > after) results.push(t)
          if (results.length === count) return results
          break
        }
      }
  }
  throw new Error('Cron 无有效日期，请检查日期与月份')
}
