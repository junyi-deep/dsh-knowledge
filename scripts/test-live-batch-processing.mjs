// 唯一验收入口为隔离 DSH 主会话及其知识库面板。真实文件和目录离线模拟处理及同步失败。
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { join } from 'node:path'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'

await runSession(async function batchProcessing({ fixture, click, button, page, field }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('精确处理')
  await click('创建')
  await click('查看知识源')
  const path = join(fixture.cwd, '处理目录')
  mkdirSync(path)
  for (const name of ['收据甲', '收据乙', '名片']) {
    const canvas = createCanvas(800, 250)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 800, 250)
    ctx.fillStyle = 'black'
    ctx.font = 'bold 75px Arial'
    ctx.fillText(name === '收据甲' ? 'ORBIT 2841' : 'MERCURY 351', 50, 140)
    writeFileSync(join(path, name + '.png'), canvas.toBuffer('image/png'))
  }
  await click('新增知识源')
  await field('来源名称').fill('处理目录')
  await field('目录或文件绝对路径').fill(path)
  await page.getByText('更新与识别', { exact: true }).click()
  await page.getByLabel('新来源本机识别').selectOption('off')
  await page.getByLabel('新来源更新频率').selectOption('off')
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  const row = page.locator('tbody tr').filter({ hasText: '处理目录' })
  await row.filter({ hasText: /3 份变更/ }).waitFor({ timeout: 60000 })
  await click('查看知识源详情 处理目录')
  await click('查看提取质量、处理图片和补建图谱')
  const query = field('搜索图片与 PDF')
  await query.fill('收据')
  const box = (name) => page.getByRole('checkbox', { name: '选择处理 ' + name + '.png' })
  await box('名片').waitFor({ state: 'hidden' })
  await box('收据甲').check()
  await click('本机识别 · 已选 1 份')
  await page
    .getByText(/已识别 1 页/)
    .first()
    .waitFor({ timeout: 120000 })
  assert.equal(await query.inputValue(), '收据')
  await query.fill('')
  await box('名片').waitFor()
  for (const name of ['收据乙', '名片']) {
    const item = page.locator('.k-proc-entry').filter({ hasText: name })
    assert.doesNotMatch(await item.innerText(), /处理中|识别.*完成|队列|排队中/)
  }
  await click('返回上一级')
  await click('返回上一级')
  renameSync(path, path + '离线')
  await click('立即同步 处理目录')
  await button('重试同步 处理目录').waitFor({ timeout: 20000 })
  renameSync(path + '离线', path)
  writeFileSync(join(path, '新增.md'), 'LUNAR 124')
  await click('重试同步 处理目录')
  await row.filter({ hasText: '部分可用' }).waitFor({ timeout: 45000 })
  // 同步摘要只统计本次变更。待识别总数由资料列表显示。
  await row.filter({ hasText: '1 份变更，3 份未变化' }).waitFor()
  assert.equal(await page.locator('.sync-root [role=alert]:visible').count(), 0)
  await click('查看全部资料')
  await click('打开「新增.md」')
  await page
    .locator('.k-reader')
    .getByText(/LUNAR 124/)
    .first()
    .waitFor()
  await click('关闭详情')
  await button('只看无法使用的资料')
    .filter({ hasText: /^需要处理 2$/ })
    .waitFor()
  await click('只看无法使用的资料')
  const retryItem = (name) => page.getByRole('checkbox', { name: '选择资料 ' + name + '.png' })
  await retryItem('名片').check()
  assert.equal(await retryItem('收据乙').isChecked(), false)
  await click('重试所选异常资料，待识别图片使用本机识别')
  await page.getByText(/重试已提交 1 份/).waitFor()
  await click('关闭批量结果')
  await button('打开「名片.png」').waitFor({ state: 'hidden', timeout: 60000 })
  await button('打开「收据乙.png」').waitFor()
  await click('查看知识源')
  await click('查看知识源详情 处理目录')
  await click('移除知识源')
  await click('撤销移除「处理目录」')
  await button('查看知识源详情 处理目录').waitFor()
})
