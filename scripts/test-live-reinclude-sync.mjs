// Two windows of one isolated DSH session. Keep automatic directory updates
// off so only the explicit re-inclusion requests can trigger another scan.
import assert from 'node:assert/strict'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

const names = ['重收甲.md', '重收乙.md']
async function waitForOffline(page) {
  for (const name of names) {
    await page
      .locator('.k-doc-row')
      .filter({ hasText: name })
      .getByText(/自动等待.*目录不可用/)
      .waitFor({ timeout: 30000 })
  }
}
await runSession([
  async function reincludeSync({ page, click, button, field, fixture }) {
    const dir = join(fixture.cwd, '资料目录')
    mkdirSync(dir)
    for (const name of names) writeFileSync(join(dir, name), '旧资料 ' + name)
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('同步接续')
    await click('创建')
    await click('查看知识源')
    await click('新增知识源')
    await field('来源名称').fill('目录来源')
    await field('目录或文件绝对路径').fill(dir)
    await click('检查来源范围与可读资料')
    await click('保存来源并立即同步')
    await page.locator('tbody .sync-result').filter({ hasText: '2 份变更' }).waitFor({ timeout: 45000 })
    await click('查看知识源详情 目录来源')
    await page.getByLabel('此来源更新频率').selectOption('off')
    await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    await click('查看已收录资料')
    const all = page.getByRole('checkbox', { name: '选择本页资料' })
    await all.check()
    await click('按归属移除所选资料')
    await click('管理排除项')
    for (const name of names) await button('重新收录「' + name + '」').waitFor()
    await all.check()

    const peer = await page.context().newPage()
    await peer.setViewportSize({ width: 1840, height: 920 })
    await peer.goto(page.url())
    const action = (name) => peer.getByRole('button', { name, exact: true }).first().click()
    await action('知识库')
    await action('查看知识源')
    await peer.getByRole('button', { name: '立即同步 目录来源' }).waitFor()
    for (let n = 0; n < 60; n++) writeFileSync(join(dir, n + '.html'), '<h1>附录 ' + n + '</h1>')
    await action('立即同步 目录来源')
    // Extraction progress proves this scan has already skipped our excluded pair.
    await peer
      .locator('tbody .sync-result')
      .filter({ hasText: /已提取 [1-9]\d? \/ 60/ })
      .waitFor({ timeout: 45000 })
    for (const name of names) writeFileSync(join(dir, name), '续收新版 ' + name)
    await click('重新收录所选资料')
    await action('查看知识源详情 目录来源')
    await action('查看运行记录')
    const runs = peer.locator('tbody tr').filter({ hasText: '目录来源' })
    const manual = runs.filter({ hasText: '手动' })
    const follow = runs.filter({ hasText: '重新收录' })
    await follow.filter({ hasText: '排队中' }).waitFor()
    assert.match(await manual.innerText(), /运行中/)
    await follow.filter({ hasText: '成功' }).waitFor({ timeout: 120000 })
    assert.equal(await runs.count(), 3)
    assert.match(await manual.innerText(), /新增 60/)
    await peer.close()
    await click('返回知识源详情')
    await click('返回全部知识源')
    await click('查看全部资料')
    await field('按名称查找资料').fill('重收')
    for (const name of names) {
      await click('打开「' + name + '」')
      await page
        .locator('.k-reader')
        .getByText('续收新版 ' + name)
        .waitFor()
      await click('关闭详情')
    }

    // While the original root is offline, both requests must remain traceable.
    await all.check()
    await page.getByText('已选 2 份', { exact: true }).waitFor()
    await click('按归属移除所选资料')
    await page.getByText(/排除 2 份/).waitFor()
    await click('查看知识源')
    await click('查看知识源详情 目录来源')
    await click('查看已收录资料')
    await click('管理排除项')
    for (const name of names) await button('重新收录「' + name + '」').waitFor()
    renameSync(dir, dir + '.offline')
    await all.check()
    await click('重新收录所选资料')
    await waitForOffline(page)
  },
  async function reconnect({ page, click, button, field, fixture }) {
    const dir = join(fixture.cwd, '资料目录')
    await click('知识库')
    await button('查看知识源').waitFor({ timeout: 120000 })
    await click('查看知识源')
    await click('查看知识源详情 目录来源')
    await click('查看已收录资料')
    await click('管理排除项')
    await waitForOffline(page)
    for (const name of names) writeFileSync(join(dir + '.offline', name), '重连新版 ' + name)
    renameSync(dir + '.offline', dir)
    await click('返回知识源详情')
    await click('返回全部知识源')
    await click('查看全部资料')
    await field('按名称查找资料').fill('重收')
    for (const name of names) {
      await button('打开「' + name + '」').waitFor({ timeout: 120000 })
      await click('打开「' + name + '」')
      await page
        .locator('.k-reader')
        .getByText('重连新版 ' + name)
        .waitFor()
      await click('关闭详情')
    }
  },
])
