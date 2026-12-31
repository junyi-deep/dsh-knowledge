import { SaxesParser } from 'saxes'
import { ensure } from '../process.ts'
import { screenLines } from './sensitive.ts'
import type { Parser, Segment } from './types.ts'

// Extract labels from a bounded, static subset. Never hand SVG to a raster
// decoder or resolve references, external fonts, stylesheets or other URLs.
export function svgLabels(bytes: Buffer) {
  ensure(bytes.length <= 8 << 20, 'SVG 超过 8 MiB，请拆分图纸')
  const xml = new SaxesParser({ xmlns: true })
  const segments: Segment[] = []
  let depth = 0,
    hidden = 0,
    reading = 0,
    label = '',
    ordinal = 0
  xml.on('doctype', () => ensure(false, '请移除 SVG 的 DOCTYPE 声明后重试'))
  xml.on('opentag', (tag) => {
    const allowed = !tag.uri || tag.uri === 'http://www.w3.org/2000/svg'
    if (!depth) ensure(allowed && tag.local === 'svg', 'SVG 根元素无效，请检查图片格式')
    ensure(++depth <= 128, 'SVG 层级过深，请简化图纸')
    if (hidden) return
    const { display, visibility, style } = tag.attributes
    if (
      !allowed ||
      display?.value === 'none' ||
      visibility?.value === 'hidden' ||
      /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style?.value || '') ||
      !['svg', 'g', 'a', 'text', 'tspan', 'textPath', 'title', 'desc'].includes(tag.local)
    ) {
      hidden = depth
    } else if (!reading && ['title', 'desc', 'text'].includes(tag.local)) {
      reading = depth
      label = ''
      ordinal++
    }
  })
  const append = (text: string) => {
    if (reading && !hidden) label += text
  }
  xml.on('text', append)
  xml.on('cdata', append)
  xml.on('closetag', () => {
    if (hidden === depth) hidden = 0
    if (reading === depth) {
      const text = screenLines(label).trim()
      if (text) segments.push({ text, location: '第 ' + ordinal + ' 段' })
      ensure(segments.length <= 100_000, 'SVG 文字过多，请拆分图纸')
      reading = 0
    }
    depth--
  })
  xml.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
  return segments
}

export default [
  {
    label: 'SVG 文字',
    extensions: ['svg'],
    kind: 'isolated',
    version: 1,
    parse(bytes) {
      const segments = svgLabels(bytes)
      ensure(segments.length, '未找到 SVG 文字，请将轮廓文字导出为图片进行识别')
      return { text: segments.map((s) => s.text).join('\n'), segments }
    },
  },
] satisfies Parser[]
