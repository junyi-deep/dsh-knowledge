// 唯一验收入口为隔离 DSH 主会话及可达面板。合成 PNG 只含测试文字。
// 通过用户可见的设置、进度、原文与请求验证识别和预算边界。
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
const png = createCanvas(900, 300)
const c = png.getContext('2d')
c.fillStyle = 'white'
c.fillRect(0, 0, 900, 300)
c.fillStyle = 'black'
c.font = 'bold 75px Arial'
c.fillText('SATURN 7352', 100, 180)
const picture = { name: '收据.png', mimeType: 'image/png', buffer: png.toBuffer('image/png') }
let sent = 0
await runSession(
  async function localFirst({ page, click, field, button }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('识别预算')
    await click('创建')
    await click('知识库设置')
    await click('查看检索与处理')
    await click('查看手动资料与图片')
    const local = page.getByRole('checkbox', { name: /在本机自动识别/ })
    await local.waitFor()
    assert(await local.isChecked(), '新建库默认启用本机识别')
    await click('查看模型与费用')
    const total = page.getByLabel('全部知识库每日图片调用上限')
    const library = page.getByLabel('本库每日图片调用上限')
    await total.fill('5')
    await library.fill('3')
    await click('保存每日图片额度')
    await page.getByText(/全部知识库 0 ?\/ ?5.*本库 0 ?\/ ?3/).waitFor()
    await click('查看全部资料')
    await click('添加资料')
    await page
      .getByLabel('选择本地文档')
      .setInputFiles([
        picture,
        picture,
        { name: '内容损坏.pdf', mimeType: 'application/pdf', buffer: Buffer.from('broken') },
        { name: '可读.txt', mimeType: 'text/plain', buffer: Buffer.from('NOVA 3972') },
      ])
    await click('确认加入本库')
    await page.getByText(/已添加 3 份/).waitFor({ timeout: 30000 })
    await click('查看已添加的资料')
    await click('知识库设置')
    await click('查看检索与处理')
    await click('查看手动资料与图片')
    await page.getByText(/已识别 1 页/).waitFor({ timeout: 165000 })
    await click('查看模型与费用')
    assert.equal(await total.inputValue(), '5')
    assert.equal(await library.inputValue(), '3')
    await click('查看全部资料')
    await click('打开「收据.png」')
    await page
      .locator('.k-reader')
      .getByText(/SATURN\s*7352/i)
      .first()
      .waitFor()
    await click('关闭详情')
    await click('打开「可读.txt」')
    await page
      .locator('.k-reader')
      .getByText(/NOVA 3972/)
      .first()
      .waitFor()
    assert.equal(sent, 0)
  },
  {
    observe(input) {
      if (JSON.stringify(input).includes('image_url')) sent++
    },
  },
)
