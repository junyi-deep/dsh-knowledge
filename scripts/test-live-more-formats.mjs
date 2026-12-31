// Agreed seam — isolated DSH main conversation and its visible knowledge panel.
import { CFB } from '@e965/xlsx'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const notebook = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: [
    { cell_type: 'code', source: 'print("forbiddenContent")', outputs: [{ text: 'forbiddenContent' }] },
    { cell_type: 'markdown', source: ['赤铁', '脉象\n', 'password=forbiddenContent'] },
  ],
})

function archive(files) {
  const zip = CFB.utils.cfb_new()
  for (const [name, value] of Object.entries(files)) CFB.utils.cfb_add(zip, name, Buffer.from(value))
  return CFB.write(zip, { type: 'buffer', fileType: 'zip' })
}
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg"><defs><text>forbiddenContent</text></defs><script>forbiddenContent</script><foreignObject>forbiddenContent</foreignObject><text>蓝铜<tspan>回路</tspan></text></svg>'
const epub = archive({
  mimetype: 'application/epub+zip',
  'META-INF/container.xml':
    '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  'OPS/book.opf':
    '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.svg" media-type="image/svg+xml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
  'OPS/a.xhtml':
    '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>星辰海图</p><script>forbiddenContent</script></body></html>',
  'OPS/b.svg': svg.replace('蓝铜', '铁矿'),
  'OPS/other.xhtml': '<p>forbiddenContent</p>',
})
const zip = archive({
  'notes/check.md': '金砂航线\napi_key=forbiddenContent',
  '.private/hidden.md': 'forbiddenContent',
  'credentials.txt': 'forbiddenContent',
  'skip.js': 'forbiddenContent',
  'nested.zip': archive({ 'nested.md': 'forbiddenContent' }),
  'skip.yaml': 'forbiddenContent',
})
await runSession(async function moreFormats({ page, click, button, field, fixture }) {
  console.log('DSH', fixture.version)
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 30000 })
  await click('新建知识库')
  await field('新建知识库').fill('扩展格式')
  await click('创建')
  const samples = [
    ['实验.ipynb', notebook, '赤铁脉象', /第 2 个单元格/],
    ['地图.epub', epub, '星辰海图', /第 2 章.*a\.xhtml/],
    ['图例.svg', svg, '蓝铜回路', /第 1 段/],
    ['航线.zip', zip, '金砂航线', /check\.md.*第 1/],
  ]
  await click('添加资料')
  const input = page.locator('input[aria-label="选择本地文档"]')
  await input.waitFor({ state: 'attached' })
  const accepted = (await input.getAttribute('accept')).split(',')
  assert.deepEqual(
    samples.filter(([name]) => !accepted.includes('.' + name.split('.').at(-1))).map(([name]) => name),
    [],
  )
  await input.setInputFiles(
    samples.map(([name, data]) => ({
      name,
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(data),
    })),
  )
  await click('确认加入本库')
  if (samples.length > 1) await click('查看已添加的资料')
  else await button('针对本文提问').waitFor()
  await click('知识搜索 · ⌘ K / Ctrl K')
  const query = async (term) => {
    await field('搜索知识').fill(term)
    await click('提交知识搜索')
  }
  for (const [name, , term, location] of [...samples, ['地图.epub', epub, '铁矿回路', /第 1 章.*b\.svg/]]) {
    await query(term)
    const result = page.locator('.k-main .k-hits .k-result').filter({ hasText: name }).first()
    assert.match(await result.innerText(), location)
    await result.click()
    const reader = page.locator('pre.k-original:visible').first()
    await reader.filter({ hasText: term }).waitFor()
    assert.doesNotMatch(await reader.innerText(), /forbiddenContent/)
    await click('关闭详情')
  }
  await query('forbiddenContent')
  await page.getByText('没有匹配的资料').first().waitFor()
})
