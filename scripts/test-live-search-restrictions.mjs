// Only the public DSH panel, local files and a loopback XERJ protocol fixture.
// An explicitly configured endpoint is external even on the loopback interface.
import { runSession } from './dsh-ui-test.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const wire = [],
  docs = new Map()
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  wire.push([req.url, body])
  const url = new URL(req.url, 'http://127.0.0.1'),
    p = url.pathname
  let response
  if (p === '/_nodes') response = { nodes: { only: { build_hash: 'xerj', jvm: { vm_version: 'fixture' } } } }
  else if (req.method === 'PUT') response = { acknowledged: true }
  else if (p === '/v1/embedding/identity')
    response = { data: { scope: { index: url.searchParams.get('index') }, backend: 'neural' } }
  else if (p === '/_bulk') {
    const rows = body
        .trim()
        .split('\n')
        .map((t) => JSON.parse(t)),
      items = []
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i],
        command = r.index ? 'index' : 'delete',
        meta = r[command]
      if (r.index) docs.set(meta._id, { ...meta, _source: rows[++i] })
      else docs.delete(meta._id)
      items.push({ [command]: { ...meta, status: 200 } })
    }
    response = { items }
  } else if (p.endsWith('/_count'))
    response = { count: [...docs.values()].filter((r) => r._index === p.split('/')[1]).length }
  else if (p.endsWith('/_mget')) response = { docs: JSON.parse(body).ids.map((id) => docs.get(id)) }
  else if (p.endsWith('/_search')) response = { hits: { hits: [] } }
  else return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  await runSession(
    async function restrictions({ page, click, button, field, fixture, until }) {
      const folder = join(fixture.cwd, '范围')
      mkdirSync(folder)
      writeFileSync(join(folder, 'target.txt'), 'Puppy pursuing kitten. MarkerB42')
      writeFileSync(
        join(folder, 'noise.md'),
        Array.from({ length: 205 }, (_, i) => 'Dog chasing cat. '.repeat(25) + i).join('\n'),
      )
      await click('知识库')
      await button('添加资料').waitFor({ timeout: 90000 })
      await click('添加资料')
      await field('本地路径或 Git 地址').fill(folder)
      await click('添加来源')
      await click('查看同步进度 范围')
      await click('查看全部资料')
      await button('打开「target.txt」').waitFor({ timeout: 45000 })
      const index = async () => {
        await click('知识库设置')
        await click('查看高级设置')
        await click('查看诊断与记录')
        await click('查看语义检索')
      }
      await index()
      await click('连接已有的本机或远程服务')
      await field('XERJ 地址').fill('http://127.0.0.1:' + server.address().port)
      await field('DSH 凭据名称').fill('XERJ_FIXTURE')
      await page.getByLabel('启用 XERJ').check()
      await page.getByLabel('允许向指定 XERJ 发送原文用于索引').check()
      await click('保存并连接索引服务')
      await until(() => docs.size > 200, '外部索引没有收到测试正文')
      const ready = page.getByText(/XERJ · neural · 已索引 2 · 排队 0$/).first()
      await ready.waitFor({ timeout: 45000 })
      const input = field('搜索知识')
      const result = page.locator('.k-hits .k-result').filter({ hasText: 'target.txt' })
      await click('知识搜索 · ⌘ K / Ctrl K')
      await click('调整搜索范围和外发限制')
      await page.getByLabel('禁止外发', { exact: true }).check()
      await click('应用搜索范围')
      const count = wire.length
      await input.fill('MarkerB42')
      await input.press('Enter')
      await result.click()
      await click('管理资料有效性与收录')
      await page.getByRole('menuitem', { name: '独立保存正文' }).click()
      await page.getByText(/禁止外发.*外部索引/).waitFor()
      await click('关闭详情')
      assert.equal(wire.length, count)
      await index()
      await click('使用插件管理的本机 XERJ')
      await page.getByLabel('启用 XERJ').check()
      await page.getByLabel('允许在本机为本库原文建立索引').check()
      await click('保存并连接索引服务')
      await button('新建索引，成功后切换').waitFor({ timeout: 60000 })
      await ready.waitFor({ timeout: 60000 })
      await click('查看本库设置')
      await click('查看检索与处理')
      await click('展开高级参数')
      await click('选择检索模式')
      await page.getByRole('menuitem', { name: '语义优先' }).click()
      await page.getByRole('switch', { name: '过滤低相关性结果' }).click()
      await click('知识搜索 · ⌘ K / Ctrl K')
      await click('调整搜索范围和外发限制')
      await field('文件格式').fill('txt')
      await click('应用搜索范围')
      await input.fill('Dog chasing cat')
      await input.press('Enter')
      await result.getByText(/Puppy/).waitFor()
      assert.equal(await page.locator('.k-hits .k-result').count(), 1)
    },
    {
      beforeStart(fixture) {
        fixture.env.XERJ_FIXTURE = 'isolated-test'
      },
    },
  )
} finally {
  server.closeAllConnections()
  server.close()
}
