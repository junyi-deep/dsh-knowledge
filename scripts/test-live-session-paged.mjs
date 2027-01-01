// Two windows on a single isolated main session. Observe the picker and real tool
// results at the loopback model, including sources outside the first 40 rows.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

const calls = []
const access = '配置当前会话的知识库'
const details = '查看当前会话的读取范围'
const name = (i) => '资料' + String(i).padStart(2, '0')
await runSession(
  async function pagedScope({ page, click, button, field, fixture, until, shot }) {
    const picker = page.getByRole('dialog', { name: '会话知识库' })
    const box = (label) => picker.getByRole('checkbox', { name: label, exact: true })
    const source = (i) => box(name(i) + ' · 分页库')
    const library = box('分页库')
    const search = field('搜索知识库、来源或路径')
    const available = (count) =>
      picker.getByText(count + ' 份可用', { exact: true }).waitFor({ timeout: 90000 })
    function directory(i, marker) {
      const dir = join(fixture.cwd, name(i))
      mkdirSync(dir)
      writeFileSync(join(dir, name(i) + '.md'), marker ? 'SyntheticOrbit ' + marker : '其他资料 ' + i)
      if (i === 0) writeFileSync(join(dir, '独立.md'), 'SyntheticOrbit EXACT516')
      if (i === 41) writeFileSync(join(dir, 'orbit.py'), 'def SyntheticOrbit(): return "CODE517"')
      return dir
    }
    async function ask(label) {
      const query = label + ' SyntheticOrbit'
      await page.locator('[data-composer-input=true]').first().fill(query)
      await click('Send message')
      const result = await until(
        () => calls.find((c) => c.prompt.includes(query) && c.results.length),
        label + '没有返回依据',
      )
      await page
        .getByText(/Synthetic result/)
        .last()
        .waitFor()
      return result.results.join('')
    }

    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('分页库')
    await click('创建')
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles({
      name: '手动.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('SyntheticOrbit MANUAL503'),
    })
    await page.getByText(/新增 1 份/).waitFor()
    const markers = { 0: 'FIRST510', 1: 'SECOND512', 41: 'LAST513' }
    const paths = Array.from({ length: 42 }, (_, i) => directory(i, markers[i]))
    await field('本地路径或 Git 地址').fill(paths.join('\n'))
    await click('添加来源')
    await page.getByText(/已检查 42 项 · 新增 41 项/).waitFor({ timeout: 90000 })
    await click('添加文档和源码')
    await button('停止检查和添加后续来源').waitFor({ state: 'hidden' })
    await click('关闭窗口')
    await page.getByText('New Session', { exact: true }).last().click()
    await click(access)
    await click('展开「分页库」的来源')
    await source(0).waitFor()
    assert.equal(await source(41).count(), 0)
    await click('批量选择「分页库」的来源')
    await click('全选「分页库」的匹配来源')
    await button(details).getByText('42 来源', { exact: true }).waitFor()
    assert(await library.evaluate((el) => el.indeterminate && !el.checked))
    await click(details)
    // Two extra items are the independent document in 00 and the code file in 41.
    await available(44)
    await page.keyboard.press('Escape')
    const all = await ask('全部来源')
    for (const marker of ['FIRST510', 'SECOND512', 'LAST513', 'EXACT516', 'CODE517'])
      assert(all.includes(marker), all)
    assert.doesNotMatch(all, /MANUAL503/)

    const other = await page.context().newPage()
    await other.goto(page.url())
    const original = other.getByText('Synthetic fixture', { exact: true }).last()
    const action = (name) => other.getByRole('button', { name, exact: true }).first().click()
    async function insert(i, marker) {
      await action('知识库')
      await action('添加资料')
      await other.getByRole('textbox', { name: '本地路径或 Git 地址' }).fill(directory(i, marker))
      await action('添加来源')
      await action('查看同步进度 ' + name(i))
      await action('查看全部资料')
      await other.getByRole('button', { name: '打开「' + name(i) + '.md」' }).waitFor({ timeout: 45000 })
      await original.click()
    }
    await original.click()
    await insert(42, 'BEFORE514')
    await click(access)
    await search.fill(name(42))
    assert.equal(await source(42).isChecked(), false)
    assert(await library.evaluate((el) => el.indeterminate))
    await click(details)
    await available(44)
    await page.keyboard.press('Escape')
    const unchanged = await ask('新增来源后')
    assert.match(unchanged, /LAST513/)
    assert.doesNotMatch(unchanged, /BEFORE514|MANUAL503/)
    await click(access)
    await click(details)
    await click('清空当前会话的全部知识库选择')
    await button('撤销清空选择').waitFor()
    await click('返回会话选择')
    await library.check()
    await click(details)
    await available(46)
    await page.keyboard.press('Escape')
    const full = await ask('选择整库')
    for (const marker of ['FIRST510', 'BEFORE514', 'MANUAL503', 'CODE517'])
      assert(full.includes(marker), full)
    await click(access)
    await click(details)
    await click('仅允许读取文档「分页库」')
    await available(45)
    await click('更多选择')
    await click('精确选择资料')
    await field('搜索资料').fill('独立')
    await picker.getByRole('checkbox', { name: /独立.md/ }).check()
    await click('返回会话选择')
    await search.fill(name(0))
    await source(0).waitFor()
    // Both windows see the same whole-library grant before either narrows it.
    await action(access)
    await other.getByText('1 库 · 1 精确选择', { exact: true }).waitFor()
    const stale = other.getByRole('checkbox', { name: '资料01 · 分页库' })
    await other.getByRole('textbox', { name: '搜索知识库、来源或路径' }).fill(name(1))
    assert(await stale.isChecked())
    await source(0).uncheck()
    await button('撤销缩小范围').waitFor()
    await stale.click()
    await other
      .getByText(/选择未生效/)
      .first()
      .waitFor()
    await other.keyboard.press('Escape')
    assert(await source(0).evaluate((el) => el.indeterminate && !el.checked))
    await button('管理「资料00」的读取范围').waitFor()
    await button(details).getByText('42 来源 · 1 精确选择', { exact: true }).waitFor()
    await shot('narrowed')
    await click(details)
    await available(43)
    await picker
      .getByRole('button', { name: /^允许读取源码「资料/ })
      .first()
      .waitFor()
    assert.equal(await picker.getByRole('button', { name: /^仅允许读取文档/ }).count(), 0)
    await page.keyboard.press('Escape')
    await insert(43, 'AFTER515')
    await click(access)
    await search.fill(name(43))
    assert.equal(await source(43).isChecked(), false)
    await click(details)
    await available(43)
    await page.keyboard.press('Escape')
    const reduced = await ask('缩小后')
    for (const marker of ['SECOND512', 'LAST513', 'BEFORE514', 'EXACT516'])
      assert(reduced.includes(marker), reduced)
    assert.doesNotMatch(reduced, /FIRST510|MANUAL503|AFTER515|CODE517/)
  },
  { observe: (input) => calls.push(input) },
)
