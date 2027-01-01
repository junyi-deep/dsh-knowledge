// Synthetic DSH provider. Use only ticket IDs and text delivered by the real host.
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const { prompt, results, tools } = JSON.parse(Buffer.concat(chunks).toString())
function answer() {
  if (!tools.includes('knowledge_search')) return '没有工具'
  if (prompt.includes('CiteSeriesE') && results.length < 5)
    return JSON.stringify({
      type: 'tool_use',
      name: 'knowledge_search',
      input: { query: 'CiteSeries' + 'ABCDE'[results.length], limit: 12 },
    })
  if (!results.length)
    return JSON.stringify({ type: 'tool_use', name: 'knowledge_search', input: { query: 'SyntheticOrbit' } })
  let data
  try {
    data = JSON.parse(results[0])
  } catch {
    return '没有依据'
  }
  const r = data.results?.[0]
  if (!r) return '未检索到可用证据'
  if (prompt.includes('下一节') && results.length === 1 && tools.includes('knowledge_read')) {
    return JSON.stringify({
      type: 'tool_use',
      name: 'knowledge_read',
      input: {
        libraryId: r.libraryId,
        pageId: r.pageId,
        segment: prompt.includes('复核本页') ? r.segment : r.segment + 1,
      },
    })
  }
  return results.length > 1 && !prompt.includes('CiteSeriesE')
    ? '已核对后续章节'
    : '来自 ' + r.name + ' ' + r.locator + ' ' + r.citation
}
console.log(answer())
