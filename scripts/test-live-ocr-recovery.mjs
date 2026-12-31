// 唯一验收入口为隔离 DSH 主会话及其真实面板。合成扫描页，观察本机
// 识别、调额、重启、暂停与继续时的可见进度及正文。
import { runSession } from './dsh-ui-test.mjs'
import { createCanvas } from '@napi-rs/canvas'
import assert from 'node:assert/strict'
const canvas = createCanvas(740, 300)
const ctx = canvas.getContext('2d')
ctx.fillStyle = 'white'
ctx.fillRect(0, 0, 740, 300)
ctx.fillStyle = 'black'
ctx.font = '54px Arial'
ctx.fillText('CableOrbit 009', 50, 160)
function raster(n, withText = false) {
  const image = canvas.toBuffer('image/jpeg').toString('latin1')
  const content =
    'q 740 0 0 300 0 0 cm /F Do Q' +
    (withText
      ? '\nBT /TypeA 16 Tf 40 50 Td (This is a long text layer containing more than forty letters with a diagram below.) Tj ET'
      : '')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      n +
      ' /Kids [' +
      Array.from({ length: n }, (_, k) => k + 5 + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /XObject /Subtype /Image /Width 740 /Height 300 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
      image.length +
      ' >>\nstream\n' +
      image +
      '\nendstream',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    ...Array(n).fill(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 740 300] /Resources << /XObject << /F 3 0 R >> /Font << /TypeA << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>',
    ),
  ]
  let pdf = '%PDF-1.5\n'
  const offsets = objects.map((x, i) => {
    const at = pdf.length
    pdf += i + 1 + ' 0 obj\n' + x + '\nendobj\n'
    return String(at).padStart(10, '0') + ' 00000 n \n'
  })
  return Buffer.from(
    pdf +
      'xref\n0 ' +
      (objects.length + 1) +
      '\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Root 1 0 R /Size ' +
      (objects.length + 1) +
      ' >>\nstartxref\n' +
      pdf.length +
      '\n%%EOF',
    'latin1',
  )
}
const entry = (page) => page.locator('.k-proc-entry').filter({ hasText: '扫描手册.pdf' })
let checkpoint
await runSession([
  async function pausePages({ page, button, click, field }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('手动暂停')
    await click('创建')
    await click('添加资料')
    await page
      .getByLabel('选择本地文档')
      .setInputFiles({ name: '扫描手册.pdf', mimeType: 'application/pdf', buffer: raster(24) })
    await click('确认加入本库')
    await click('查看已添加的资料')
    if (await button('关闭详情').isVisible()) await click('关闭详情')
    await click('知识库设置')
    await click('查看检索与处理')
    await click('查看手动资料与图片')
    await entry(page)
      .getByText(/处理中.*[1-9]\d*\/24/)
      .waitFor({ timeout: 120000 })
    await click('暂停扫描手册.pdf 的任务')
    await entry(page)
      .getByText(/已暂停/)
      .waitFor()
    checkpoint = (await entry(page).innerText()).match(/已暂停\s*(\d+)\/24/)[1]
    assert(+checkpoint > 0 && +checkpoint < 24)
    await click('查看模型与费用')
    await page.getByLabel('全部知识库每日图片调用上限').fill('14')
    await click('保存每日图片额度')
    await page.getByText(/全部知识库 0 ?\/ ?14/).waitFor()
  },
  async function finishPages({ page, button, click }) {
    await click('知识库')
    await button('知识库设置').waitFor({ timeout: 120000 })
    await click('知识库设置')
    await click('查看检索与处理')
    await click('查看手动资料与图片')
    await entry(page)
      .getByText(/已暂停/)
      .waitFor()
    assert((await entry(page).innerText()).includes(checkpoint + '/24'))
    await click('继续扫描手册.pdf 的任务')
    await page.getByText(/已识别 24 页/).waitFor({ timeout: 240000 })
    await click('查看全部资料')
    await click('打开「扫描手册.pdf」')
    await page
      .locator('.k-reader')
      .getByText(/CableOrbit\s*009/i)
      .first()
      .waitFor()
  },
])
