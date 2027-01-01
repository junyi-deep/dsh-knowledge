// 唯一验收入口为隔离 DSH 主会话和从主会话打开的真实面板。只观察可见的设置和同步结果。
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

async function create({ click, button, field }, name) {
  await click('知识库')
  if (name === '项目二') {
    await button('切换知识库').waitFor({ timeout: 120000 })
    await click('切换知识库')
  }
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill(name)
  await click('创建')
  await click('查看知识源')
}
async function add({ fixture, click, field, page }, name) {
  const dir = join(fixture.cwd, name)
  mkdirSync(dir)
  writeFileSync(join(dir, '笔记.md'), '初始资料 7324')
  await click('新增知识源')
  await field('来源名称').fill(name)
  await field('目录或文件绝对路径').fill(dir)
  await page.getByText('更新与识别', { exact: true }).click()
}
async function submit({ click, page }, name) {
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  await page
    .locator('tbody tr')
    .filter({ hasText: name })
    .locator('.sync-result')
    .filter({ hasText: '1 份变更' })
    .waitFor({ timeout: 60000 })
}
await runSession([
  async function remember(ui) {
    await create(ui, '项目一')
    await add(ui, '原先跟随默认')
    await submit(ui, '原先跟随默认')
    await add(ui, '初次来源')
    await ui.page.getByLabel('新来源本机识别').selectOption('off')
    await submit(ui, '初次来源')
    const { click, page } = ui
    await click('查看知识源详情 原先跟随默认')
    const ocr = page.getByLabel('此来源本机识别')
    const freq = page.getByLabel('此来源更新频率')
    await ocr.waitFor()
    assert.match(await ocr.locator('option:checked').innerText(), /产品默认.*开启/)
    await click('返回上一级')
    await click('查看知识源详情 初次来源')
    await ocr.waitFor()
    assert.equal(await ocr.inputValue(), 'off')
    await freq.selectOption('daily')
    await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    await click('返回上一级')
    await click('知识库设置')
    await page.getByText('来源偏好', { exact: true }).click()
    await page.getByText(/跟随本库.*本机识别 1 个来源/).waitFor()
    await page.getByLabel('本库本机识别').selectOption('on')
    await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    await click('查看知识源')
    await click('查看知识源详情 初次来源')
    await ocr.waitFor()
    assert.equal(await ocr.inputValue(), 'off')
    assert.equal(await freq.inputValue(), 'daily')
    await ocr.selectOption('')
    await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    assert.match(await ocr.locator('option:checked').innerText(), /本库.*开启/)
    await click('查看提取质量、处理图片和补建图谱')
    await page.getByText(/来源设置 · 自动识别/).waitFor()
    await page.getByRole('checkbox', { name: /在本机自动识别/ }).uncheck()
    await page.getByText(/来源设置 · 按需识别/).waitFor()
    await click('返回上一级')
    await ui.until(async () => (await ocr.inputValue()) === 'off', '返回详情时显示的识别例外未更新')
  },
  async function reuse(ui) {
    await create(ui, '项目二')
    await add(ui, '再次接入')
    const option = ui.page.getByLabel('新来源本机识别').locator('option:checked')
    await option.waitFor({ state: 'attached' })
    assert.match(await option.innerText(), /关闭/)
    await submit(ui, '再次接入')
    await add(ui, '第二个来源')
    await ui.page.getByLabel('新来源本机识别').selectOption('on')
    await submit(ui, '第二个来源')
    await ui.click('查看知识源详情 再次接入')
    const previous = ui.page.getByLabel('此来源本机识别')
    await previous.waitFor()
    assert.equal(await previous.inputValue(), 'off')
    await ui.click('返回上一级')
    await ui.click('查看知识源详情 第二个来源')
    const name = ui.field('修改来源名称')
    await name.fill('再次接入')
    await name.blur()
    await ui.page
      .getByText(/同名来源/)
      .first()
      .waitFor()
    assert.equal(await name.inputValue(), '再次接入')
    await ui.button('重试保存来源名称').waitFor()
    await name.fill('修正后')
    await name.blur()
    await ui.page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    await ui.click('返回上一级')
    await ui.button('查看知识源详情 修正后').waitFor()
  },
])
