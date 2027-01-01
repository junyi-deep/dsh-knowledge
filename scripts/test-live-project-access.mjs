// Seam: isolated live DSH composer → panel → composer. Only visible controls and actual model requests.
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const calls = []
const access = '配置当前会话的知识库'
await runSession(
  async function precise({ page, fixture, click, button, field, until }) {
    const root = join(fixture.cwd, '行星')
    for (const [dir, key] of [
      ['东', 'EAST872'],
      ['西', 'WEST463'],
    ]) {
      mkdirSync(join(root, dir), { recursive: true })
      writeFileSync(join(root, dir, 'pyproject.toml'), '[project]\nname="orbit"')
      writeFileSync(join(root, dir, 'gate.py'), 'def SyntheticOrbit():\n    return "' + key + '"\n')
      writeFileSync(join(root, dir, 'memo.md'), 'SyntheticOrbit ' + key + 'NOTE')
    }
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 45000 })
    await click('新建知识库')
    await field('新建知识库').fill('行星库')
    await click('创建')
    await click('查看知识源')
    await click('新增知识源')
    await field('来源名称').fill('行星')
    await field('目录或文件绝对路径').fill(root)
    await click('检查来源范围与可读资料')
    await page.getByRole('checkbox', { name: '确认将源码加入知识库' }).check()
    await click('保存来源并立即同步')
    await page
      .getByText(/6 份变更/)
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 60000 })
    await page.getByText('New Session', { exact: true }).last().click()
    const picker = page.getByRole('dialog').last()
    const check = (name) => picker.getByRole('checkbox', { name })
    async function ask(q) {
      const composer = page.locator('[data-composer-input=true]').first()
      await composer.fill(q + ' SyntheticOrbit')
      await click('Send message')
      return until(
        () => calls.find((r) => r.prompt.includes(q) && r.results.length)?.results.join(''),
        '没有收到回答',
      )
    }
    await click(access)
    await click('更多选择')
    await click('精确选择资料')
    await check(/东\/gate.py/).check()
    await page.keyboard.press('Escape')
    const one = await ask('第一次查找')
    assert.match(one, /EAST872/)
    assert.doesNotMatch(one, /WEST463|EAST872NOTE/)
    await click(access)
    await click('更多选择')
    await click('精确选择项目')
    await check(/行星 · 西/).check()
    await page.keyboard.press('Escape')
    const preferred = await ask('第二次查找')
    assert.match(preferred, /WEST463/)
    assert.match(preferred, /EAST872/)
    assert.match(preferred, /WEST463NOTE/)
    await click(access)
    await click('查看当前会话的读取范围')
    await click('高级管理')
    await click('将「东/gate.py」改为背景')
    await check('仅参考优先项').check()
    await picker.getByText('3 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    const strict = await ask('严格查找')
    assert.match(strict, /WEST463NOTE/)
    assert.doesNotMatch(strict, /EAST872/)
    await click('知识库')
    await click('查看全部资料')
    await page.getByRole('combobox', { name: '筛选代码项目' }).selectOption({ label: '行星 · 东' })
    await click('项目「行星 · 东」的更多操作')
    await page.getByRole('menuitem', { name: '用于当前会话' }).click()
    await click('确认用于当前会话')
    await page.getByRole('dialog', { name: '用于当前会话' }).waitFor({ state: 'hidden' })
    await page.getByText('Synthetic fixture', { exact: true }).last().click()
    const both = await ask('加入东项目')
    assert.match(both, /EAST872NOTE/)
    assert.match(both, /WEST463NOTE/)
  },
  {
    observe(r) {
      calls.push(r)
    },
  },
)
