import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Background cleanup can retire a listed file before we open it. Discard
// that entire sample, never count an unreadable file as evidence of removal.
export function readLibraryFiles(dir, suffix, encoding) {
  for (let attempt = 1; ; attempt++) {
    const names = readdirSync(dir, { recursive: true }).filter((name) => name.endsWith(suffix))
    try {
      return names.map((name) => readFileSync(join(dir, name), encoding))
    } catch (error) {
      if (error.code !== 'ENOENT' || attempt >= 3) throw error
    }
  }
}
