// Agreed seam — isolated DSH main conversation and its visible knowledge panel.
import { CFB } from '@e965/xlsx'
import sharp from 'sharp'
import { createCanvas } from '@napi-rs/canvas'
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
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
function scan(text) {
  const canvas = createCanvas(900, 300)
  const c = canvas.getContext('2d')
  c.fillStyle = 'white'
  c.fillRect(0, 0, 900, 300)
  c.fillStyle = 'black'
  c.font = 'bold 75px Arial'
  c.fillText(text, 100, 180)
  return canvas.toBuffer('image/png')
}

async function bitmap() {
  const rgb = await sharp(scan('SATURN 7352')).removeAlpha().raw().toBuffer()
  const b = Buffer.alloc(54 + rgb.length)
  b.write('BM')
  for (const [offset, n] of [
    [2, b.length],
    [10, 54],
    [14, 40],
    [18, 900],
    [22, 300],
    [34, rgb.length],
  ])
    b.writeUInt32LE(n, offset)
  b.writeUInt16LE(1, 26)
  b.writeUInt16LE(24, 28)
  for (let y = 0; y < 300; y++)
    for (let x = 0; x < 900; x++) {
      const i = (y * 900 + x) * 3
      b.writeUIntBE(rgb.readUIntLE(i, 3), 54 + ((299 - y) * 900 + x) * 3, 3)
    }
  return b
}

await runSession(async function moreFormats({ page, click, button, field, fixture }) {
  console.log('DSH', fixture.version)
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('扩展格式')
  await click('创建')
  const samples = [
    ['扫描.tiff', await sharp(scan('ORBIT 9573')).tiff().toBuffer(), 'ORBIT', /图片 1/],
    ['清单.bmp', await bitmap(), 'SATURN', /图片 1/],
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
  await button('查看已添加的资料').waitFor({ timeout: 60000 })
  assert.equal(
    await page.getByRole('dialog').getByRole('alert').count(),
    0,
    await page.getByRole('dialog').last().innerText(),
  )
  await click('查看已添加的资料')
  await click('知识库设置')
  await click('查看检索与处理')
  await click('查看手动资料与图片')
  await page.getByText(/已识别 2 页/).waitFor({ timeout: 165000 })
  await click('查看全部资料')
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
    assert.equal(await button('使用系统默认应用打开原件').count(), 0)
    await click('关闭详情')
  }
  await query('forbiddenContent')
  await page.getByText('没有匹配的资料').first().waitFor()

  await click('知识库设置')
  await click('查看数据管理')
  await click('导出知识库')
  await field('导出目录').fill(fixture.cwd)
  await click('生成迁移文件')
  await page
    .getByText(/已导出至/)
    .first()
    .waitFor()
  const path = join(
    fixture.cwd,
    readdirSync(fixture.cwd).find((name) => name.endsWith('.dshkb')),
  )
  const pkg = readFileSync(path)
  for (const [name, data] of samples) assert(pkg.includes(Buffer.from(data)), name)
  await click('导入知识库')
  await field('迁移文件路径').fill(path)
  await click('检查迁移文件')
  await click('确认导入')
  await page
    .getByText(/已导入.*扩展格式（副本）/)
    .first()
    .waitFor()
  await click('切换知识库')
  await click('扩展格式（副本）')
  await click('查看全部资料')
  await click('打开「地图.epub」')
  await page
    .locator('.k-reader')
    .getByText(/铁矿回路/)
    .first()
    .waitFor()
  await click('下一段原文')
  await page
    .locator('.k-reader')
    .getByText(/星辰海图/)
    .first()
    .waitFor()
  await click('关闭详情')

  const dir = join(fixture.cwd, '航图')
  mkdirSync(dir)
  for (const [name, data] of samples) writeFileSync(join(dir, name), data)
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('巡检记录')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await page
    .locator('.sync-preview')
    .getByText(/匹配 6 份资料/)
    .first()
    .waitFor()
  await click('保存来源并立即同步')
  await page
    .getByText(/6 份变更/)
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 120000 })
  writeFileSync(join(dir, '航线.zip'), archive({ 'notes/check.md': '青瓷引航' }))
  // Unchanged scans awaiting OCR must not be submitted as new revisions.
  await click('立即同步 巡检记录')
  await page
    .getByText(/1 份变更/)
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 60000 })
  await click('知识搜索 · ⌘ K / Ctrl K')
  await query('青瓷引航')
  await page
    .locator('.k-main .k-hits .k-result')
    .filter({ hasText: '航线.zip' })
    .filter({ hasText: '青瓷引航' })
    .first()
    .click()
  await page.locator('pre.k-original:visible').filter({ hasText: '青瓷引航' }).first().waitFor()
  await click('关闭详情')

  await click('查看全部资料')
  await click('添加资料')
  await input.setInputFiles([
    {
      name: '超限.zip',
      mimeType: 'application/zip',
      buffer: archive({ 'too-big.md': Buffer.alloc((8 << 20) + 1, 65) }),
    },
    { name: '外部声明.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<!DOCTYPE svg>' + svg) },
  ])
  const problem = page.getByRole('dialog').getByRole('alert')
  await problem.getByText(/超限.zip.*展开超限/).waitFor({ timeout: 60000 })
  await problem.getByText(/外部声明.svg.*DOCTYPE/).waitFor()
  await click('查看已添加的资料')
  await page.getByRole('heading', { name: '超限.zip', exact: true }).waitFor()
  await click('重新提取此份资料')
  await page.getByText(/重试后仍无法提取/).waitFor()
  await page
    .getByText(/压缩包展开超限/)
    .first()
    .waitFor()
})
