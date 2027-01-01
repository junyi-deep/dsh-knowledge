// 唯一验收入口为隔离 DSH 主会话和可达的真实知识库面板。
// 环回服务模拟 XERJ 新索引校验失败，旧索引继续提供增量写入。
import { createServer } from 'node:http'
import { once } from 'node:events'
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'

let mismatched = false
let throttle = false,
  limitedIndex = '',
  retriedAt = 0,
  retryAt = 0,
  repeated = false
const generations = new Map()
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const [index, op] = url.pathname.slice(1).split('/')
  const send = (value) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(value))
  }
  let body = ''
  for await (const bytes of req) body += bytes
  if (index === '_nodes')
    return send({ nodes: { local: { build_hash: 'xerj', jvm: { vm_version: '1.0.0' } } } })
  if (req.method === 'PUT') {
    generations.set(index, new Map())
    return send({ acknowledged: true })
  }
  if (index === 'v1')
    return send({ data: { backend: 'neural', scope: { index: url.searchParams.get('index') } } })
  if (index === '_bulk') {
    const lines = body
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const items = []
    while (lines.length) {
      const next = lines.shift(),
        name = Object.keys(next)[0],
        meta = next[name]
      const docs = generations.get(meta._index)
      if (meta._index === limitedIndex && docs.has(meta._id)) repeated = true
      if (name === 'delete') docs.delete(meta._id)
      else docs.set(meta._id, lines.shift())
      items.push({ [name]: { ...meta, status: 200 } })
    }
    return send({ items })
  }
  if (op === '_count' && throttle) {
    throttle = false
    limitedIndex = index
    retryAt = Date.now() + 10000
    res.writeHead(429, { 'Retry-After': '10' })
    return res.end()
  }
  if (op === '_count' && index === limitedIndex) retriedAt = Date.now()
  if (op === '_count') return send({ count: mismatched ? 77 : generations.get(index).size })
  if (op === '_mget')
    return send({ docs: JSON.parse(body).ids.map((id) => ({ _source: generations.get(index).get(id) })) })
  res.writeHead(404)
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  await runSession(
    [
      async function failedRebuild({ page, field, button, click }) {
        await click('知识库')
        await button('新建知识库').waitFor({ timeout: 120000 })
        await click('新建知识库')
        await field('新建知识库').fill('重建恢复')
        await click('创建')
        await click('添加资料')
        await click('粘贴文字作为原始资料')
        await field('标题').fill('证据')
        await field('正文').fill('NEBULA 371')
        await click('保存到原始资料')
        await click('关闭详情')
        await click('知识库设置')
        await click('查看高级设置')
        await click('查看诊断与记录')
        await click('查看语义检索')
        await click('连接已有的本机或远程服务')
        await page.getByLabel('XERJ 地址').fill('http://127.0.0.1:' + server.address().port)
        await page.getByLabel('DSH 凭据名称').fill('XERJ_FIXTURE')
        await page.getByRole('checkbox', { name: '启用 XERJ' }).check()
        await page.getByRole('checkbox', { name: /允许向指定 XERJ/ }).check()
        await click('保存并连接索引服务')
        await page
          .getByText(/XERJ · neural.*已索引 1/)
          .first()
          .waitFor({ timeout: 30000 })
        mismatched = true
        await click('新建索引，成功后切换')
        const failure = page.getByText(/重建失败.*仍使用上次验证通过的索引/)
        await failure.waitFor()
        await click('重试未完成的索引任务')
        await page
          .getByText(/同步完成/)
          .first()
          .waitFor({ state: 'attached' })
        assert(await failure.isVisible())
        mismatched = false
        throttle = true
        await click('新建索引，成功后切换')
        await page.getByText(/重建等待中.*限流/).waitFor()
      },
      async function restoreRebuild({ page, button, click }) {
        await click('知识库')
        await button('知识库设置').waitFor({ timeout: 120000 })
        await click('知识库设置')
        await click('查看高级设置')
        await click('查看诊断与记录')
        await click('查看语义检索')
        const failure = page.getByText(/重建失败|重建等待中|正在恢复重建/)
        await page
          .getByText(/重建完成，已切换到新索引/)
          .first()
          .waitFor({ state: 'attached', timeout: 40000 })
        assert(retriedAt >= retryAt, '限流期间不能继续请求')
        assert(!repeated, '已收到回执的分块无需重发')
        await failure.waitFor({ state: 'hidden' })
        await page
          .getByText(/XERJ · neural.*已索引 1/)
          .first()
          .waitFor()
      },
    ],
    {
      beforeStart(fixture) {
        fixture.env.XERJ_FIXTURE = 'synthetic-index'
      },
    },
  )
} finally {
  server.closeAllConnections()
  server.close()
}
