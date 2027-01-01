// Only the isolated DSH composer, its knowledge panel and actual loopback receipts.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { respond } from './dsh-model.mjs'
import { runSession } from './dsh-ui-test.mjs'

const receipts = []
const flash = [
  ['deepseek-flash', 'rank'],
  ['deepseek-flash', 'answer'],
]
const pro = [
  ['deepseek-v4-pro', 'rank'],
  ['deepseek-v4-pro', 'answer'],
]
const check = (expected) => assert.deepEqual(receipts.splice(0), expected)
const upgrade = process.env.DSH_MODEL_UPGRADE

const lookup = '知识搜索 · ⌘ K / Ctrl K'
const ask = '基于搜索结果生成回答'
const answer = '确认启用模型问答'
const sort = '确认启用模型重排'
async function switchModel(page, name) {
  await page.getByRole('button', { name: /Select model/ }).click()
  await page.getByRole('menuitem', { name: /^Model / }).click()
  await page.getByRole('menuitemradio', { name: name === 'Flash' ? /^DeepSeek.*Flash/ : name }).click()
  await page.getByRole('button', { name: new RegExp('Select model, current .*' + name) }).waitFor()
}
async function search({ page, field }) {
  await field('搜索知识').fill('MARS')
  await field('搜索知识').press('Enter')
  await page.locator('.k-hits .k-result').filter({ hasText: 'PLUTO' }).waitFor()
}

// Keep the exact same model ID on a second loopback provider. The original
// authorization must not follow that ID when the provider changes.
async function changeProvider(ui, composer) {
  const { page, click, button, shot } = ui
  const requests = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    let body = ''
    for await (const part of req) body += part
    const data = JSON.parse(body)
    requests.push(data)
    respond(res, data, { type: 'text', text: 'Synthetic secondary' })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const press = (name) => composer.getByRole('button', { name, exact: true }).click()
    const fill = (name, value) => composer.getByRole('textbox', { name, exact: true }).fill(value)
    await press('Account menu')
    await composer
      .getByText(/^Settings/)
      .last()
      .click()
    await press('Models')
    await press('Add model provider')
    await composer.getByRole('tab', { name: 'Custom model API' }).click()
    await fill('Provider ID', 'local-test')
    await fill('Display name', 'Test Provider')
    await composer
      .getByRole('combobox', { name: 'API protocol' })
      .selectOption({ label: 'Anthropic Messages' })
    await fill('Base URL', 'http://127.0.0.1:' + server.address().port)
    await composer.getByPlaceholder('Enter your API key').fill('synthetic-test')
    await press('Add model')
    await fill('Model ID 1', 'deepseek-flash')
    await fill('Display name 1', 'Alternate Flash')
    await press('Create provider')
    await composer.getByRole('button', { name: /Edit Test Provider/ }).waitFor()
    await press('Close')
    await switchModel(composer, 'Alternate Flash')
    await page
      .getByText(/模型问答已暂停/)
      .first()
      .waitFor()
    await search(ui)
    await page
      .getByText(/AI 重排已暂停/)
      .first()
      .waitFor()
    await click('基于搜索结果查看原文摘录')
    await button('回看证据版本').waitFor()
    check([])
    assert.deepEqual(requests, [])
    await click('返回搜索结果')
    await click('前往模型与外发')
    await page
      .getByText(/默认模型.*local-test.*deepseek-flash/)
      .first()
      .waitFor()
    await shot('provider')
    // Ordinary chat verifies that the second endpoint is live.
    const input = composer.locator('[data-composer-input=true][contenteditable=true]').first()
    await input.fill('ORDINARY236')
    await input.press('Enter')
    await ui.until(() => requests.length, '新提供商没有收到普通对话请求')
    assert.equal(requests[0].model, 'deepseek-flash')
    assert.match(JSON.stringify(requests[0].messages), /ORDINARY236/)
    assert.doesNotMatch(JSON.stringify(requests), /PLUTO|MARS/)
    await composer.getByText('Synthetic secondary', { exact: true }).last().waitFor()
    await switchModel(composer, 'Flash')
    await click(lookup)
    await page.getByText(/AI 重排将问题/).waitFor()
    await search(ui)
    await click(ask)
    await page.locator('.k-answer').getByText('Synthetic fixture', { exact: true }).waitFor()
    await click('返回搜索结果')
    check(flash)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

await runSession(
  [
    async function changed(ui) {
      const { page, click, field, button, shot } = ui
      const composer = await page.context().newPage()
      await composer.goto(page.url())
      await click('知识库')
      await button('添加资料').waitFor({ timeout: 120000 })
      await click('添加资料')
      await click('粘贴文字作为原始资料')
      await field('标题').fill('Orbit')
      await field('正文').fill('MARS PLUTO')
      await click('保存到原始资料')
      await page.locator('.k-reading').getByText(/PLUTO/).first().waitFor()
      await click('关闭详情')
      await click('知识库设置')
      await page.getByLabel('允许使用 DSH 默认模型回答库内提问').check()
      await click(answer)
      await click('查看检索与处理')
      await click('展开高级参数')
      await page.getByRole('switch', { name: 'AI 重排' }).click()
      await click(sort)
      await click(lookup)
      await page.getByText(/AI 重排将问题/).waitFor()
      await search(ui)
      await click(ask)
      await page.locator('.k-answer').getByText('Synthetic fixture', { exact: true }).waitFor()
      await click('返回搜索结果')
      check(flash)
      if (upgrade) return
      await changeProvider(ui, composer)
      await switchModel(composer, 'Pro')
      // The composer shows an optimistic model while DSH persists the new default.
      await page
        .getByText(/模型问答已暂停/)
        .first()
        .waitFor()
      await search(ui)
      await page
        .getByText(/AI 重排已暂停/)
        .first()
        .waitFor()
      await page
        .getByText(/模型问答已暂停/)
        .first()
        .waitFor()
      await shot('switch')
      await click('基于搜索结果查看原文摘录')
      await button('回看证据版本').waitFor()
      check([])
      await click('返回搜索结果')
      await switchModel(composer, 'Flash')
      await page.getByText(/AI 重排将问题/).waitFor()
      await search(ui)
      await click(ask)
      await page.locator('.k-answer').getByText('Synthetic fixture', { exact: true }).waitFor()
      check(flash)
      await click('返回搜索结果')
      await switchModel(composer, 'Pro')
      await click('前往模型与外发')
      await page
        .getByText(/默认模型.*deepseek-v4-pro/)
        .first()
        .waitFor()
      await page.getByText(/库内回答.*flash.*已暂停/).waitFor()
      await page.getByText(/模型重排.*flash.*已暂停/).waitFor()
      await shot('scope')
      // Ordinary chat still follows DSH, with no knowledge sent along.
      const input = composer.locator('[data-composer-input=true][contenteditable=true]').first()
      await input.fill('ORDINARY835')
      await input.press('Enter')
      await ui.until(() => receipts.length, '没有收到普通对话请求')
      check([['deepseek-v4-pro', 'chat']])
      await click('调整本库模型问答授权')
      await click(answer)
      await click(lookup)
      await search(ui)
      await click(ask)
      await page.locator('.k-answer').getByText('Synthetic fixture', { exact: true }).waitFor()
      check([pro[1]])
      await click('返回搜索结果')
      await click('前往模型与外发')
      await click('调整本库模型重排授权')
      await click(sort)
      await click(lookup)
      await page.getByText(/AI 重排将问题/).waitFor()
      await search(ui)
      await click(ask)
      await page.locator('.k-answer').getByText('Synthetic fixture', { exact: true }).waitFor()
      check(pro)
    },
    async function restart(ui) {
      const { page, click, button } = ui
      await click('知识库')
      await button(lookup).waitFor({ timeout: 120000 })
      await click(lookup)
      if (upgrade) {
        await search(ui)
        await page
          .getByText(/AI 重排已暂停/)
          .first()
          .waitFor()
        await click('基于搜索结果查看原文摘录')
        await button('回看证据版本').waitFor()
        check([])
        await click('返回搜索结果')
        await click('前往模型与外发')
        await page.getByText(/库内回答.*旧版未记录/).waitFor()
        await page.getByText(/模型重排.*旧版未记录/).waitFor()
        await click('调整本库模型问答授权')
        await click(answer)
        await click('查看检索与处理')
        await click('展开高级参数')
        await click(sort)
        await click(lookup)
      }
      await page.getByText(/AI 重排将问题/).waitFor()
      await search(ui)
      await click(ask)
      await page.locator('.k-answer').getByText('Synthetic fixture', { exact: true }).waitFor()
      check(upgrade ? flash : pro)
      await click('返回搜索结果')
      await click('知识库设置')
      assert.equal(await button(answer).count(), 0)
      await page.getByLabel('允许使用 DSH 默认模型回答库内提问').uncheck()
      await click('查看检索与处理')
      await click('展开高级参数')
      await page.getByRole('switch', { name: 'AI 重排' }).click()
      await click(lookup)
      await search(ui)
      assert.equal(await button(ask).count(), 0)
      check([])
    },
  ],
  {
    beforeStart(fixture, index) {
      if (index && upgrade) fixture.run(['plugin', '--profile', 'web', 'add', upgrade], { timeout: 240000 })
    },
    observe({ prompt }, block, model) {
      if (prompt.startsWith('Generate the session title')) return
      if (prompt.includes('ORDINARY835') && !prompt.includes('PLUTO')) {
        receipts.push([model, 'chat'])
        block.text = 'Synthetic chat'
        return
      }
      const rank = prompt.includes('每条候选片段')
      receipts.push([model, rank ? 'rank' : 'answer'])
      if (rank) block.text = '[100]'
    },
  },
)
