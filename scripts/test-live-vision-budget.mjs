// 唯一验收入口为隔离 DSH 主会话、可达的真实知识库面板。使用 DSH 标准模型插件
// 注入有收据的合成视觉服务，首个请求发出后丢失答复。只观察收据、额度和面板。
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { receipts, installProvider, image } from './vision-fixture.mjs'

async function limit(page, click, cap) {
  await click('查看模型与费用')
  if (cap === 2) {
    await page.getByText(/账单核对.*剩余 0 次/).waitFor()
    await page.getByText(/等待额度.*1 份.*恢复/).waitFor()
    await page.getByText(/手动资料.*自动解析.*diagram/).waitFor()
  }
  await page.getByLabel('全部知识库每日图片调用上限').fill('3')
  await page.getByLabel('本库每日图片调用上限').fill(String(cap))
  await click('保存每日图片额度')
  await page.getByText(new RegExp('全部知识库 [0-3]/3.*本库 [0-3]/' + cap)).waitFor()
  await click('查看本库手动资料与图片')
}
await runSession(
  [
    async function unknownCharge({ page, button, click, field }) {
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 120000 })
      await click('新建知识库')
      await field('新建知识库').fill('账单核对')
      await click('创建')
      await click('知识库设置')
      await click('查看检索与处理')
      await click('查看手动资料与图片')
      await limit(page, click, 1)
      await page.getByRole('checkbox', { name: /在本机自动识别/ }).uncheck()
      await page.getByText(/来源设置 · 按需识别/).waitFor()
      await click('图片解析范围')
      await page.getByRole('menuitem', { name: '图片和扫描页', exact: true }).click()
      await page.getByText('正在读取模型…').waitFor({ state: 'hidden' })
      await click('选择 DSH 视觉模型')
      await page.getByRole('menuitem', { name: /Diagram.*diagram/ }).click()
      assert(await page.getByRole('checkbox', { name: '来源沿用本库和总额度' }).isChecked())
      await page.getByRole('checkbox', { name: /自动解析新增和更新/ }).check()
      await page.getByRole('checkbox', { name: /授权当前来源/ }).check()
      await click('应用此来源的识别与图片设置')
      await page.locator('.k-proc-policy summary').filter({ hasText: 'diagram' }).waitFor()
      await click('查看全部资料')
      await click('添加资料')
      await page
        .getByLabel('选择本地文档')
        .setInputFiles([image('海报.png', 'blue'), image('封面.png', 'red')])
      await page.getByText(/本库已开启自动图片解析/).waitFor()
      await click('确认本批文件的共享或外发范围')
      await click('查看已添加的资料')
      if (await button('关闭详情').isVisible()) await click('关闭详情')
      await click('知识库设置')
      await click('查看检索与处理')
      await click('查看手动资料与图片')
      await page.getByText(/本库已达每日图片额度/).waitFor({ timeout: 45000 })
      await page.getByText(/模型请求结果不明/).waitFor()
      assert.equal(receipts().length, 1)
    },
    async function verifyCharge({ page, button, click }) {
      await click('知识库')
      await button('知识库设置').waitFor({ timeout: 120000 })
      await click('知识库设置')
      await click('查看检索与处理')
      await click('查看手动资料与图片')
      await page.getByText(/模型请求结果不明/).waitFor()
      await limit(page, click, 2)
      await page.getByText(/模型已解析 1 页/).waitFor({ timeout: 45000 })
      assert.equal(receipts().length, 2)
      assert.equal(new Set(receipts()).size, 2)
      await limit(page, click, 3)
      await click('选择本页处理资料')
      await click('重试已选 2 份的处理任务')
      await page.getByText('没有符合条件的资料').first().waitFor()
      assert.equal(receipts().length, 2)
      await page.getByRole('button', { name: /核对「.*」的模型请求/ }).click()
      await click('已核对，重新请求模型')
      await page.getByText(/模型已解析 2 页/).waitFor({ timeout: 45000 })
      assert.equal(receipts().length, 3)
      assert.equal(receipts()[0], receipts()[2])
    },
  ],
  { beforeStart: installProvider },
)
