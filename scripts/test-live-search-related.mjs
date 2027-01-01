// A relation must be visible before it can be used. Opening an inspector or
// a prefilled question never submits anything to the loopback model.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'
const calls = []
const retry = '使用原问题重试模型回答'
let outage = false
await runSession(
  async function related({ click, button, page, field, shot }) {
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 120000 })
    for (const [title, body] of [
      ['入口', '行政办理流程。登录后报销。'],
      ['支付规范', '支付网关依赖风控服务。'],
      ['风控服务', '风控服务调用审核队列。'],
      ['其他', '支付网关观察笔记 DECOY'],
    ]) {
      await click('添加资料')
      await click('粘贴文字作为原始资料')
      await field('标题').fill(title)
      await field('正文').fill(body)
      await click('保存到原始资料')
      await page.locator('.k-reading').getByText(body, { exact: true }).first().waitFor()
      await click('关闭详情')
      if (title === '入口') {
        await click('查看全部资料')
        await button('打开「入口」').waitFor()
        assert.equal(await button('查看知识图谱').count(), 0)
        await click('知识搜索 · ⌘ K / Ctrl K')
        await field('搜索知识').fill('“行政办理流程”')
        await click('提交知识搜索')
        const hit = page.locator('.k-hits .k-result').filter({ hasText: '入口' })
        await hit.waitFor()
        await field('搜索知识').pressSequentially('sign in')
        await click('提交知识搜索')
        await page.locator('.k-search-meta').getByText('sign in').waitFor()
        await hit.waitFor()
      }
    }
    await click('知识库设置')
    await page.getByLabel('允许使用 DSH 默认模型回答库内提问').check()
    await click('确认启用模型问答')
    await click('查看检索与处理')
    await click('展开高级参数')
    await page.getByRole('switch', { name: 'AI 重排' }).click()
    await click('确认启用模型重排')
    await click('知识搜索 · ⌘ K / Ctrl K')
    await page.getByText(/AI 重排将问题/).waitFor()
    await click('调整搜索范围和外发限制')
    await page.getByLabel('禁止外发', { exact: true }).check()
    await click('应用搜索范围')
    await field('搜索知识').fill('支付网关')
    await click('提交知识搜索')
    const hit = page.locator('.k-hits .k-result').filter({ hasText: '支付规范' })
    await hit.waitFor()
    assert.equal(calls.length, 0)
    const session = page.getByRole('dialog', { name: '用于当前会话' })
    async function inspectGrant() {
      await page.getByRole('menuitem', { name: '用于当前会话' }).click()
      await button('确认用于当前会话').waitFor()
      const text = await session.innerText()
      assert.match(text, /禁止外发.*会话/)
      assert.match(text, /片段可能发给会话模型/)
      assert.equal(calls.length, 0)
    }
    await click('搜索结果「支付规范」的更多操作')
    await inspectGrant()
    await click('关闭窗口')
    await hit.click()
    await click('查看关联资料')
    await click('查看关联原文「风控服务」')
    await click('管理资料有效性与收录')
    await inspectGrant()
    await click('确认用于当前会话')
    await session.waitFor({ state: 'hidden' })
    assert.equal(calls.length, 0)
    await click('针对本文提问')
    await page
      .getByRole('dialog')
      .getByText(/禁止外发/)
      .first()
      .waitFor()
    await field('问题').fill('审核队列')
    await click('提交问题')
    await button('回看证据版本').waitFor()
    assert.equal(await button(retry).count(), 0)
    assert.equal(calls.length, 0)
    await click('回看证据版本')
    await page.locator('.k-reading mark').first().waitFor()
    assert.equal(calls.length, 0)
    await click('返回上一项')
    await button('回看证据版本').waitFor()
    assert.equal(await field('问题').inputValue(), '审核队列')
    await click('提交问题')
    await button('回看证据版本').waitFor()
    assert.equal(calls.length, 0)
    await click('关闭窗口')
    await click('关闭详情')
    // Opening the standalone graph starts a new operation. A failed
    // unrestricted answer can be retried only until the user restricts it.
    await click('查看全部资料')
    await click('查看知识图谱')
    await click('查看节点 支付网关')
    await click('询问概念 支付网关')
    assert.match(await field('问题').inputValue(), /支付网关/)
    assert.equal(calls.length, 0)
    outage = true
    await click('提交问题')
    await button(retry).waitFor()
    assert.equal(calls.length, 1)
    outage = false
    await page.getByRole('dialog').getByText('外发限制', { exact: true }).click()
    await page.getByLabel('禁止外发', { exact: true }).check()
    await button(retry).waitFor({ state: 'hidden' })
    await click('回看证据版本')
    await page
      .locator('.k-reading')
      .getByText(/支付网关/)
      .first()
      .waitFor()
    await click('返回上一项')
    await button('回看证据版本').waitFor()
    assert.equal(await button(retry).count(), 0)
    await click('提交问题')
    await page
      .getByRole('dialog')
      .getByText(/原文摘录.*概念依据/)
      .waitFor()
    assert.equal(calls.length, 1)
    await click('关闭窗口')
    await click('询问概念 支付网关')
    await click('提交问题')
    await page.getByText('Synthetic fixture', { exact: true }).waitFor()
    assert.equal(calls.length, 2)
    assert.equal(calls[1], calls[0])
    assert.match(calls[0], /支付网关依赖风控服务/)
    assert.doesNotMatch(calls[0], /DECOY|审核队列/)
    await shot('graph-answer')
  },
  {
    observe({ prompt }) {
      calls.push(prompt)
      if (outage) throw Error('synthetic outage')
    },
  },
)
