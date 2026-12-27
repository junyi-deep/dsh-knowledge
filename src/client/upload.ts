import type { Call } from './common'

export const fileTypes = '.pdf,.doc,.docx,.md,.markdown,.mdx,.txt,.rst,.csv,.html,.htm'
export async function importFile(
  call: Call,
  libraryId: string,
  file: File,
  options?: { folderId?: string; signal?: AbortSignal; onProgress?: (percent: number) => void },
): Promise<{ id: string; title: string; status: string; error?: string; duplicate?: boolean }> {
  const { signal, folderId, onProgress } = options || {}
  const { token } = await call(
    'import.begin',
    { libraryId, name: file.name, size: file.size, folderId },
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
    const result = await call('import.finish', { libraryId, token }, signal)
    onProgress?.(100)
    return result
  } catch (e) {
    await call('import.cancel', { libraryId, token }).catch(() => {})
    throw e
  }
}
