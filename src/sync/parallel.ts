import { availableParallelism, freemem } from 'node:os'
// Each runner already admits at most three sources. Inside one source only
// short I/O can overlap. Stop scheduling on failure, and wait for every active
// operation to release its files before the caller disposes of the staging area.
export async function parallel(
  count: number,
  signal: AbortSignal,
  visit: (index: number, signal: AbortSignal) => Promise<void>,
) {
  signal.throwIfAborted()
  let next = 0
  const group = new AbortController()
  const active = AbortSignal.any([signal, group.signal])
  async function processNext() {
    while (next < count && !active.aborted) {
      try {
        await visit(next++, active)
      } catch (error) {
        group.abort(error)
      }
    }
  }
  await Promise.all(
    Array.from(
      {
        length: Math.min(
          count,
          4,
          availableParallelism(),
          Math.max(1, Math.floor(freemem() / (256 * 1024 * 1024))),
        ),
      },
      processNext,
    ),
  )
  active.throwIfAborted()
}
