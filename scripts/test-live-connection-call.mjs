// Only the isolated DSH main session. Enter the panel's public commands in
// its built-in terminal. Observe stdout files, never open a connection file.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

let pause
let rankings = 0
await runSession(
  async function incoming({ page, click, button, field, fixture, until, shot }) {
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 120000 })
    await click('添加资料')
    await click('粘贴文字作为原始资料')
    await field('标题').fill('来电核对')
    await field('正文').fill('SyntheticOrbit 的编号为 ALPHA714')
    await click('保存到原始资料')
    await page
      .locator('.k-reader')
      .getByText(/ALPHA714/)
      .waitFor()
    await click('关闭详情')
    await click('知识库设置')
    await click('查看检索与处理')
    await click('展开高级参数')
    await page.getByRole('switch', { name: 'AI 重排' }).click()
    await click('确认启用模型重排')
    await click('查看高级设置')
    await click('新建连接，默认只读，可选管理知识')
    await field('连接名称').fill('验证来电')
    await page.getByRole('checkbox', { name: '整个知识库' }).check()
    await click('创建')
    const card = page.locator('.k-connection-code')
    const status = card.getByRole('status')
    const code = card.locator('pre')
    await status.getByText(/配置已生成.*尚未收到调用/).waitFor()
    const session = await page.context().newPage()
    await session.goto(page.url())
    await session.getByRole('button', { name: 'Open right sidebar' }).click()
    await session.getByRole('button', { name: 'Choose shell' }).click()
    await session.getByRole('menuitem', { name: 'bash', exact: true }).click()
    const terminal = session.getByRole('textbox', { name: 'Terminal', exact: true })
    await terminal.waitFor()
    async function enter(line) {
      assert(!/[\x00-\x1f]/.test(line))
      await terminal.focus()
      await session.keyboard.insertText(line)
      await session.keyboard.press('Enter')
    }
    const local = (path) => {
      assert.match(path, /^\/[\w@.+ /-]+$/)
      assert([fixture.root, realpathSync(fixture.root)].some((root) => path.startsWith(root + '/')))
      assert(!path.includes('..'))
      return "'" + path + "'"
    }
    const output = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '')
    async function verifyConnection(round, invalidate) {
      await click('查看Claude Code配置')
      const config = Object.values(JSON.parse(await code.innerText()).mcpServers)
      assert.equal(config.length, 1)
      const [{ command, args }] = config
      assert.equal(command, 'node')
      assert.equal(args.length, 4)
      assert.deepEqual(args.slice(1, 3), ['mcp', '--connection'])
      assert(args[0].endsWith('/bin/knowledge.mjs'))
      assert(/\/clients\/[a-f0-9-]+\.json$/.test(args[3]))
      const bin = local(args[0])
      const connection = local(args[3])
      if (round === 'first') {
        await click('查看CLI配置')
        const search = await code.innerText()
        assert.equal(search, 'node ' + bin + " search '关键词' --connection " + connection)
        const file = join(fixture.root, 'search.txt')
        await enter(search.replace('关键词', 'SyntheticOrbit') + ' > ' + local(file))
        await until(() => output(file).includes('ALPHA714'), '未收到 CLI 命中')
        await click('测试连接')
        await status.getByText(/宿主可达.*本连接收到调用/).waitFor()
      }
      const log = join(fixture.root, round + '.jsonl')
      const send = (id, method, params) => enter(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      const response = (id) =>
        output(log)
          .split('\n')
          .slice(0, -1)
          .map((line) => JSON.parse(line))
          .find((reply) => reply.id === id)
      const reply = (id) => until(() => response(id), '未收到 MCP 响应 ' + id)
      const query = (id) =>
        send(id, 'tools/call', { name: 'knowledge_search', arguments: { query: 'SyntheticOrbit' } })
      await enter('node ' + bin + ' mcp --connection ' + connection + ' > ' + local(log))
      try {
        await send(1, 'initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'DSH-test', version: '1.0' },
        })
        assert.equal((await reply(1)).result.serverInfo.name, 'dsh-knowledge')
        await send(undefined, 'notifications/initialized')
        await send(2, 'tools/list')
        const list = await reply(2)
        assert.deepEqual(list.result.tools.map((tool) => tool.name).sort(), [
          'knowledge_read',
          'knowledge_search',
        ])
        if (round === 'second') {
          await click('测试连接')
          await status.getByText(/宿主可达.*尚未收到调用/).waitFor()
        }
        await query(3)
        const hit = await reply(3)
        const { quote, pageId } = hit.result.structuredContent.results[0]
        assert.match(quote, /ALPHA714/)
        assert.match(pageId, /^[a-z0-9-]+$/i)
        const read = (id) => send(id, 'tools/call', { name: 'knowledge_read', arguments: { pageId } })
        await read(4)
        assert.match((await reply(4)).result.structuredContent.page.text, /ALPHA714/)
        await click('测试连接')
        await status.getByText(/宿主可达.*本连接收到调用/).waitFor()
        assert.match(await status.innerText(), /本连接收到调用.*\d+:\d+/)
        assert.doesNotMatch(await status.innerText(), /客户端已调用|已连接|已接通/)
        await shot('received-' + round)
        // Once reranking starts we know the host accepted the request, but no
        // result may reach the terminal if access changes before it completes.
        const before = rankings
        pause = Promise.withResolvers()
        try {
          await query(5)
          await until(() => rankings > before, '未收到在途重排请求', 8000)
          assert.equal(response(5), undefined)
          await invalidate()
        } finally {
          pause.resolve()
          pause = undefined
        }
        const refused = async (id) => {
          const denied = await reply(id)
          assert.equal(denied.result.isError, true)
          assert.match(denied.result.content[0].text, /实时请求失败/)
          assert.doesNotMatch(JSON.stringify(denied), /ALPHA714|来电核对/)
        }
        await refused(5)
        await query(6)
        await refused(6)
        await read(7)
        await refused(7)
        assert.equal(rankings, before + 1)
      } finally {
        await terminal.press('Control+c')
      }
    }

    await verifyConnection('first', async () => {
      await click('重新配置连接')
      await field('连接名称').fill('替换后')
      await click('确认替换连接')
      await button('查看 替换后 的接入配置').waitFor()
      await status.getByText(/配置已生成.*尚未收到调用/).waitFor()
    })
    await verifyConnection('second', async () => {
      await click('立即撤销此连接')
      await card.waitFor({ state: 'hidden' })
      assert.equal(await button('查看 替换后 的接入配置').count(), 0)
    })
    await session.close()
  },
  {
    async observe({ prompt }, block) {
      if (!prompt.includes('ALPHA714')) return
      rankings++
      if (pause) await pause.promise
      block.text = '[100]'
    },
  },
)
