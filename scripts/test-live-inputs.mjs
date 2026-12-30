// macOS · node scripts/test-live-inputs.mjs /path/to/dsh-knowledge-*.tgz
import assert from 'node:assert/strict'
import { runUI } from './dsh-ui-test.mjs'

await runUI(async function inputs({ page, field, click }) {
  async function check(label, locator, composite = false) {
    await locator.waitFor()
    const colors = []
    for (const focus of [false, true]) {
      if (focus) await locator.focus()
      else await locator.blur()
      const state = await locator.evaluate(async (input) => {
        const wrapper = input.closest('.k-filter, .k-ask, .sync-search')
        const frame = wrapper || input
        await Promise.allSettled(frame.getAnimations().map((a) => a.finished))
        const s = getComputedStyle(input)
        const f = getComputedStyle(frame)
        return {
          wrapped: !!wrapper,
          wrapperHeight: frame.offsetHeight,
          inputHeight: input.offsetHeight,
          active: input === document.activeElement,
          outer: f.borderTopWidth,
          color: f.borderTopColor,
          outline: f.outlineStyle,
          inner: s.borderTopWidth,
          innerOutline: s.outlineStyle,
          shadow: s.boxShadow,
          background: s.backgroundColor,
          fits: !wrapper || input.offsetHeight <= wrapper.clientHeight,
        }
      })
      assert.equal(state.wrapped, composite, label)
      assert.equal(state.active, focus, label)
      if (label !== '库设置') {
        assert(
          state.wrapperHeight >= 25 && state.wrapperHeight <= 50,
          label + ' 框高度 ' + state.wrapperHeight,
        )
        assert(state.inputHeight > 0 && state.inputHeight <= 42, label + ' 输入高度 ' + state.inputHeight)
      }
      assert.equal(state.outer, '1px', label)
      assert.equal(state.outline, 'none', label)
      assert.equal(state.shadow, 'none', label)
      assert(state.fits, label)
      if (composite) {
        assert.equal(state.inner, '0px', label)
        assert.equal(state.innerOutline, 'none', label)
        assert.equal(state.background, 'rgba(0, 0, 0, 0)', label)
      }
      colors.push(state.color)
    }
    assert.notEqual(...colors, label + ' 缺少聚焦反馈')
    console.log(label, colors.join(' → '))
  }
  await click('知识库')
  await click('新建知识库')
  await field('新建知识库').fill('输入框回归')
  await check('建库', field('新建知识库'))
  await click('创建')
  await click('查看标签管理')
  await check('标签管理', field('搜索标签或别名'), true)
  await click('查看全部资料')
  assert.equal(await page.locator('.k-main').getByRole('textbox').count(), 0)
  await click('知识搜索 · ⌘ K / Ctrl K')
  await field('搜索知识').fill('手册')
  assert.equal(await page.locator('.k-main').getByRole('textbox').count(), 1)
  await check('知识搜索', page.locator('.k-main .k-ask').getByRole('textbox', { name: '搜索知识' }), true)
  await click('清除搜索词')
  assert.equal(await field('搜索知识').inputValue(), '')
  await click('查看知识源')
  await check('知识源', field('搜索知识源'), true)
  await check('筛选来源', page.getByRole('combobox', { name: '筛选来源类型' }))
  await click('新增知识源')
  await check('来源配置', field('来源名称'))
  await click('取消来源配置')
  await click('知识库设置')
  await check('库设置', page.locator('.k-settings textarea').first())
  await check('知识库名称', field('知识库名称'))
  await click('查看手动资料与图片')
  await check('搜索图片', field('搜索图片与 PDF'), true)
  await click('查看使用权限')
  await check('会话权限', field('搜索 DSH 会话'), true)
  await click('查看CLI 与 MCP')
  await click('新建连接，默认只读，可选管理知识')
  await check('连接名称', field('连接名称'))
  await click('选知识源')
  await check('选择知识源', field('搜索知识源'), true)
  await click('取消选择')
  await click('选标签')
  await check('标签搜索', field('搜索标签'), true)
})
