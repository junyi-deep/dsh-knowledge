// Only the isolated DSH main session, its reachable panel and the loopback model.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

const calls = []
await runSession(
  async function narrowing({ page, fixture, click, field, button, until }) {
    await click('知识库')
    for (const lib of ['甲库', '乙库']) {
      if (lib === '乙库') await click('切换知识库')
      await button('新建知识库').waitFor({ timeout: 120000 })
      await click('新建知识库')
      await field('新建知识库').fill(lib)
      await click('创建')
      await click('查看知识源')
      const names =
        lib === '甲库' ? ['规范'] : ['规范', '指南', ...Array.from({ length: 8 }, (_, i) => '一般' + i)]
      for (const name of names) {
        const dir = join(fixture.cwd, lib, name + '-path')
        mkdirSync(dir, { recursive: true })
        writeFileSync(
          join(dir, name + '.md'),
          name === '指南'
            ? 'SyntheticOrbit SELECT135'
            : name === '规范'
              ? 'SyntheticOrbit ' + (lib === '甲库' ? 'KEEP483' : 'REMOVED093')
              : '普通资料 ' + name,
        )
        await click('新增知识源')
        await field('来源名称').fill(name)
        await field('目录或文件绝对路径').fill(dir)
        await click('检查来源范围与可读资料')
        await click('保存来源并立即同步')
        await button('查看知识源详情 ' + name).waitFor()
      }
    }
    await page.getByText('New Session', { exact: true }).last().click()
    const composer = page.locator('[data-composer-input=true]').first()
    await composer.fill('请查 SyntheticOrbit')
    await click('配置当前会话的知识库')
    const picker = page.getByRole('dialog', { name: '会话知识库' })
    const search = field('搜索知识库、来源或路径')
    const box = (name) => picker.getByRole('checkbox', { name, exact: true })
    await box('乙库').check()
    await click('展开「乙库」的来源')
    const list = picker.getByRole('group', { name: '知识库与来源' })
    await box('规范 · 乙库').scrollIntoViewIfNeeded()
    const top = await list.evaluate((el) => el.scrollTop)
    assert(top > 0)
    await search.fill('规范-path')
    await box('规范 · 甲库').check()
    await box('规范 · 乙库').uncheck()
    await button('撤销缩小范围').waitFor()
    await click('打开知识库设置')
    await button('从会话移除「指南」').waitFor()
    assert.equal(await button('从会话移除「规范」').count(), 0)
    await click('撤销缩小范围')
    await button('从会话移除「乙库」').waitFor()
    await click('查看全部资料')
    await click('返回会话')
    await click('打开知识库设置')
    await click('展开「乙库」的来源')
    // Two rapid clicks must keep the second source checked until toggled.
    await page.getByRole('checkbox', { name: '规范 · 乙库' }).waitFor()
    await page.locator('.k-session-access [type=checkbox]').evaluateAll((inputs) => {
      for (const label of ['规范 · 乙库', '一般0 · 乙库'])
        inputs.find((el) => el.getAttribute('aria-label') === label).click()
    })
    await button('从会话移除「指南」').waitFor()
    await page.getByRole('checkbox', { name: '一般0 · 乙库' }).evaluate((el) => {
      if (el.checked) throw Error('第二次取消尚未生效')
    })
    await click('返回会话')
    await box('规范 · 乙库').waitFor()
    assert.equal(await search.inputValue(), '规范-path')
    assert.equal(await box('规范 · 甲库').isChecked(), true)
    assert.equal(await box('规范 · 乙库').isChecked(), false)
    await search.fill('')
    await until(async () => (await list.evaluate((el) => el.scrollTop)) > 0, '没有恢复原来的位置')
    await click('查看当前会话的读取范围')
    await picker.getByText('9 份可用', { exact: true }).waitFor({ timeout: 30000 })
    await page.keyboard.press('Escape')
    await composer.press('Enter')
    const result = await until(() => calls.find((c) => c.results.length), '没有收到结果')
    assert.match(result.results.join(''), /SELECT135/)
    assert.match(result.results.join(''), /KEEP483/)
    assert.doesNotMatch(result.results.join(''), /REMOVED093/)
  },
  { observe: (input) => calls.push(input) },
)
