// Agreed seam — isolated DSH main conversation and its visible knowledge panel.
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

await runSession(async function moreFormats({ page, click, button, field, fixture }) {
  console.log('DSH', fixture.version)
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 30000 })
  await click('新建知识库')
  await field('新建知识库').fill('扩展格式')
  await click('创建')
  const samples = [['实验.ipynb', notebook, '赤铁脉象', /第 2 个单元格/]]
  await click('添加资料')
  const input = page.locator('input[aria-label="选择本地文档"]')
  await input.waitFor({ state: 'attached' })
  const accepted = (await input.getAttribute('accept')).split(',')
  for (const [name] of samples) assert(accepted.includes('.' + name.split('.').at(-1)), name)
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
  for (const [name, , term, location] of samples) {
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
