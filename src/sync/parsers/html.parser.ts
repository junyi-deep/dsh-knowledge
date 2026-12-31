import { Parser as HtmlParser } from 'htmlparser2'
import type { Parser } from './types.ts'
import { SyncFailure } from '../process.ts'

export function decodeHtml(bytes: Uint8Array, legacy?: string) {
  const label = Buffer.from(bytes.subarray(0, 8192))
    .toString('latin1')
    .match(/<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1]
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255
        ? 'utf-16be'
        : label
  for (const name of [encoding, 'utf-8', legacy, 'gb18030']) {
    if (!name) continue
    try {
      return new TextDecoder(name, { fatal: true }).decode(bytes)
    } catch {}
  }
  throw new SyncFailure('HTML 编码无法读取，请将原件另存为 UTF-8')
}

// A tokenizer, never a browser DOM. No scripts, styles, embeds or navigation.
export function htmlText(bytes: Uint8Array, legacy?: string) {
  const hidden = new Set(['script', 'style', 'template', 'iframe', 'object', 'noscript'])
  const blocks = new Set(['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'tr', 'td', 'title'])
  let depth = 0,
    text = ''
  const parser = new HtmlParser({
    onopentag(name) {
      if (hidden.has(name)) depth++
      if (!depth && blocks.has(name)) text += '\n'
    },
    onclosetag(name) {
      if (hidden.has(name)) depth--
      if (!depth && blocks.has(name)) text += '\n'
    },
    ontext(value) {
      if (!depth) text += value
    },
  })
  parser.end(decodeHtml(bytes, legacy))
  return text.replace(/[ \t\r\n]+/g, (s) => (s.includes('\n') ? '\n' : s)).trim()
}
export default [
  {
    label: 'HTML',
    extensions: ['htm', 'html'],
    kind: 'isolated',
    version: 2,
    parse(bytes) {
      const text = htmlText(bytes)
      return {
        text,
        segments: text.split('\n').map((text, i) => ({ text, location: '第 ' + (i + 1) + ' 段' })),
      }
    },
  },
] satisfies Parser[]
