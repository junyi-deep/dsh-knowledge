// Only the isolated DSH session and its panel. A second independently granted
// document keeps the search live when the first original disappears.
import assert from 'node:assert/strict'
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

const calls = []
await runSession(
  async function identityAccess({ page, click, button, field, fixture, until }) {
    const dir = join(fixture.cwd, '原件')
    const file = join(dir, '同名.md')
    mkdirSync(dir)
    writeFileSync(file, 'SyntheticOrbit OLD541')
    writeFileSync(join(dir, '留存.md'), 'SyntheticOrbit KEEP814')
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('身份与授权')
    await click('创建')
    await click('查看知识源')
    await click('新增知识源')
    await field('来源名称').fill('工作目录')
    await field('目录或文件绝对路径').fill(dir)
    await click('检查来源范围与可读资料')
    await click('保存来源并立即同步')
    const result = page.locator('tbody .sync-result')
    await result.filter({ hasText: '2 份变更' }).waitFor({ timeout: 45000 })
    await click('查看知识源详情 工作目录')
    await page.getByLabel('此来源更新频率').selectOption('off')
    await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    await page.getByText('New Session', { exact: true }).last().click()
    const picker = page.getByRole('dialog', { name: '会话知识库' })
    const access = '配置当前会话的知识库'
    const same = picker.getByRole('checkbox', { name: /同名\.md/ })
    async function select() {
      await click(access)
      await click('更多选择')
      await click('精确选择资料')
      await same.waitFor()
      assert.equal(await same.isChecked(), false)
      await same.check()
    }
    async function ask(stage, count) {
      await click('查看当前会话的读取范围')
      await picker.getByText(count + ' 份可用', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      const query = stage + ' SyntheticOrbit'
      await page.locator('[data-composer-input=true]').first().fill(query)
      await click('Send message')
      const receipt = await until(
        () => calls.find((c) => c.prompt.includes(query) && c.results.length),
        stage + '没有收到检索结果',
      )
      const text = receipt.results.join('')
      assert.match(text, /KEEP814/)
      return text
    }
    await select()
    await picker.getByRole('checkbox', { name: /留存\.md/ }).check()
    assert.match(await ask('删除前', 2), /OLD541/)

    await click('知识库')
    await click('查看知识源')
    unlinkSync(file)
    await click('立即同步 工作目录')
    await result.filter({ hasText: '1 份变更' }).waitFor({ timeout: 45000 })
    await click('查看全部资料')
    await button('打开「留存.md」').waitFor()
    assert.equal(await button('打开「同名.md」').count(), 0)
    writeFileSync(file, 'SyntheticOrbit NEW328')
    await click('查看知识源')
    await click('立即同步 工作目录')
    await click('查看全部资料')
    await button('打开「同名.md」').waitFor({ timeout: 45000 })
    await click('打开「同名.md」')
    await page
      .locator('.k-reader')
      .getByText(/NEW328/)
      .waitFor()
    await click('关闭详情')
    await page.getByText('Synthetic fixture', { exact: true }).last().click()
    await click(access)
    assert.doesNotMatch(await ask('同名重建后', 1), /OLD541|NEW328/)
    await select()
    assert.match(await ask('重新授权后', 2), /NEW328/)
  },
  { observe: (input) => calls.push(input) },
)
