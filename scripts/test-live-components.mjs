// Public seam: isolated DSH main composer and the library panel reached from it.
// No probe calls, direct knowledge operations or private database inspection.
import { join } from 'node:path'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, symlinkSync, realpathSync, renameSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const cache = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS)
const windows = process.platform === 'win32'
async function lockDestination(root) {
  if (!windows) {
    chmodSync(root, 0o500)
    return () => chmodSync(root, 0o700)
  }
  // Only lock a new, empty directory in this profile. The child holds it as
  // its working directory until stdin closes, even if the test exits early.
  const { xerjRelease } = JSON.parse(
    execFileSync(process.execPath, ['scripts/dsh-components.mjs', 'manifest'], { encoding: 'utf8' }),
  )
  const cwd = join(root, xerjRelease + '-win32-' + process.arch)
  mkdirSync(cwd)
  const holder = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    cwd,
    stdio: ['pipe', 'ignore', 'inherit'],
    windowsHide: true,
  })
  await once(holder, 'spawn')
  const done = once(holder, 'exit')
  return async () => {
    holder.stdin.end()
    assert.equal((await done)[0], 0)
  }
}
await runSession(
  [
    async function preparation({ fixture, page, click, button, shot, field }) {
      const composer = page.locator('[data-composer-input=true]').first()
      const draft = '稍后再问，先保留这段草稿。'
      await composer.fill(draft)
      await click('配置当前会话的知识库')
      const setup = page.getByRole('heading', { name: '准备知识库组件', exact: true })
      await setup.waitFor()
      assert.equal(await field('搜索知识库、来源或路径').count(), 0)
      await button('下载并安装知识库组件').waitFor()
      const description = await page.getByRole('dialog').filter({ has: setup }).innerText()
      assert.match(description, /需下载 [0-9.]+ MiB.*预留 [0-9.]+ MiB/)
      assert.match(description, /授权.*自动修复/)
      await shot('components-composer')
      await page.keyboard.press('Escape')
      await setup.waitFor({ state: 'hidden' })
      assert.equal(await composer.innerText(), draft)
      await click('知识库')
      await setup.waitFor()
      assert.equal(await button('新建知识库').count(), 0)
      await shot('components-panel')
      // Fault injection in the disposable profile. A locked destination must
      // preserve the gate, identify the failed step without paths, and recover
      // during a subsequent activation as soon as the filesystem allows it.
      const target = join(fixture.state, 'knowledge', 'web', 'local-search')
      const release = await lockDestination(target)
      try {
        symlinkSync(cache, fixture.env.DSH_KNOWLEDGE_COMPONENTS, windows ? 'junction' : 'dir')
        const alert = page.getByRole('alert').filter({ hasText: /权限|占用/ })
        // The blocked activation follows the automatic scan, extraction
        // and both native runtime checks, even on a cold CI machine.
        await alert.waitFor({ timeout: 120000 })
        const reason = await alert.innerText()
        assert.match(
          reason,
          windows ? /启用 XERJ 和语义模型.*(EBUSY|EPERM|EACCES)/ : /启用 XERJ 和语义模型.*EACCES/,
        )
        assert(!reason.includes(fixture.root))
        assert.equal(await button('新建知识库').count(), 0)
        await page
          .getByRole('status')
          .filter({ hasText: /启用 XERJ 和语义模型.*重试/ })
          .waitFor({ timeout: 120000 })
      } finally {
        await release()
      }
      const opened = button('新建知识库')
      const failed = page.getByText(/校验失败|操作失败|找不到 XERJ|请检查组件版本|限流/)
      await opened.or(failed).first().waitFor({ timeout: 120000 })
      assert(await opened.isVisible(), await page.locator('.dsk-root').first().innerText())
      assert.equal(await setup.count(), 0)
    },
    async function restart({ fixture, page, click, field, button, until, shot }) {
      await click('配置当前会话的知识库')
      const query = field('搜索知识库、来源或路径')
      const setup = page.getByRole('heading', { name: '准备知识库组件', exact: true })
      const dialog = page.getByRole('dialog').filter({ has: setup })
      // Both restart and recheck run native checks. XERJ startup alone can take
      // 45s. Allow longer only while the dialog reports active verification.
      async function waitForSearch(step) {
        const start = Date.now()
        let lastActive = start
        let lastPhase
        await until(
          async () => {
            if (await query.isVisible()) return true
            const [error] = await dialog.getByRole('alert').allInnerTexts()
            if (error) assert.fail(step + '失败：' + error)
            const [phase] = await dialog.getByRole('status').allInnerTexts()
            if (phase && /^(检查|校验|验证|清理|打开知识库)/.test(phase)) {
              lastActive = Date.now()
              if (phase !== lastPhase) console.log(step, lastActive - start, 'ms', phase)
              lastPhase = phase
            }
            // Recheck starts on the download screen. Returning there after
            // verification needs intervention, even if periodic scans resume.
            if (lastPhase && (await button('下载并安装知识库组件').isVisible()))
              assert.fail(step + '后仍需安装组件：' + (await dialog.innerText()))
            assert(Date.now() - lastActive < 30000, step + '后 30 秒未显示组件检查进度或搜索框')
          },
          step + '后组件检查未在 120 秒内完成',
          120000,
        )
        assert.equal(await setup.count(), 0)
        console.log(step, Date.now() - start, 'ms', '已显示会话搜索框')
      }
      await waitForSearch('重启')
      await query.fill('草稿 ORBIT327')
      const home = join(fixture.state, 'knowledge', 'web')
      const model = readdirSync(home, { recursive: true }).find((path) => path.endsWith('model.safetensors'))
      assert(model)
      const file = join(home, model)
      renameSync(file, file + '.off')
      await setup.waitFor({ timeout: 6000 })
      assert.equal(await query.count(), 0)
      await button('下载并安装知识库组件').waitFor()
      await page.getByText(/需下载 86\.7 MiB/).waitFor()
      renameSync(file + '.off', file)
      await click('重新检测本机组件')
      await waitForSearch('重新检测')
      assert.equal(await query.inputValue(), '草稿 ORBIT327')
      await shot('components-restored-draft')
    },
  ],
  {
    components: false,
    beforeStart(fixture, index) {
      fixture.env.DSH_KNOWLEDGE_COMPONENTS = join(fixture.root, 'cache-' + index)
    },
  },
)
