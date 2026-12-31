import { ensure } from '../process.ts'
// Keep one source identity and revision. Scan large text without making
// an array of every line or passing a multi-megabyte line to the tokenizer.
export function lineSegments(text: string, markdown = false) {
  const parts: { location: string; text: string }[] = []
  const width = 16_384
  let start = 0,
    first = 1,
    line = 1
  function emit(end: number, last: number) {
    const body = text.slice(start, end)
    ensure(parts.length < 100_000, '正文超过 10 万段，请拆分文档')
    if (body.trim()) parts.push({ location: '第 ' + first + '–' + last + ' 行', text: body })
    start = end
    first = line
  }
  for (let pos = 0; pos < text.length; line++) {
    const newline = text.indexOf('\n', pos)
    const end = newline < 0 ? text.length : newline + 1
    if (
      pos > start &&
      (end - start > width ||
        (pos - start >= 2048 && line - first >= 50) ||
        (markdown && /^#{1,6}\s/.test(text.slice(pos, pos + 7))))
    )
      emit(pos, line - 1)
    while (end - start > width) {
      let cut = start + width
      if (/[\uDC00-\uDFFF]/.test(text[cut])) cut--
      emit(cut, line)
    }
    if (start === end - 1 && text[start] === '\n') {
      start = end
      first = line + 1
    }
    pos = end
  }
  emit(text.length, line - 1)
  return parts
}
