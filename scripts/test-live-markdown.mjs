// Seam: isolated DSH main conversation → knowledge panel → original document.
// node scripts/test-live-markdown.mjs /path/to/dsh-knowledge.tgz
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

const source = [
  '# 雾港手册',
  '',
  '- **检查** `闸门`',
  '',
  '| 设备 | 位置 |',
  '| --- | --- |',
  '| 水泵 | 北码头 |',
  '',
  '```js',
  'const open = true',
  '```',
  '',
  '[参考](https://example.invalid/doc) [危险](javascript:void%280%29)',
  '![示意图](https://example.invalid/map.png)',
  '',
  '<img src="https://example.invalid/raw.png">',
].join('\n')

await runSession(async function markdown({ fixture, page, button, click, field, shot }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('阅读验证')
  await click('创建')
  const requests = []
  page.on('request', (req) => {
    if (req.url().startsWith('https://example.invalid/')) requests.push(req.url())
  })
  await click('添加资料')
  const input = page.locator('input[aria-label="选择本地文档"]')
  await input.setInputFiles({ name: 'manual.md', mimeType: 'text/markdown', buffer: Buffer.from(source) })
  await click('查看已添加的资料')
  await button('针对本文提问').waitFor()
  const reader = page.locator('.k-reading:visible').first()
  assert(await reader.getByRole('heading', { name: '雾港手册', level: 1 }).isVisible(), 'Markdown heading')
  assert.equal(await reader.locator('li strong').innerText(), '检查')
  assert.equal(await reader.locator('li code').innerText(), '闸门')
  await reader.getByRole('cell', { name: '北码头' }).waitFor()
  await reader.locator('pre code span').getByText('const', { exact: true }).first().waitFor()
  const link = reader.getByRole('link', { name: '参考' })
  assert.equal(await link.getAttribute('href'), 'https://example.invalid/doc')
  assert.match(await link.getAttribute('rel'), /noreferrer/)
  assert.equal(await reader.getByRole('link', { name: '危险' }).count(), 0)
  await reader.getByText('示意图', { exact: true }).waitFor()
  assert.equal(await reader.locator('img').count(), 0)
  await page.keyboard.press('Control+f')
  const find = reader.getByRole('searchbox', { name: '在本文中查找' })
  assert(
    await find.evaluateAll((els) => els.some((el) => el === document.activeElement)),
    'reader find shortcut',
  )
  await find.fill('北码头')
  await find.press('Enter')
  await reader.getByRole('cell', { name: '北码头' }).locator('mark').waitFor()
  await find.press('Escape')
  assert.equal(await find.inputValue(), '')
  await shot('markdown')
  await click('关闭详情')
  await click('添加资料')
  await click('粘贴文字作为原始资料')
  await field('标题').fill('手动记录')
  const pasted = '# 值班记录\n\n备注\n\n## 交接\n\n' + source
  await field('正文').fill(pasted)
  await click('保存到原始资料')
  await reader.getByRole('heading', { name: '手动记录' }).waitFor()
  assert(await reader.getByRole('cell', { name: '北码头' }).isVisible(), 'Markdown across pasted lines')
  await click('查看 Markdown 源码')
  assert.equal(await reader.locator('pre').textContent(), pasted)
  await click('预览 Markdown')
  await reader.getByRole('heading', { name: '交接' }).waitFor()
  await click('关闭详情')
  const dir = join(fixture.cwd, '站点手册')
  mkdirSync(dir)
  writeFileSync(join(dir, 'notice.txt'), '# 保持纯文本')
  writeFileSync(join(dir, 'record.mdx'), '# 运行记录\n\n' + '检查水位。'.repeat(13000) + '\n## 确认完成')
  writeFileSync(
    join(dir, 'guide.markdown'),
    '# 操作步骤\n\n## 复核\n\n**青松防汛台**\n\n[手册](record.mdx#确认完成) [缺失](missing.md) [越界](../outside.md)',
  )
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('站点手册')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await click('保存来源并立即同步')
  await page
    .getByText(/3 份变更/)
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 60000 })
  await click('查看全部资料')
  await click('打开「notice.txt」')
  assert.equal(await reader.locator('pre').innerText(), '# 保持纯文本')
  assert(!(await button('查看 Markdown 源码').isVisible()))
  await click('关闭详情')
  await click('打开「record.mdx」')
  // One unbroken line exceeds the preview budget. It must still be readable in full.
  assert.equal(
    (await reader.locator('pre').textContent()).trimEnd(),
    '# 运行记录\n\n' + '检查水位。'.repeat(13000),
  )
  await click('下一段原文')
  await reader.getByRole('heading', { name: '确认完成' }).waitFor()
  await click('关闭详情')
  await click('打开「guide.markdown」')
  await reader.getByRole('heading', { name: '复核' }).waitFor()
  await reader.getByRole('link', { name: '缺失' }).click()
  await reader.getByText(/未找到可访问的资料/).waitFor()
  await reader.getByRole('link', { name: '越界' }).click()
  await reader.getByText(/未找到可访问的资料/).waitFor()
  await find.fill('保持草稿')
  await reader.getByRole('link', { name: '手册' }).click()
  await reader.getByRole('heading', { name: '确认完成' }).waitFor()
  await click('返回上一项')
  await reader.getByRole('heading', { name: '复核' }).waitFor()
  assert.equal(await find.inputValue(), '保持草稿')
  await click('知识搜索 · ⌘ K / Ctrl K')
  await field('搜索知识').fill('青松防汛台')
  await click('提交知识搜索')
  await page.locator('.k-hits .k-result').filter({ hasText: 'guide.markdown' }).first().click()
  assert.match(await reader.locator('mark').innerText(), /青松防汛台/)
  assert.equal(await reader.locator('strong mark').innerText(), '青松防汛台')
  await click('查看 Markdown 源码')
  assert.match(await reader.locator('mark').innerText(), /青松防汛台/)
  assert.deepEqual(requests, [])
})
