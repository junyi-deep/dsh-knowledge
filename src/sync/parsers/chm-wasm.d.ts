declare module '@file-viewer/assets-chm/viewer/vendor/chm/chm_wasm.js' {
  export function initSync(options: { module: Uint8Array }): void
  type Chapter = { title?: string; name?: string; path?: string; local?: string; children?: Chapter[] }
  export class ChmArchive {
    constructor(bytes: Uint8Array, limits: Record<string, number>)
    entries(): { path: string; size: number }[]
    manifest(): { encoding?: string; contents?: Chapter[]; toc?: Chapter[]; topics?: Chapter[] }
    read(path: string): Uint8Array
    free(): void
  }
}
