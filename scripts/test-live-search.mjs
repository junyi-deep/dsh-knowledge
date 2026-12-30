// node scripts/test-live-search.mjs /path/to/dsh-knowledge.tgz
// Seed only the disposable DSH profile. Exercise navigation and reading in the real plugin.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { runUI } from './dsh-ui-test.mjs'

await runUI(async function search({ page, call, click, button, until, shot }) {
  const { id: libraryId } = await call('library.create', { name: '项目手册' })
  const tags = Array.from({ length: 55 }, (_, i) => '里程碑 ' + String(i + 1).padStart(2, '0'))
  const entry = '知识搜索 · ⌘ K / Ctrl K'
  const title = '上线检查清单'
  const query = '灰度观察'
  const evidence = '灰度观察需要持续 35 分钟。'
  await call('doc.add', { libraryId, title, text: '值班人员检查发布流水线。\n' + evidence })
  await call('doc.add', { libraryId, title: '历史版本', text: '版本清单', tags })
  await click('知识库')
  const rail = page.locator('.k-rail:visible')
  const main = page.locator('.k-main:visible')
  const result = main.locator('.k-hits .k-result').filter({ hasText: title })
  const search = main.locator('.k-ask').getByRole('textbox', { name: '搜索知识', exact: true })
  const send = button('提交知识搜索')
  const ask = button('询问当前知识库')
  const settings = button('知识库设置')
  const all = '查看全部资料'
  const access = '查看使用权限'
  const drawer = page.getByRole('dialog', { name: '知识库导航' })
  const browse = button('打开「' + title + '」')
  const tagList = rail.locator('.k-tag-rail')
  const tag = (name) => tagList.getByRole('button', { name: '筛选标签 ' + name, exact: true })
  async function checkLayout(name) {
    const faults = await page
      .locator('.k-main:visible, .k-rail:visible, .k-hits:visible, .k-reader:visible')
      .evaluateAll((panes) => {
        const faults = []
        for (const pane of panes) {
          if (pane.scrollWidth > pane.clientWidth + 1) faults.push(pane.className + ' 横向溢出')
          for (const button of pane.querySelectorAll('button:has(svg), [role=menuitem]:has(svg)'))
            if (!button.dataset.tip || !button.getAttribute('aria-label')) faults.push(button.outerHTML)
        }
        return faults
      })
    assert.deepEqual(faults, [], name)
    assert.equal(await page.locator('.dsk-root [aria-label*="收藏"]').count(), 0)
    await shot(name)
  }
  async function navigation(mobile) {
    if (mobile) {
      await click('打开知识库导航')
      await drawer.waitFor()
    }
    await rail.getByRole('button', { name: entry, exact: true }).waitFor()
  }
  async function checkTip(trigger) {
    const tip = page.getByRole('tooltip').filter({ hasText: await trigger.getAttribute('data-tip') })
    await trigger.hover()
    await tip.waitFor()
    await page.mouse.move(1, 1)
    await trigger.blur()
    await tip.waitFor({ state: 'hidden' })
    await page.keyboard.press('Tab')
    await trigger.focus()
    await tip.waitFor()
    const box = await tip.boundingBox()
    const { width, height } = page.viewportSize()
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height)
    await trigger.blur()
  }
  for (const mobile of [false, true]) {
    const size = mobile ? 'narrow' : 'desktop'
    if (mobile) await page.setViewportSize({ width: 390, height: 660 })
    await browse.waitFor()
    assert.equal(await main.getByRole('textbox').count(), 0, '全部资料不显示搜索和提问输入框')
    await navigation(mobile)
    await tag(tags[0]).waitFor()
    const bounds = async (label) => rail.getByRole('button', { name: label, exact: true }).boundingBox()
    const bottom = await bounds('知识库设置')
    assert((await bounds(entry)).y < (await bounds(all)).y)
    assert((await bounds(access)).y < bottom.y && bottom.y + bottom.height <= page.viewportSize().height)
    if (!mobile) {
      await checkTip(button(entry))
      await checkTip(settings)
    }
    await checkLayout('navigation-' + size)
    const scrolled = await tagList.locator('.scroll').evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollTop > 0
    })
    assert(scrolled, '标签过多时在侧栏中滚动')
    assert.equal((await bounds('知识库设置')).y, bottom.y, '滚动标签不移动底部设置入口')
    assert.equal(await tag(tags.at(-1)).count(), 0)
    await tagList.getByRole('button', { name: '下一页', exact: true }).click()
    await tag(tags.at(-1)).click()
    await drawer.waitFor({ state: 'hidden' })
    await button('打开「历史版本」').waitFor()
    await browse.waitFor({ state: 'hidden' })
    await navigation(mobile)
    await click(all)
    await browse.waitFor()
    await navigation(mobile)
    await click(entry)
    await drawer.waitFor({ state: 'hidden' })
    await search.waitFor()
    assert.equal(await main.getByRole('textbox').count(), 1, '知识搜索仅在底部显示一个输入框')
    const panel = await main.boundingBox()
    const input = await search.boundingBox()
    assert(input.y > panel.y + panel.height / 2 && input.y + input.height <= panel.y + panel.height)
    assert.equal(await search.inputValue(), '')
    assert(await send.isDisabled())
    assert.equal(await ask.count(), 0)
    await search.fill(query)
    // A draft must remain local even beyond the ordinary search debounce.
    await wait(500)
    assert.equal(await main.locator('.k-hits .k-result').count(), 0)
    assert.equal(await ask.count(), 0)
    assert(await send.isEnabled())
    await checkLayout('search-draft-' + size)
    if (mobile) await send.click()
    else {
      await checkTip(send)
      await search.press('Enter')
    }
    await result.waitFor()
    await ask.waitFor()
    assert.equal(await page.locator('.dsk-root [role=dialog]:visible').count(), 0)
    assert.equal(await result.locator('mark').innerText(), query)
    const excerpt = await result.innerText()
    assert(excerpt.includes(evidence) && /第\s*2\s*段/.test(excerpt), excerpt)
    await checkLayout('search-' + size)
    if (!mobile) await checkTip(result)
    await result.click()
    await main.locator('.k-original mark').filter({ hasText: query }).waitFor()
    assert((await main.locator('.k-original').innerText()).includes(evidence))
    await checkLayout('citation-' + size)
    await click('返回上一项')
    await main.locator('.k-reader').waitFor({ state: 'hidden' })
    await result.waitFor()
    assert.equal(await search.inputValue(), query)
    await ask.click()
    const answer = main.getByRole('button', { name: '回看证据版本' }).first()
    await answer.waitFor()
    assert.equal(await page.locator('.dsk-root [role=dialog]:visible').count(), 0)
    assert.equal(await main.getByRole('textbox').count(), 1)
    assert.equal(await search.inputValue(), query)
    await checkLayout('answer-' + size)
    await answer.click()
    await main.locator('.k-original mark').filter({ hasText: query }).waitFor()
    await click('关闭详情')
    if (mobile) {
      await search.fill('版本清单')
      await send.click()
      await main.locator('.k-hits .k-result').filter({ hasText: '历史版本' }).waitFor()
      assert.equal(await answer.count(), 0)
    } else {
      await click('返回搜索结果')
      await result.waitFor()
      assert.equal(await search.inputValue(), query)
    }
    await click('清除搜索词')
    await main.locator('.k-hits .k-result').first().waitFor({ state: 'hidden' })
    assert.equal(await search.inputValue(), '')
    assert.equal(await ask.count(), 0)
    await navigation(mobile)
    await click(all)
    await browse.waitFor()
    await drawer.waitFor({ state: 'hidden' })
    await page.keyboard.press(mobile ? 'Meta+k' : 'Control+k')
    await until(() => search.isVisible(), '快捷键未打开知识搜索')
    assert(await search.evaluate((el) => el.closest('.k-main') && !el.closest('[role=dialog]')))
    await navigation(mobile)
    await click(all)
  }
  console.log('DSH 桌面与窄屏通过侧栏、标签翻页、底部单框、回车与发送、引用定位和返回检查')
})
