// Local DSH, real plugin, synthetic documents. No registered model is required.
import assert from 'node:assert/strict'
import { runUI } from './dsh-ui-test.mjs'

await runUI(async function retrieval({ page, call, click, button, field, until, shot }) {
  const { id: libraryId } = await call('library.create', { name: '发布手册' })
  const op = (command, args = {}) => call(command, { libraryId, ...args })
  const query = '灰度 发布 回滚 预案'
  const docs = [
    ['上线检查清单', '灰度发布前必须核对回滚预案。'],
    ['二期部署', '灰度发布前通知运营。'],
    ['设计规范', '使用灰度色板，检查印刷效果。'],
    ['出差流程', '先确认交通和住宿费用。'],
  ]
  for (const [title, text] of docs) await op('doc.add', { title, text })
  const nav = '知识搜索 · ⌘ K / Ctrl K'
  const root = page.locator('.k-main:visible')
  const settings = async () => {
    await click('知识库设置')
    await click('查看检索设置')
    await button('宽松').waitFor()
  }
  async function save() {
    const before = await op('retrieval.get')
    await click('保存检索设置')
    await until(async () => (await op('retrieval.get')).version > before.version, '检索设置未保存')
  }
  async function expectResults(expected, level) {
    await click(nav)
    await field('搜索知识').fill(query)
    await field('搜索知识').press('Enter')
    const list = root.locator('.k-hits .k-result')
    const check = await op('search', { query })
    const names = check.items.map((r) => r.name)
    console.log(level, names, check.filtered)
    assert.deepEqual(new Set(names), new Set(docs.slice(0, expected).map((d) => d[0])))
    assert.equal(check.items.length, expected)
    assert.equal(names[0], docs[0][0])
    await until(async () => (await list.count()) === expected, '页面条数不符')
    assert.deepEqual(new Set(await list.locator('b').allTextContents()), new Set(names))
    await shot('retrieval-' + level)
    await click('清除搜索词')
  }
  await click('知识库')
  assert.equal((await op('retrieval.get')).settings.level, 'balanced')
  for (const [name, key, n] of [
    ['宽松', 'loose', 3],
    ['均衡', 'balanced', 2],
    ['严格', 'strict', 1],
  ]) {
    await settings()
    await click(name)
    await save()
    assert.equal((await op('retrieval.get')).settings.level, key)
    await expectResults(n, key)
  }
  await op('doc.add', { title: '图片助手', text: '生成图片缩略图。获取缩略图地址。' })
  await op('doc.add', { title: '标识管理', text: '自动生成项目编号并获取唯一标识。' })
  for (const query of ['如何生成项目编号？', '如何获取唯一标识？']) {
    const results = await op('search', { query })
    assert.deepEqual(
      results.items.map((r) => r.name),
      ['标识管理'],
    )
  }
  await settings()
  await page.locator('.k-toast').waitFor({ state: 'hidden' })
  await shot('retrieval-settings')
  await click('展开高级参数')
  await click('选择检索模式')
  await page.getByRole('menuitem', { name: '混合检索', exact: true }).click()
  const spin = (name) => page.getByRole('spinbutton', { name, exact: true })
  await spin('候选数量').fill('2')
  assert(await button('保存检索设置').isDisabled())
  await spin('候选数量').fill('75')
  await spin('混合最低分').fill('0.025')
  await spin('关键词权重').fill('3')
  await spin('语义权重').fill('2')
  await spin('最低匹配度').fill('30')
  await page.locator('.k-toast').waitFor({ state: 'hidden' })
  await spin('最低匹配度').blur()
  await shot('retrieval-advanced')
  const toggle = (name) => page.getByRole('switch', { name, exact: true })
  await toggle('AI 重排').click()
  const fields = root.locator('.k-ret-field')
  assert.equal(await fields.count(), 14)
  assert.equal(await root.locator('.k-ret-help[data-tip][aria-label]').count(), 14)
  async function checkTip(target) {
    await target.scrollIntoViewIfNeeded()
    const tip = page.getByRole('tooltip').filter({ hasText: await target.getAttribute('data-tip') })
    await target.hover()
    await tip.waitFor()
    const box = await tip.boundingBox()
    const { width, height } = page.viewportSize()
    assert(box.x >= 0 && box.x + box.width <= width + 1 && box.y >= 0 && box.y + box.height <= height + 1)
    await page.mouse.move(1, 1)
    await page.keyboard.press('Escape')
    await tip.waitFor({ state: 'hidden' })
    await page.keyboard.press('Tab')
    await target.focus()
    await tip.waitFor()
    await page.keyboard.press('Escape')
    await target.blur()
  }
  await checkTip(button('混合最低分说明'))
  await page.setViewportSize({ width: 390, height: 660 })
  await checkTip(button('重排最低分说明'))
  await button('重排最低分说明').click()
  await page.getByRole('tooltip').filter({ hasText: '只调整顺序' }).waitFor()
  if (process.env.DSH_TEST_SCREENSHOTS)
    await page.screenshot({ path: process.env.DSH_TEST_SCREENSHOTS + '/retrieval-tip.png' })
  assert(await root.locator('.k-settings').evaluate((p) => p.scrollWidth <= p.clientWidth + 1))
  await page.setViewportSize({ width: 1360, height: 810 })
  await toggle('AI 重排').click()
  await save()
  const { settings: p } = await op('retrieval.get')
  assert.equal(p.candidates, 75)
  assert.equal(p.mode, 'hybrid')
  assert.equal(p.hybridScore, 0.025)
  assert.equal(p.keywordWeight, 3)
  assert.equal(p.semanticWeight, 2)
  assert.equal(p.minimum, 30)
  await expectResults(2, 'custom')
  await settings()
  await toggle('过滤低相关性结果').click()
  await save()
  await expectResults(3, 'disabled')
  await settings()
  await click('恢复均衡档位及全部默认检索参数，保存后生效')
  await save()
  assert.equal((await op('retrieval.get')).settings.hybridScore, null)
  console.log('已验证 DSH 三档检索、低相关性过滤、参数持久化、数值校验、窄屏气泡和恢复默认')
})
