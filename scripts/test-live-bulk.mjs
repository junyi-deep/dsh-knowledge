// node scripts/test-live-bulk.mjs /path/to/dsh-knowledge.tgz
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { runUI } from './dsh-ui-test.mjs'

await runUI(async function bulk({ page, fixture, call, click, button, field, until, shot }) {
  const sessionId = await until(
    async () => (await call('session.list')).items[0]?.id,
    'Missing isolated DSH session',
  )
  const named = (name, n) => name + ' ' + String(n).padStart(2, '0')
  const library = async (name) => (await call('library.create', { name })).id
  const primary = await library('01 资料中心')
  const secondary = await library('02 研发组')
  const owner = (op, input = {}) => call(op, { libraryId: primary, ...input })
  const grant = () => owner('grant.get', { sessionId })
  const state = () => call('grant.session', { sessionId })
  const libraries = []
  for (let j = 1; j <= 56; j++) libraries.push(await library(named('业务知识库', j)))
  async function source(name, libraryId = primary) {
    const location = join(fixture.cwd, randomUUID())
    mkdirSync(location)
    const { token } = await call('source.preview', { libraryId, config: { name, location, kind: 'local' } })
    return (await call('source.save', { token, libraryId, confirmed: true, requestId: randomUUID() })).id
  }
  const sources = []
  for (let j = 1; j <= 53; j++) sources.push(await source(named('研发资料', j)))
  const special = await source('行政备忘')
  const covered = await source('团队资料', secondary)
  for (let j = 1; j <= 54; j++)
    await owner('doc.add', { title: named('会议纪要', j), text: '合成测试 ' + j, tags: [named('标签', j)] })
  const tag = (await owner('tag.list', { query: '标签 01' })).items[0].id
  await owner('grant.set', { sessionId, raw: { tagIds: [tag] }, expectedRevision: 0 })
  const matching = await owner('grant.choices', { kind: 'source', query: '研发资料', all: true })
  assert.deepEqual(matching.items.map((r) => r.id).sort(), [...sources].sort())
  assert.equal((await owner('grant.choices', { kind: 'source', query: '团队资料', all: true })).total, 0)
  assert.equal(
    (await call('grant.choices', { kind: 'source', query: '研发组', all: true })).items[0].id,
    covered,
  )
  const dialog = page.getByRole('dialog', { name: '会话知识库' })
  const box = (name) => page.getByRole('checkbox', { name, exact: true })
  const tab = (name) => dialog.getByRole('tab', { name, exact: true })
  const next = async (container) => container.getByRole('button', { name: '下一页', exact: true }).click()
  const open = async () => {
    await click('配置当前会话的知识库')
    await tab('知识库').waitFor()
  }
  const save = async () => {
    await click('保存选择')
    await dialog.waitFor({ state: 'hidden' })
  }
  async function bounded(locator, limit) {
    await locator.waitFor()
    const size = await locator.evaluate((el) => ({
      height: el.clientHeight,
      scrolls: el.scrollHeight > el.clientHeight + 2,
      fits: el.scrollWidth <= el.clientWidth + 1,
      hiddenActions: el.closest('[role="dialog"]')?.getBoundingClientRect().bottom > innerHeight,
    }))
    assert(
      size.height > 50 && size.height <= limit && size.scrolls && size.fits && !size.hiddenActions,
      JSON.stringify(size),
    )
    await locator.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    assert(await locator.evaluate((el) => el.scrollTop > 0))
    await locator.evaluate((el) => {
      el.scrollTop = 0
    })
  }
  const checked = async (name, yes = true) => {
    const input = box(name)
    await input.waitFor()
    await until(async () => (await input.isChecked()) === yes, 'Checkbox state mismatch ' + name)
  }
  await open()
  await box('01 资料中心').waitFor()
  await bounded(dialog.locator('.k-grant-list'), 280)
  await shot('grants-many-libraries')
  await click('全选所有页当前的知识库')
  await checked('01 资料中心')
  await next(dialog)
  await checked('业务知识库 25')
  await next(dialog)
  await checked('业务知识库 56')
  await click('取消全选所有页当前的知识库')
  await checked('业务知识库 56', false)
  await field('搜索知识库').fill('业务知识库')
  await click('全选所有页匹配的知识库')
  await checked('业务知识库 01')
  await click('清除搜索词')
  await checked('01 资料中心', false)
  await box('02 研发组').check()
  await tab('知识源').click()
  await field('搜索知识源').fill('团队资料')
  await checked('团队资料 · 02 研发组 · 已选整库')
  assert(await box('团队资料 · 02 研发组 · 已选整库').isDisabled())
  await click('取消全选所有页匹配的知识源')
  await checked('团队资料 · 02 研发组 · 已选整库')
  await field('搜索知识源').fill('研发资料')
  await click('全选所有页匹配的知识源')
  await checked('研发资料 01 · 01 资料中心')
  await next(dialog)
  await checked('研发资料 26 · 01 资料中心')
  await next(dialog)
  await checked('研发资料 53 · 01 资料中心')
  await field('搜索知识源').fill('研发资料 5')
  await click('取消全选所有页匹配的知识源')
  await checked('研发资料 53 · 01 资料中心', false)
  await click('清除搜索词')
  await checked('研发资料 01 · 01 资料中心')
  await page.setViewportSize({ width: 390, height: 635 })
  await bounded(dialog.locator('.k-grant-list'), 250)
  await shot('grants-many-mobile')
  await page.setViewportSize({ width: 360, height: 500 })
  const positions = await dialog.evaluate((el) => {
    const rect = (selector) => el.querySelector(selector).getBoundingClientRect()
    return {
      list: rect('.k-grant-list').bottom,
      pager: rect('.k-pager').top,
      footer: rect('footer').bottom,
      window: innerHeight,
    }
  })
  assert(positions.list <= positions.pager && positions.footer <= positions.window, JSON.stringify(positions))
  await shot('grants-many-short')
  await save()
  const first = await grant()
  assert.equal(first.raw.all, false)
  assert.deepEqual(first.raw.tagIds, [tag])
  assert.deepEqual(first.raw.sourceIds.sort(), sources.slice(0, 49).sort())
  const current = (await state()).grants
  assert.equal(current.length, 58)
  assert(libraries.every((id) => current.find((g) => g.libraryId === id)?.raw.all))
  assert(current.find((g) => g.libraryId === secondary)?.raw.all)
  await page.setViewportSize({ width: 1360, height: 810 })
  await open()
  await click('取消全选所有页当前的知识库')
  await checked('02 研发组', false)
  await tab('知识源').click()
  await click('全选所有页当前的知识源')
  await checked('研发资料 02 · 01 资料中心')
  await save()
  const all = await grant()
  assert.deepEqual(all.raw.sourceIds.sort(), [...sources, special].sort())
  assert.deepEqual(all.raw.tagIds, [tag])
  assert(!all.raw.all)
  assert.equal((await state()).grants.length, 2)
  const newSource = await source('后续知识源')
  await library('后续新库')
  assert(!(await grant()).raw.sourceIds.includes(newSource))
  assert.equal((await state()).grants.length, 2)
  console.log(
    'Cross-page selection, filtered deselection, full-library coverage, future sources and tag isolation passed',
  )

  await click('知识库')
  await click('切换知识库')
  const switcher = page.getByRole('dialog', { name: '切换知识库' })
  await button('01 资料中心').waitFor()
  await bounded(switcher.locator('.k-choices'), 292)
  await shot('grants-many-switcher')
  await next(switcher)
  await button('业务知识库 25').waitFor()
  await field('搜索知识库').fill('01 资料中心')
  await click('01 资料中心')
  await switcher.waitFor({ state: 'hidden' })
  await click('查看标签管理')
  const settings = page.locator('.k-settings:visible')
  await button('筛选 标签 01').waitFor()
  await bounded(settings.locator('.k-settings-list'), 485)
  await next(settings)
  await button('筛选 标签 31').waitFor()
  await click('查看使用权限')
  await page
    .getByRole('button', { name: /^设置「.*」的知识库权限$/ })
    .first()
    .click()
  await click('选知识源')
  const picker = page.getByRole('dialog', { name: '选择知识源' })
  await checked('研发资料 01')
  await click('取消全选所有页当前的知识源')
  await checked('研发资料 01', false)
  await field('搜索知识源').fill('研发资料')
  await click('全选所有页匹配的知识源')
  await checked('研发资料 01')
  await next(picker)
  await checked('研发资料 26')
  await shot('grants-many-scope')
  await click('确认选择')
  await bounded(settings.locator('.k-selected-scopes'), 166)
  await shot('grants-many-saved')
  await click('保存会话权限')
  await until(async () => (await grant()).raw.sourceIds.length === 53, 'Settings grant not updated')
  const scoped = await grant()
  assert.deepEqual(scoped.raw.tagIds, [tag])
  assert.deepEqual(scoped.raw.sourceIds.sort(), [...sources].sort())
  await click('选标签')
  const tagDialog = page.getByRole('dialog', { name: '选择标签' })
  await checked('标签 01')
  assert.equal(await tagDialog.locator('.k-grant-bulk').count(), 0)
  await next(tagDialog)
  await checked('标签 26', false)
  await click('取消选择')
  for (let j = 1; j <= 12; j++)
    await owner('connection.create', { name: named('连接', j), raw: { tagIds: [tag] } })
  await click('查看CLI 与 MCP')
  await button('查看 连接 12 的接入配置').waitFor()
  assert.equal(await settings.locator('.k-connection').count(), 10)
  await next(settings)
  await button('查看 连接 01 的接入配置').waitFor()
  await click('新建连接，默认只读，可选管理知识')
  await field('连接名称').fill('跨页只读')
  await click('选知识源')
  await field('搜索知识源').fill('研发资料')
  await click('全选所有页匹配的知识源')
  await checked('研发资料 01')
  await click('确认选择')
  await click('创建')
  await button('查看 跨页只读 的接入配置').waitFor()
  const connection = (await owner('connection.list')).items.find((c) => c.name === '跨页只读')
  assert.equal(connection.access, 'read')
  assert.equal(connection.raw.all, false)
  assert.deepEqual(connection.raw.sourceIds.sort(), [...sources].sort())
  assert.deepEqual(connection.raw.tagIds, [])
  await button('测试连接').waitFor()
  await bounded(settings.locator('.k-connection-scope'), 114)
  await shot('grants-many-mcp')
  await click('下载原文的独立副本，撤权后仍可使用')
  const preview = page.getByRole('dialog', { name: '导出离线快照' })
  await bounded(preview.locator('.k-choices'), 292)
  await next(preview)
  await preview.getByText(/第 2 页/).waitFor()
  await click('放弃并关闭')
  await click('知识库设置')
  await click('查看存储管理')
  await click('查看各库空间占用')
  await bounded(settings.locator('.k-settings-list'), 485)
  await click('查看下一页空间占用')
  await click('查看操作记录')
  await bounded(settings.locator('.k-settings-list'), 485)
  await click('查询更早的记录')
  await click('查看知识源')
  await click('查看定时任务')
  await click('新建定时任务')
  const form = page.locator('.sync-form:visible')
  await next(form)
  await form.getByText(/第 2 页/).waitFor()
  await field('搜索所属知识源').fill('行政备忘')
  await until(
    async () => (await form.getByRole('option', { name: '行政备忘' }).count()) === 1,
    'Source picker lost an option',
  )
  console.log(
    'Library switcher, tags, scope, connections, snapshot, storage, log and schedule pagination passed',
  )
})
