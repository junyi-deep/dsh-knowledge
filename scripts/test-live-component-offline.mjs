// Public seam: select packaged files from the isolated DSH main conversation.
import { execFileSync } from 'node:child_process'
import { basename, join } from 'node:path'
import { readFileSync, realpathSync, writeFileSync, createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const { distribution } = JSON.parse(
  execFileSync(process.execPath, ['scripts/dsh-components.mjs', 'manifest'], { encoding: 'utf8' }),
)
const cache = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS)
const proxy = createServer()
let attempts = 0
proxy.on('connect', (_, socket) => {
  attempts++
  socket.destroy()
})
proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
try {
  await runSession(
    [
      async function offline({ fixture, page, button, click, field }) {
        const bad = join(fixture.cwd, 'incomplete.zip')
        writeFileSync(bad, 'truncated')
        await click('配置当前会话的知识库')
        await click('打开组件下载网络设置')
        await click('使用 HTTP 代理')
        await field('HTTP 代理地址').fill('127.0.0.1:' + proxy.address().port)
        await click('保存网络设置')
        await click('下载并安装知识库组件')
        await page.getByRole('alert').filter({ hasText: '代理' }).waitFor()
        assert(attempts > 0)
        const choose = async (path, label = '选择离线组件包') => {
          const handle = page.waitForEvent('filechooser')
          await click(label)
          await (await handle).setFiles(path)
        }
        await button('选择离线组件包').waitFor()
        await choose(bad)
        await page.getByRole('alert').filter({ hasText: '离线包' }).waitFor()
        assert.equal(await field('搜索知识库、来源或路径').count(), 0)
        assert.equal(await button('下载并安装知识库组件').innerText(), '下载并安装')
        await button('重新选择离线组件包').waitFor()
        attempts = 0
        // Name the outer ZIP for this machine, but give its central directory
        // a different supported platform's archive. Do not trust the filename.
        const key = process.platform + '-' + process.arch
        const other = key === 'linux-x64' ? 'darwin-arm64' : 'linux-x64'
        const name = 'codegraph-' + other + '.tar.gz'
        const archive = distribution + '-' + key + '.zip'
        if (process.platform === 'linux') {
          const arch = process.arch === 'x64' ? 'x86_64' : 'aarch64'
          const old = 'xerj-1.0.0-rc.107-' + arch + '-unknown-linux-gnu.tar.gz'
          const legacy = 'components-v1-' + key + '.zip'
          writeFileSync(join(fixture.cwd, old), 'obsolete')
          execFileSync('zip', ['-q', legacy, old], { cwd: fixture.cwd })
          await choose(join(fixture.cwd, legacy), '重新选择离线组件包')
          await page
            .getByRole('alert')
            .filter({ hasText: '旧版 Linux' })
            .filter({ hasText: archive })
            .waitFor()
          assert.equal(await field('搜索知识库、来源或路径').count(), 0)
          assert.equal(attempts, 0)
        }
        writeFileSync(join(fixture.cwd, name), 'incompatible')
        if (process.platform === 'win32')
          execFileSync(
            join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
            ['-a', '-cf', archive, name],
            { cwd: fixture.cwd },
          )
        else execFileSync('zip', ['-q', archive, name], { cwd: fixture.cwd })
        const archiveData = readFileSync(join(fixture.cwd, archive))
        assert.equal(archiveData.readUInt32LE(0), 0x04034b50, 'Expected a ZIP local header')
        const dataTransfer = await page.evaluateHandle(
          ({ name, data }) => {
            const list = new DataTransfer()
            list.items.add(new File([new Uint8Array(data)], name, { type: 'application/zip' }))
            return list
          },
          { name: archive, data: [...archiveData] },
        )
        await page.locator('.k-prep').dispatchEvent('drop', { dataTransfer })
        await dataTransfer.dispose()
        await page.getByRole('alert').filter({ hasText: other }).filter({ hasText: key }).waitFor()
        assert.equal(attempts, 0)
      },
      async function retryOffline({ fixture, page, field, click, shot }) {
        const key = process.platform + '-' + process.arch
        const dir = join(fixture.cwd, 'offline')
        const file = join(dir, distribution + '-' + key + '.zip')
        await click('配置当前会话的知识库')
        await page.getByRole('alert').filter({ hasText: '离线包' }).waitFor()
        // Prepare with the same user-facing offline command on any build host.
        execFileSync(process.execPath, ['scripts/dsh-components.mjs', 'offline', dir, key], {
          env: { ...process.env, DSH_KNOWLEDGE_COMPONENTS: cache },
        })
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(file)) hash.update(chunk)
        const expected = hash.digest('hex') + '  ' + basename(file)
        assert.equal(readFileSync(file + '.sha256', 'utf8').trim(), expected)
        console.log('Offline package', expected)
        const handle = page.waitForEvent('filechooser')
        await click('重新选择离线组件包')
        await (await handle).setFiles(file)
        await page.getByRole('progressbar').waitFor()
        await shot('components-offline')
        await field('搜索知识库、来源或路径').waitFor({ timeout: 180000 })
        assert.equal(attempts, 0, '选择离线安装后不应自动恢复联网')
      },
    ],
    { components: false },
  )
} finally {
  proxy.close()
}
