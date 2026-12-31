import { SaxesParser } from 'saxes'
import { parseAllDocuments, visit, isScalar, isNode } from 'yaml'
import { parseTOML, traverseNodes, getStaticTOMLValue } from 'toml-eslint-parser'
import { ensure } from '../process.ts'
import { screenLines, sensitiveKey, sensitiveValue } from './sensitive.ts'
import type { Parser } from './types.ts'
import { lineSegments } from './lines.ts'

// Ranges come from the parser, so quoted, nested and multiline values are
// excluded as a whole. Keep line breaks and unmodified surrounding evidence.
function screen(text: string, format: string) {
  const ranges: Array<[number, number]> = []
  if (format === 'xml') {
    const xml = new SaxesParser()
    let start = -1,
      depth = 0
    xml.on('doctype', () => ensure(false, 'XML 包含外部或自定义声明，请移除 DOCTYPE 后重试'))
    xml.on('opentag', (tag) => {
      if (start !== -1) {
        depth++
        return
      }
      const attrs = Object.entries(tag.attributes)
      if (
        sensitiveKey(tag.name) ||
        attrs.some(
          ([k, v]) => sensitiveKey(k) || sensitiveValue(v) || (/^(?:key|name)$/i.test(k) && sensitiveKey(v)),
        )
      ) {
        start = text.lastIndexOf('<', xml.position - 1)
        depth = 1
      }
    })
    xml.on('closetag', () => {
      if (start !== -1 && --depth === 0) {
        ranges.push([start, xml.position])
        start = -1
      }
    })
    xml.write(text).close()
  } else if (format === 'toml') {
    const doc = parseTOML(text)
    traverseNodes(doc, {
      enterNode(node) {
        if (
          (node.type === 'TOMLKeyValue' || node.type === 'TOMLTable') &&
          getStaticTOMLValue(node.key).some(sensitiveKey)
        )
          ranges.push(node.range)
      },
      leaveNode() {},
    })
    for (const comment of doc.comments) ranges.push(comment.range)
  } else {
    if (format === 'json') JSON.parse(text)
    const docs = parseAllDocuments(text, { schema: 'failsafe', logLevel: 'silent' })
    for (const doc of docs) {
      ensure(!doc.errors.length, '配置结构无效，请检查缩进和字段后重试')
      visit(doc, {
        Alias() {
          ensure(false, '配置使用别名，请先展开并移除敏感值后重试')
        },
        Pair(_, pair) {
          if (!isNode(pair.value)) return
          ensure(isScalar(pair.key), '请将复杂的配置键转换成普通字段后重试')
          if (isScalar(pair.key) && sensitiveKey(String(pair.key.value))) {
            const end = pair.value.range?.[1],
              start = pair.key.range?.[0]
            if (start === undefined || end === undefined) throw Error()
            ranges.push([start, end])
          }
        },
        Scalar(_, node) {
          if (node.range && sensitiveValue(String(node.value))) ranges.push([node.range[0], node.range[1]])
        },
      })
    }
  }
  let offset = 0
  const result: string[] = []
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    if (end <= offset) continue
    result.push(text.slice(offset, start), text.slice(Math.max(start, offset), end).replace(/[^\n]+/g, ' '))
    offset = end
  }
  result.push(text.slice(offset))
  return screenLines(result.join(''))
}
export default [
  {
    label: '配置',
    extensions: ['json', 'yaml', 'yml', 'xml', 'properties', 'toml', 'ini'],
    kind: 'isolated',
    version: 1,
    parse(bytes, format) {
      ensure(bytes.length <= 16 << 20, '配置文件超过 16 MiB，请拆分文件')
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n')
      ensure(!source.includes('\0'), '配置文件疑似为二进制，请另存为 UTF-8')
      const text =
        format === 'ini' || format === 'properties' ? screenLines(source, true) : screen(source, format)
      const segments = lineSegments(text)
      ensure(segments.length, '跳过敏感字段后没有可读配置，请检查原件')
      return {
        text,
        segments,
        ...(text !== source ? { warning: '已排除可能含有敏感信息的字段，原件内容不变。' } : {}),
      }
    },
  },
] satisfies Parser[]
