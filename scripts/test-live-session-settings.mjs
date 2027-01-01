// One authorization, changed from both the real composer and its library settings.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const calls = []
await runSession(
  async function settings({ page, click, button, field, until }) {
    const composer = page.locator('[data-composer-input=true]').first()
    await composer.fill('使用 SyntheticOrbit 的单份资料')
    await composer.press('Home')
    await composer.press('ArrowRight')
    await click('配置当前会话的知识库')
    await button('打开知识库设置').waitFor({ timeout: 120000 })
    await click('打开知识库设置')
    await page.getByText('添加第一份资料', { exact: true }).waitFor()
    await click('返回会话')
    await page.getByLabel('添加文件到本会话').setInputFiles(
      {
        name: '手册.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('SyntheticOrbit BOOK639'),
      },
      { timeout: 90000 },
    )
    await click('查看当前会话的读取范围')
    await page.getByText('1 份可用', { exact: true }).waitFor()
    await click('返回会话选择')
    await field('搜索知识库、来源或路径').fill('个人')
    await button('打开知识库设置').hover()
    await page.getByRole('tooltip').filter({ hasText: '打开知识库设置' }).waitFor()
    await click('打开知识库设置')
    await click('从会话移除「手册.txt」')
    await button('从会话移除「手册.txt」').waitFor({ state: 'hidden' })
    await click('返回会话')
    await page.getByText('未选择资料', { exact: true }).waitFor()
    assert.equal(await field('搜索知识库、来源或路径').inputValue(), '个人')
    await click('更多选择')
    await click('精确选择资料')
    await field('搜索资料').fill('手册')
    await click('打开知识库设置')
    await button('选标签').waitFor()
    await click('返回会话')
    await field('搜索资料').waitFor()
    assert.equal(await field('搜索资料').inputValue(), '手册')
    await page.keyboard.press('Escape')
    await until(() => composer.evaluate((el) => el === document.activeElement), '未恢复聊天焦点')
    assert.equal(await composer.evaluate(() => window.getSelection()?.focusOffset), 1)
    assert.equal(await composer.innerText(), '使用 SyntheticOrbit 的单份资料')
    await click('知识库')
    await click('查看全部资料')
    await click('打开「手册.txt」')
    await click('管理资料有效性与收录')
    await page.getByRole('menuitem', { name: '用于当前会话' }).click()
    await click('确认用于当前会话')
    await page.getByRole('dialog', { name: '用于当前会话' }).waitFor({ state: 'hidden' })
    await click('关闭详情')
    await click('知识搜索 · ⌘ K / Ctrl K')
    await field('搜索知识').pressSequentially('SyntheticOrbit')
    await field('搜索知识').press('Enter')
    await click('搜索结果「手册.txt」的更多操作')
    await page.getByRole('menuitem', { name: '用于当前会话' }).click()
    await page.getByText('当前会话已独立选择此资料。').waitFor()
    await click('关闭窗口')
    await page.getByText('New Session', { exact: true }).last().click()
    await click('Send message')
    const result = await until(() => calls.find((c) => c.results.length), '没有收到资料')
    assert.match(result.results.join(''), /BOOK639/)
    await page
      .getByText(/Synthetic result/)
      .last()
      .waitFor()
    await composer.fill('键盘选择')
    await composer.press('Home')
    await composer.press('ArrowRight')
    await composer.press('ArrowRight')
    const access = button('配置当前会话的知识库')
    await access.focus()
    await page.keyboard.press('Enter')
    await field('搜索知识库、来源或路径').waitFor()
    await button('打开知识库设置').focus()
    await page.getByRole('tooltip').filter({ hasText: '打开知识库设置' }).waitFor()
    await page.keyboard.press('Escape')
    await until(() => composer.evaluate((el) => el === document.activeElement), '键盘关闭后未恢复聊天焦点')
    assert.equal(await composer.evaluate(() => window.getSelection()?.focusOffset), 2)
    assert.equal(await composer.innerText(), '键盘选择')
  },
  { observe: (c) => calls.push(c) },
)
