// Public panel only. Resize the list during sync to exercise a refresh
// near completion, then submit again without changing the filter.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { importSample, writeSample } from './fixtures/scale.mjs'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function repeatSync(ui) {
  const { fixture, page, button, click, shot } = ui
  const name = '连续同步'
  const sources = Array.from({ length: 100 }, (_, i) => {
    const location = join(fixture.cwd, String(i))
    mkdirSync(location)
    return { id: randomUUID(), enabled: 1, config: { kind: 'local', name: '目录' + i, location } }
  })
  const path = writeSample(fixture.cwd, { name, blobs: [Buffer.from('值班手册')], sources })
  await importSample(ui, path, name)
  await click('查看知识源')
  const size = page.getByLabel('选择每页数量')
  await size.selectOption('100')
  await page.getByText('按原路径重连（本页 100）').waitFor()
  await click('集中重连本机来源和 Git 仓库')
  await click('确认按原路径重连')
  await page.getByText('已重连 100 个来源', { exact: true }).waitFor({ timeout: 180000 })
  const ready = page.locator('.sync-source[aria-busy=false]')
  await ready.locator('.sync-result').filter({ hasText: '无变更' }).nth(99).waitFor({ timeout: 90000 })
  await page.getByLabel('筛选状态', { exact: true }).selectOption('enabled')
  const banner = page.locator('.sync-banner[role=status]')
  const alert = page.locator('.sync-banner[role=alert]')
  const done = banner.getByText('同步完成 100 / 100 · 跳过 0 个来源', { exact: true })
  for (let round = 1; round <= 5; round++) {
    await click('同步筛选结果（100）')
    await banner.or(alert).first().waitFor()
    assert.deepEqual(await alert.allInnerTexts(), [], '第 ' + round + ' 次同步被拒绝')
    for (let i = 0; i < 20 && !(await done.isVisible()); i++) {
      await size.selectOption(i % 2 ? '100' : '50')
      await ready.waitFor()
      await banner.waitFor()
    }
    await done.waitFor({ timeout: 90000 })
    await ready.waitFor()
    const running = await ready
      .locator('.sync-result')
      .filter({ hasText: /运行中|排队中/ })
      .count()
    assert.equal(running, 0, '汇总完成时仍有本次同步的来源在运行')
    await click('收起本次同步结果')
    await banner.waitFor({ state: 'hidden' })
    console.log({ round, running })
  }
  await size.selectOption('100')
  for (const source of ['目录0', '目录99']) {
    await click('查看知识源详情 ' + source)
    await click('查看运行记录')
    const rows = page.locator('.sync-run[aria-busy=false] tbody tr')
    await rows.first().waitFor()
    assert.equal(await rows.count(), 6)
    assert.equal(await rows.filter({ hasText: '批量同步' }).filter({ hasText: '成功' }).count(), 5)
    assert(await button('查看下一页').isDisabled())
    await click('返回全部知识源')
  }

  // Keep the first window on its reviewed list while another window changes
  // the filter's membership. Deselecting must not widen or retry a stale batch.
  const peer = await page.context().newPage()
  await peer.goto(page.url())
  const other = (name) => peer.getByRole('button', { name, exact: true }).first()
  await other('知识库').click()
  await other('查看知识源').click()
  await page.getByRole('checkbox', { name: '选择 目录0', exact: true }).check()
  await other('停用来源 目录0').click()
  await other('启用来源 目录0').waitFor()
  await peer.close()
  await button('刷新查看最新变更').waitFor({ timeout: 30000 })
  await click('取消全部选择')
  await click('同步筛选结果（100）')
  const conflict = alert.getByText('知识源已更新，请核对列表后再同步')
  await conflict.waitFor()
  await button('同步筛选结果（99）').waitFor({ timeout: 30000 })
  assert(await conflict.isVisible(), '后台刷新不能清除同步失败原因')
  const close = button('关闭同步提醒')
  const tip = page.getByRole('tooltip').filter({ hasText: '关闭同步提醒' })
  await close.hover()
  await tip.waitFor()
  await page.mouse.move(1, 1)
  await tip.waitFor({ state: 'hidden' })
  await button('重新加载列表').focus()
  await page.keyboard.press('Tab')
  await tip.waitFor()
  await shot('stale-list')
  await click('同步筛选结果（99）')
  await banner.getByText('同步完成 99 / 99 · 跳过 0 个来源', { exact: true }).waitFor({ timeout: 90000 })
  assert.equal(await alert.count(), 0)
  await click('查看知识源详情 目录99')
  await click('查看运行记录')
  const batches = page.locator('.sync-run[aria-busy=false] tbody tr').filter({ hasText: '批量同步' })
  await batches.first().waitFor()
  assert.equal(await batches.count(), 6, '拒绝的批次不能自动重发')
})
