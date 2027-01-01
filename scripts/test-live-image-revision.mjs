// Regression at the isolated DSH main conversation → knowledge panel boundary.
import { runSession } from './dsh-ui-test.mjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import sharp from 'sharp'

async function scan(text) {
  const canvas = createCanvas(900, 300)
  const c = canvas.getContext('2d')
  c.fillStyle = 'white'
  c.fillRect(0, 0, 900, 300)
  c.fillStyle = 'black'
  c.font = 'bold 75px Arial'
  c.fillText(text, 100, 180)
  return sharp(canvas.toBuffer('image/png')).tiff().toBuffer()
}

await runSession(async function imageRevision({ page, click, button, field, fixture }) {
  const path = join(fixture.cwd, '巡检.tif')
  writeFileSync(path, await scan('ORBIT 9573'))
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('扫描件')
  await click('创建')
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('巡检表')
  await field('目录或文件绝对路径').fill(path)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  const changed = page
    .getByText(/1 张图片待识别/)
    .filter({ visible: true })
    .first()
  async function readable(term) {
    await changed.waitFor({ timeout: 30000 })
    await click('查看知识源详情 巡检表')
    await click('查看提取质量、处理图片和补建图谱')
    await page
      .getByText(/已识别 1 页/)
      .first()
      .waitFor({ timeout: 165000 })
    await click('返回上一级')
    await click('返回上一级')
    await checkText(term)
  }
  async function checkText(term) {
    await click('知识搜索 · ⌘ K / Ctrl K')
    await field('搜索知识').fill(term)
    await click('提交知识搜索')
    await page.locator('.k-main .k-hits .k-result').filter({ hasText: '巡检.tif' }).first().click()
    await page.locator('pre.k-original:visible').filter({ hasText: term }).first().waitFor()
    await click('关闭详情')
    await click('查看知识源')
  }
  await readable('ORBIT')
  writeFileSync(path, 'damaged')
  await click('立即同步 巡检表')
  await page
    .getByText(/1 份提取失败/)
    .filter({ visible: true })
    .first()
    .waitFor()
  await checkText('ORBIT')
  const ocr = async (value) => {
    await click('查看知识源详情 巡检表')
    await page.getByLabel('此来源本机识别').selectOption(value)
    await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    await click('返回上一级')
  }
  await ocr('off')
  writeFileSync(path, await scan('PENDING 3812'))
  await click('立即同步 巡检表')
  await changed.waitFor()
  await checkText('ORBIT')
  await ocr('on')
  writeFileSync(path, await scan('SATURN 7352'))
  await click('立即同步 巡检表')
  await readable('SATURN')
  await click('知识搜索 · ⌘ K / Ctrl K')
  await field('搜索知识').fill('ORBIT')
  await click('提交知识搜索')
  await page.getByText('没有匹配的资料').first().waitFor()
})
