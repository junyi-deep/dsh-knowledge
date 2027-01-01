// Sole seam: real isolated DSH main conversation and the panel reached there.
// Only synthetic files and the requests received by the loopback model are observed.
import { runSession } from './dsh-ui-test.mjs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const observations = []
await runSession(
  async function citations({ page, field, button, click, fixture, until }) {
    const scoped = '共享目录',
      privateName = '独立目录'
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('出处验证')
    await click('创建')
    await click('查看知识源')
    for (const name of [scoped, privateName]) {
      const dir = join(fixture.cwd, name)
      mkdirSync(dir)
      writeFileSync(join(dir, name + '.md'), '# 结算\nSyntheticOrbit 结算暗号是 **PULSE854**\n\n# 存档\nSyntheticOrbit 历史暗号是 **PULSE854**')
      await click('新增知识源')
      await field('来源名称').fill(name)
      await field('目录或文件绝对路径').fill(dir)
      await click('检查来源范围与可读资料')
      await page.locator('.sync-preview').waitFor()
      await click('保存来源并立即同步')
      const result = page.locator('tbody tr').filter({ hasText: name }).locator('.sync-result')
      await until(async () => /1 份变更/.test(await result.innerText()), '同步失败')
    }
    await click('知识搜索 · ⌘ K / Ctrl K')
    await field('搜索知识').fill('SyntheticOrbit')
    await field('搜索知识').press('Enter')
    await page
      .locator('.k-hits')
      .getByText(/2 个出处/)
      .waitFor()
    assert.equal(await page.locator('.k-hits .k-result').count(), 1)
    await page.getByText('New Session', { exact: true }).last().click()
    await click('配置当前会话的知识库')
    await field('搜索知识库、来源或路径').fill('共享目录')
    await page.getByRole('checkbox', { name: /共享目录/ }).check()
    await page.keyboard.press('Escape')
    await page.locator('[data-composer-input=true]').first().fill('查询 SyntheticOrbit 的暗号')
    await click('Send message')
    await until(() => observations.some((r) => r.includes('PULSE854')), '会话未收到资料')
    assert.doesNotMatch(JSON.stringify(observations), /独立目录/)
    await page.getByText(/来自 共享目录.md .*〔资料/).first().waitFor()
    await click('配置当前会话的知识库')
    assert.match(await button('查看本轮引用').innerText(), /回答引用（1）/)
    await click('查看本轮引用')
    await page.getByText(/其他工具命中/).first().waitFor()
    await click('核对引用「共享目录.md」')
    await page
      .getByRole('dialog')
      .last()
      .locator('strong mark').filter({hasText:'PULSE854'})
      .waitFor()
    await button('复制带出处的引用').waitFor()
    await click('管理资料有效性与收录')
    await page.getByRole('menuitem', { name: '归档', exact: true }).click()
    await page.getByText('已归档，已退出默认问答').waitFor()
    for (const name of ['共享目录.md', '本轮引用']) {
      const dialog = page.getByRole('dialog', { name, exact: true })
      await dialog.getByRole('button', { name: '关闭窗口' }).click()
      await dialog.waitFor({ state: 'hidden' })
    }
    await page.keyboard.press('Escape')
    await click('知识库')
    await click('查看全部资料')
    await click('打开「共享目录.md」')
    await page.locator('.k-reader').getByText('已归档', { exact: true }).waitFor()
    await click('关闭详情')
    await click('筛选与批量管理资料')
    await click('批量管理当前页')
    await click('全选本页')
    await click('按归属移出所选资料')
    await button('打开「独立目录.md」').waitFor({ state: 'hidden' })
    await click('筛选与批量管理资料')
    await click('管理排除项')
    await button('重新收录「共享目录.md」').waitFor()
    await button('重新收录「独立目录.md」').waitFor()
  },
  {
    generator: fileURLToPath(new URL('./fixtures/selected-model.mjs', import.meta.url)),
    observe(input) {
      observations.push(...input.results)
    },
  },
)
