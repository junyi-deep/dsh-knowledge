// Public DSH main session, real plugin settings and external synthetic billing receipts.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { receipts, installProvider, image } from './vision-fixture.mjs'

async function twoPages(page) {
  const fixture = await page.context().newPage()
  try {
    await fixture.setContent(
      '<style>body{margin:0} img{display:block;break-after:page}</style>' +
        ['blue', 'red']
          .map(
            (color) =>
              '<img src="data:image/png;base64,' + image('scan.png', color).buffer.toString('base64') + '">',
          )
          .join(''),
    )
    return await fixture.pdf({ width: '720px', height: '400px' })
  } finally {
    await fixture.close()
  }
}
await runSession(
  async function review({ page, button, click, field }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('扫描页')
    await click('创建')
    await click('知识库设置')
    await click('查看检索与处理')
    await click('查看手动资料与图片')
    await page.getByRole('checkbox', { name: /在本机自动识别/ }).uncheck()
    await page.getByText(/来源设置 · 按需识别/).waitFor()
    await click('图片解析范围')
    await page.getByRole('menuitem', { name: '图片和扫描页', exact: true }).click()
    await page.getByText('正在读取模型…').waitFor({ state: 'hidden' })
    await click('选择 DSH 视觉模型')
    await page.getByRole('menuitem', { name: /Diagram.*diagram/ }).click()
    await page.getByRole('checkbox', { name: /自动解析新增和更新/ }).check()
    await page.getByRole('checkbox', { name: /授权当前来源/ }).check()
    await click('应用此来源的识别与图片设置')
    await page
      .locator('.k-proc-policy summary')
      .filter({ hasText: /自动解析.*diagram/ })
      .waitFor()
    await click('查看全部资料')
    await click('添加资料')
    await page
      .getByLabel('选择本地文档')
      .setInputFiles({ name: '扫描.pdf', mimeType: 'application/pdf', buffer: await twoPages(page) })
    await click('确认本批文件的共享或外发范围')
    await click('查看已添加的资料')
    if (await button('关闭详情').isVisible()) await click('关闭详情')
    await click('知识库设置')
    await click('查看检索与处理')
    await click('查看手动资料与图片')
    await click('核对「扫描.pdf」的模型请求')
    assert.equal(receipts().length, 1)
    await click('已核对，跳过本次并继续后续页面')
    await page.getByText(/模型已解析 1 页/).waitFor({ timeout: 45000 })
    assert.equal(receipts().length, 2)
    assert.equal(new Set(receipts()).size, 2)
    await page.getByText(/1\/2 页有文字/).waitFor()
    await click('查看全部资料')
    await click('打开「扫描.pdf」')
    await click('检查此资料的提取质量与图片处理任务')
    await page.getByLabel('指定图片处理页码').fill('2')
    await click('图片解析当前页 · 扫描.pdf')
    await click('确认图片解析')
    await page.getByText('已复用该页的解析结果，未再次请求模型').waitFor()
    assert.equal(await page.getByLabel('指定图片处理页码').inputValue(), '2')
    assert.equal(receipts().length, 2)
  },
  { beforeStart: installProvider },
)
