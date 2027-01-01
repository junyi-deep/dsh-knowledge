// One authorization, changed from both the real composer and its library settings.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const calls = []
await runSession(
  async function settings({ page, click, button, field, until }) {
    const composer = page.locator('[data-composer-input=true]').first()
    await composer.fill('使用 SyntheticOrbit 的单份资料')
    await click('配置当前会话的知识库')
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
    await click('打开知识库设置')
    await click('从会话移除「手册.txt」')
    await button('从会话移除「手册.txt」').waitFor({ state: 'hidden' })
    await click('返回会话')
    await page.getByText('未选择资料', { exact: true }).waitFor()
    assert.equal(await field('搜索知识库、来源或路径').inputValue(), '个人')
    await page.keyboard.press('Escape')
    assert.equal(await composer.innerText(), '使用 SyntheticOrbit 的单份资料')
    await click('知识库')
    await click('查看全部资料')
    await click('打开「手册.txt」')
    await click('资料的更多操作')
    await page.getByRole('menuitem', { name: '用于当前会话' }).click()
    await click('确认用于当前会话')
    await page.getByRole('dialog', { name: '用于当前会话' }).waitFor({ state: 'hidden' })
    await page.getByText('New Session', { exact: true }).last().click()
    await click('Send message')
    const result = await until(() => calls.find((c) => c.results.length), '没有收到资料')
    assert.match(result.results.join(''), /BOOK639/)
  },
  { observe: (c) => calls.push(c) },
)
