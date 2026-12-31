export type Segment = { location: string; text: string }
export type Parsed = { text: string; segments: Segment[]; warning?: string; partial?: boolean }
export type Parser = {
  label: string
  extensions: string[]
  // Increment for detection, text or locator changes, including shared readers.
  version: number
  // Only formats with unchanged results from the unversioned catalog set this.
  legacy?: boolean
} & (
  | { kind: 'text' | 'markdown' | 'word' | 'pdf' }
  | {
      kind: 'image'
      // Optional bounded, single-frame adapter for the existing raster pipeline.
      preview?: (bytes: Buffer, signal: AbortSignal) => Promise<Buffer>
    }
  | {
      kind: 'isolated'
      parse: (bytes: Buffer, format: string) => Parsed | Promise<Parsed>
    }
)
