import { ensure } from '../process.ts'
import { screenLines } from './sensitive.ts'
import { lineSegments } from './lines.ts'
import type { Parser, Segment } from './types.ts'

// Treat the notebook as documentation. Code and rich output are not in a
// document-only source's scope, even if they also have text/plain content.
export default [
  {
    label: 'Jupyter Notebook',
    extensions: ['ipynb'],
    kind: 'isolated',
    version: 1,
    parse(bytes) {
      ensure(bytes.length <= 32 << 20, 'Notebook 超过 32 MiB，请清除输出或拆分笔记')
      const book = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      ensure(book?.nbformat === 4 && Array.isArray(book.cells), '请将笔记另存为 Jupyter Notebook 4 格式')
      ensure(book.cells.length <= 100_000, 'Notebook 超过 10 万个单元格，请拆分笔记')
      const segments: Segment[] = []
      let skipped = 0
      for (const [i, cell] of book.cells.entries()) {
        if (cell?.cell_type !== 'markdown' && cell?.cell_type !== 'raw') {
          skipped++
          continue
        }
        const { source } = cell
        ensure(
          typeof source === 'string' ||
            (Array.isArray(source) && source.every((line: unknown) => typeof line === 'string')),
          'Notebook 单元格内容损坏，请重新导出',
        )
        const body = (typeof source === 'string' ? source : source.join('')).replace(/\r\n?/g, '\n')
        for (const part of lineSegments(screenLines(body), cell.cell_type === 'markdown')) {
          ensure(segments.length < 100_000, 'Notebook 超过 10 万段，请拆分笔记')
          segments.push({ location: '第 ' + (i + 1) + ' 个单元格 · ' + part.location, text: part.text })
        }
      }
      ensure(segments.length, '找不到可提取的说明文字，仅收录 Markdown 和原始文本单元格')
      return {
        text: segments.map((s) => s.text).join('\n\n'),
        segments,
        ...(skipped
          ? { partial: true, warning: '仅收录说明文字，已跳过 ' + skipped + ' 个代码或其他单元格及其输出' }
          : {}),
      }
    },
  },
] satisfies Parser[]
