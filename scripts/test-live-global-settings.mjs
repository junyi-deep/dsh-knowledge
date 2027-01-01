import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

await runSession([
  async function configure({ click, page, button }) {
    await click('知识库')
    await button('管理全局存储').waitFor({ timeout: 120000 })
    await click('管理全局存储')
    await button('导入知识库').waitFor()
    await click('查看通用偏好')
    await page.getByText('来源偏好', { exact: true }).click()
    await page.getByLabel('同类来源更新频率').selectOption('daily')
    await click('查看组件与网络')
    await page.getByRole('switch', { name: '使用代理' }).waitFor()
    await click('查看高级设置')
    assert.equal(await button('查看外部连接').count(), 0)
    await click('返回知识库首页')
    await button('新建知识库').waitFor()
  },
  async function inherit({ click, page, button, field }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('首个库')
    await click('创建')
    await click('知识库设置')
    await page.getByText('来源偏好', { exact: true }).click()
    const selected = page.getByLabel('本库更新频率').locator('option:checked')
    assert.match(await selected.innerText(), /跟随同类来源.*每天/)
    await click('查看高级设置')
    await button('查看外部连接').waitFor()
    await button('查看诊断与记录').waitFor()
    await button('查看关于').waitFor()
  },
])
