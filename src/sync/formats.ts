import parsers from './parsers.generated.ts'
import type { Parser } from './parsers/types.ts'
const formats = new Map<string, Parser>()
for (const parser of parsers) for (const ext of parser.extensions) formats.set(ext, parser)
export const parserFor = (format: string) => formats.get(format.toLowerCase())
export const plainFormat = (format: string) => {
  const kind = parserFor(format)?.kind
  return kind === 'text' || kind === 'markdown'
}
export const parserVersion = (format: string) => format + ':' + (parserFor(format)?.version ?? 0)

// Baseline documents predate version metadata. Existing PDF/OCR and Word
// results stay usable across unrelated parser upgrades.
export function needsParser(format: string, stored?: string) {
  const parser = parserFor(format)
  if (!parser) return false
  return stored ? stored !== parserVersion(format) : !parser.legacy
}
