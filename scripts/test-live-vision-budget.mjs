// 唯一验收入口为隔离 DSH 主会话、可达的真实知识库面板。使用 DSH 标准模型插件
// 注入有收据的合成视觉服务，首个请求发出后丢失答复。只观察收据、额度和面板。
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import assert from 'node:assert/strict'

let ledger
const receipts = () => readFileSync(ledger, 'utf8').trim().split('\n')
function synthetic(ctx) {
  const provider = 'synthetic-vision'
  const model = { provider, id: 'diagram', name: 'Diagram', inputModalities: ['text', 'image'] }
  ctx.llm.registerAdapter([provider], {
    providerInfo: (id) => ({ id, name: 'Synthetic' }),
    providerRetryPolicy: () => undefined,
    listModels: async () => [model],
    resolveModel: async () => model,
    async prepareCall() {
      return { model, stream: (options) => this.stream(options) }
    },
    async *stream({ messages, signal }) {
      const picture = messages[0].content.find((p) => p.type === 'image')
      if (!picture) throw Error('Missing image')
      const { data } = await ctx.attachments.readImage(picture.attachment, signal)
      const fs = await import('node:fs')
      const key = (await import('node:crypto')).createHash('sha256').update(data).digest('hex')
      const first = !fs.existsSync(ledger)
      fs.appendFileSync(ledger, key + '\n')
      if (first) throw Error('Lost response after billing')
      const text = JSON.stringify({ text: 'CRATER 579', description: '测试图' })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
}
function installProvider(fixture, index) {
  if (index) return
  const name = 'dsh-synthetic-vision'
  const dir = join(fixture.root, name)
  ledger = join(fixture.cwd, 'synthetic-image-billing.txt')
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name,
      version: '0.0.1',
      type: 'module',
      exports: './index.mjs',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
  )
  writeFileSync(
    join(dir, 'index.mjs'),
    'const ledger=' +
      JSON.stringify(ledger) +
      ';export const name=' +
      JSON.stringify(name) +
      ';export const inject=["llm","attachments"];export const apply=' +
      synthetic.toString(),
  )
  writeFileSync(
    join(dir, 'cordis.patch.yml'),
    '- insert:\n    - id: ' + name + '\n      name: ' + name + '\n',
  )
  const archive = execFileSync('npm', ['pack', '--silent', '--ignore-scripts'], {
    cwd: dir,
    shell: process.platform === 'win32',
    encoding: 'utf8',
  }).trim()
  fixture.run(['plugin', '--profile', 'web', 'add', join(dir, archive)], { timeout: 240000 })
}
function image(name, color) {
  const canvas = createCanvas(640, 320),
    ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 640, 320)
  return { name, mimeType: 'image/png', buffer: canvas.toBuffer('image/png') }
}
async function limit(page, click, cap) {
  await click('查看模型与费用')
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
