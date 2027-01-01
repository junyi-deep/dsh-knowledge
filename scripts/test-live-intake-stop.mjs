// Synthetic loopback endpoint deliberately holds a Git preflight while
// a user stops the queued paths in the real, isolated DSH main conversation.
import { runSession } from './dsh-ui-test.mjs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const sockets = new Set()
let visits = 0,
  hold = true
const server = createServer((socket) => {
  visits++
  sockets.add(socket)
  socket.on('error', () => {}).on('close', () => sockets.delete(socket))
  if (!hold) socket.destroy()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
const git = 'https://127.0.0.1:' + port + '/'
await new Promise((resolve) => server.close(resolve))
try {
  await runSession([
    async function stopBatch({ page, click, button, field, fixture, until }) {
      await click('知识库')
      await button('添加资料').waitFor({ timeout: 90000 })
      await click('添加资料')
      const input = field('本地路径或 Git 地址')
      await input.fill(git + 'offline.git')
      await click('添加来源')
      await page
        .getByText(/网络不可用/)
        .first()
        .waitFor()
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
      const paths = Array.from({ length: 30 }, (_, i) => join(fixture.cwd, '未提交' + i + '.txt'))
      await input.fill([git + 'hold.git', ...paths].join('\n'))
      await click('添加来源')
      await until(() => sockets.size, 'Git 检查未开始')
      await click('停止检查和添加后续来源')
      await page.getByText(/已停止后续 30 项/).waitFor()
      assert((await page.getByRole('button', { name: /^移除待添加项 / }).count()) <= 25)
      hold = false
      for (const socket of sockets) socket.destroy()
      await button('继续检查已停止的来源').waitFor()
    },
    async function resumeChecks({ page, button, click, until }) {
      const before = visits
      await click('知识库')
      await button('添加资料').waitFor({ timeout: 90000 })
      await click('添加资料')
      await until(() => visits > before, '网络恢复后未复查失败的 Git 地址')
      assert.match(await button('继续检查已停止的来源').innerText(), /30/)
      const rows = page.getByRole('button', { name: /^移除待添加项 / })
      assert.equal(await rows.count(), 25)
      await click('下一页')
      assert.equal(await rows.count(), 7)
    },
  ])
} finally {
  for (const socket of sockets) socket.destroy()
  server.close()
}
