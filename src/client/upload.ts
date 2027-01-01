import { formats } from '../shared/formats.generated'
import type { Call, Row } from './common'

export const mediaLabels: Row = {
  blank: '未检测到文字',
  waiting: '待识别',
  queued: '排队中',
  running: '处理中',
  paused: '已暂停',
  failed: '处理失败',
}
export const waitingForImage = (doc: Row) =>
  doc.status === 'error' &&
  (doc.mediaState ? doc.mediaState !== 'failed' : doc.error?.startsWith('图片已保存'))
export const mediaNotice = (doc: Row) => doc.mediaMessage || mediaLabels[doc.mediaState] || doc.error
export function formatInfo(name: string) {
  const ext = name.split('.').at(-1)?.toLowerCase()
  return formats.find((f) => ext && f.extensions.includes(ext))
}
export const hasMedia = (f: File) => !!formatInfo(f.name)?.media
export const imageFile = (f: File) => !!formatInfo(f.name)?.image
export function autoImageNotice(policy?: Row) {
  const c = policy?.config
  return c?.autoVision && c.vision !== 'off'
    ? '本库已开启自动图片解析。符合范围的图片或整张 PDF 页面将发送给 ' +
        c.provider +
        ' / ' +
        c.model +
        '，可能产生费用。'
    : ''
}
export async function checkImagePolicy(
  call: Call,
  libraryId: string,
  shown: Row | undefined,
  signal: AbortSignal,
) {
  const now = await call('media.policy', { libraryId, sourceId: 'manual' }, signal)
  if (autoImageNotice(now) && now.version !== shown?.version)
    throw Error('图片处理设置已更新，请核对发送范围后再提交。')
}

export const fileTypes = formats.flatMap((f) => f.extensions.map((ext) => '.' + ext)).join(',')
export const formatLabels = formats.map((f) => f.label).join('、')
export async function recordBatch(
  call: Call,
  libraryId: string,
  files: File[],
  signal: AbortSignal,
  pending: Row[] = [],
  conversation?: Row,
) {
  const remaining = pending.filter((r) => !r.conversation && (!r.libraryId || r.libraryId === libraryId))
  const ids: string[] = []
  for (let start = 0; start < files.length; start += 500) {
    const entries = files.slice(start, start + 500).map(({ name, size }) => {
      const index = remaining.findIndex((row) => row.name === name.trim() && row.size === size)
      return { name, size, entryId: index < 0 ? undefined : remaining.splice(index, 1)[0].entryId }
    })
    const result = await call('import.batch', { libraryId, files: entries, ...conversation }, signal)
    ids.push(...result.ids)
  }
  return ids
}
export async function importFile(
  call: Call,
  libraryId: string,
  file: File,
  options?: {
    entryId?: string
    review?: { signature?: string; mediaVersion?: number }
    ocr?: boolean
    conversation?: { sessionId: string; expectedRevision: number; reset: boolean }
    update?: { id: string; expectedRevision: number; noExternal?: boolean }
    signal?: AbortSignal
    onProgress?: (percent: number) => void
  },
): Promise<{
  id: string
  selectionVersion?: number
  version?: number
  title: string
  status: string
  error?: string
  duplicate?: boolean
}> {
  const { signal, onProgress } = options || {}
  const { token } = await call(
    'import.begin',
    {
      libraryId,
      name: file.name,
      size: file.size,
      entryId: options?.entryId,
      review: options?.review,
      ...options?.conversation,
    },
    signal,
  )
  try {
    const step = 192 * 1024
    for (let offset = 0; offset < file.size; offset += step) {
      signal?.throwIfAborted()
      const bytes = new Uint8Array(await file.slice(offset, offset + step).arrayBuffer())
      let chunk = ''
      for (let j = 0; j < bytes.length; j += 8192)
        chunk += String.fromCharCode(...bytes.subarray(j, j + 8192))
      await call('import.chunk', { libraryId, token, offset, data: btoa(chunk) }, signal)
      onProgress?.(Math.floor(((offset + bytes.length) * 95) / file.size))
    }
    const result = await call(
      'import.finish',
      {
        libraryId,
        token,
        sessionId: options?.conversation?.sessionId,
        update: options?.update,
        ...(options?.ocr ? { ocr: true, confirmed: true } : {}),
      },
      signal,
    )
    onProgress?.(100)
    return result
  } catch (e) {
    await call('import.cancel', { libraryId, token }).catch(() => {})
    throw e
  }
}
