// node scripts/test-live-grants.mjs /path/to/dsh-knowledge.tgz
import assert from 'node:assert/strict'
import { runUI } from './dsh-ui-test.mjs'
import { source } from './scoped-fixture.mjs'

await runUI(async function grants({ page, fixture, call, click, button, field, until, shot }) {
  const sessionId = await until(async () => (await call('session.list')).items[0]?.id, 'No primary session')
  const state = () => call('grant.session', { sessionId })
  const grant = (libraryId) => call('grant.get', { libraryId, sessionId })
  const create = async (name) => (await call('library.create', { name })).id
  const library = await create('研发资料')
  const second = await create('产品设计')
  const third = await create('团队手册')
  const addSource = async (lib, name) =>
    source(call, fixture, lib, name, { '指南.md': '合成测试文档 ' + name })
  await addSource(library, '部署流程')
  const a = await addSource(second, '界面规范')
  const b = await addSource(second, '原型评审')
  await call('doc.add', {
    libraryId: second,
    title: '演示资料',
    text: '演示用的会议纪要',
    tags: ['会议纪要'],
  })
  const tag = (await call('tag.list', { libraryId: second, query: '会议纪要' })).items.at(0)
  assert(tag)
  const shortcut = '配置当前会话的知识库'
  const dialog = page.getByRole('dialog', { name: '会话知识库' })
  const box = (name) => page.getByRole('checkbox', { name, exact: true })
  const tab = (name) => dialog.getByRole('tab', { name, exact: true })
  const composer = page.locator('[data-composer-input=true]').first()
  const text = '列出需要评审的原型。'
  const open = async () => {
    await click(shortcut)
    await tab('知识库').waitFor()
    assert.equal(await dialog.getByRole('tab').count(), 2)
  }
  const close = async (save) => {
    await click(save ? '保存选择' : '取消更改')
    await dialog.waitFor({ state: 'hidden' })
  }
  async function fixed(name) {
    const input = field(name)
    await input.waitFor()
    const { wrapper, height } = await input.evaluate((el) => ({
      wrapper: el.closest('.k-filter').offsetHeight,
      height: el.offsetHeight,
    }))
    assert(wrapper >= 29 && wrapper <= 35 && height <= wrapper && height > 0, name + ' 高度 ' + wrapper)
  }
  async function shortcutStyle() {
    const style = await button(shortcut).evaluate((el) => {
      const css = getComputedStyle(el)
      const button = el.getBoundingClientRect()
      const icon = el.querySelector('svg').getBoundingClientRect()
      return {
        border: css.borderWidth,
        padding: css.padding,
        shadow: css.boxShadow,
        background: css.backgroundColor,
        size: [button.width, button.height],
        icon: [icon.width, icon.height],
        centered:
          Math.abs(icon.left + icon.right - button.left - button.right) < 1 &&
          Math.abs(icon.top + icon.bottom - button.top - button.bottom) < 1,
      }
    })
    assert.equal(style.border, '0px')
    assert.equal(style.padding, '0px')
    assert.equal(style.shadow, 'none')
    assert.deepEqual(style.size, [28, 28])
    assert.deepEqual(style.icon, [17, 17])
    assert(style.centered)
    return style.background
  }
  await button(shortcut).waitFor()
  assert.equal(await page.getByRole('button', { name: shortcut }).count(), 1)
  assert.equal(await page.locator('.k-scope-chip:visible').count(), 0)
  await composer.fill(text)
  await shot('grants-composer')
  const idle = await shortcutStyle()
  await page.keyboard.press('Tab')
  await button(shortcut).focus()
  const tip = page.getByRole('tooltip').filter({ hasText: shortcut })
  await tip.waitFor()
  assert.notEqual(await shortcutStyle(), idle)
  assert.equal(await button(shortcut).getAttribute('aria-describedby'), await tip.getAttribute('id'))
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  await button(shortcut).blur()
  await button(shortcut).hover()
  await tip.waitFor()
  assert.notEqual(await shortcutStyle(), idle)
  await open()
  await tip.waitFor({ state: 'hidden' })
  await fixed('搜索知识库')
  await box('研发资料').check()
  await box('团队手册').check()
  await close(false)
  assert.equal((await state()).grants.length, 0)
  await open()
  await box('研发资料').check()
  await box('团队手册').check()
  await shot('grants-libraries')
  await tab('知识库').press('ArrowRight')
  await fixed('搜索知识源')
  const covered = box('部署流程 · 研发资料 · 已选整库')
  await covered.waitFor()
  assert((await covered.isDisabled()) && (await covered.isChecked()))
  await field('搜索知识源').fill('界面')
  await box('界面规范 · 产品设计').check()
  assert.equal(await box('原型评审 · 产品设计').count(), 0)
  await field('搜索知识源').fill('评审')
  await box('原型评审 · 产品设计').check()
  await shot('grants-source-search')
  await tab('知识库').click()
  assert(await box('团队手册').isChecked())
  await tab('知识源').click()
  assert.equal(await field('搜索知识源').inputValue(), '评审')
  await click('清除搜索词')
  assert(await box('界面规范 · 产品设计').isChecked())
  await shot('grants-sources')
  await page.setViewportSize({ width: 390, height: 670 })
  await fixed('搜索知识源')
  await shot('grants-mobile')
  assert(
    await dialog.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await close(true)
  await page.setViewportSize({ width: 1360, height: 810 })
  await shortcutStyle()
  assert.equal((await state()).grants.length, 3)
  assert((await grant(library)).raw.all)
  assert((await grant(third)).raw.all)
  assert.deepEqual((await grant(second)).raw.sourceIds.sort(), [a.sourceId, b.sourceId].sort())
  assert.equal(await composer.evaluate((e) => e.value ?? e.innerText), text)
  await open()
  await click('清空当前会话的全部知识库选择')
  await close(false)
  assert.equal((await state()).grants.length, 3)
  await open()
  await click('清空当前会话的全部知识库选择')
  await close(true)
  assert.equal((await state()).grants.length, 0)
  console.log(
    'Multi-library grants, source search, covered sources, original draft, cancel and revoke passed',
  )
  await click('知识库')
  await button('查看使用权限').waitFor()
  if (!(await page.locator('.k-switch').innerText()).includes('产品设计')) {
    await click('切换知识库')
    await click('产品设计')
    await page.locator('.k-switch').filter({ hasText: '产品设计' }).waitFor()
  }
  await click('查看使用权限')
  await fixed('搜索 DSH 会话')
  const sessionButton = page.getByRole('button', { name: /^设置「.*」的知识库权限$/ }).first()
  await sessionButton.waitFor()
  await shot('grants-session-search')
  await field('搜索 DSH 会话').fill(sessionId.slice(-8))
  await sessionButton.click()
  await click('选标签')
  await fixed('搜索标签')
  await field('搜索标签').fill('会议')
  await box('会议纪要').check()
  await click('确认选择')
  await click('保存会话权限')
  await button('撤销当前会话对本库的全部权限').waitFor()
  assert.deepEqual((await grant(second)).raw.tagIds, [tag.id])
  await shot('grants-tags')
  await call('grant.mode', { sessionId, mode: 'manual' })
  await click('查看CLI 与 MCP')
  await click('查看DSH 会话')
  await field('搜索 DSH 会话').fill(sessionId.slice(-8))
  await sessionButton.click()
  await click('恢复此会话的智能检索')
  await until(async () => (await state()).mode === 'smart', 'Legacy retrieval mode did not reset')
  assert.deepEqual((await grant(second)).raw.tagIds, [tag.id])
  await click('撤销当前会话对本库的全部权限')
  await until(async () => !(await grant(second)).raw, 'Failed to revoke tag grant')
  console.log('DSH permissions search height and tag-only grant with revocation passed')
})
