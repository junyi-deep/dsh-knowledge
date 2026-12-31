// Public seam: select packaged files from the isolated DSH main conversation.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { realpathSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const cache = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS)
await runSession(
  async function offline({ fixture, page, button, click, shot }) {
    const key = process.platform + '-' + process.arch
    const file = join(fixture.cwd, 'components-v1-' + key + '.zip')
    const bad = join(fixture.cwd, 'incomplete.zip')
    writeFileSync(bad, 'truncated')
    await click('配置当前会话的知识库')
    const choose = async (path) => {
      const handle = page.waitForEvent('filechooser')
      await click('选择离线组件包')
      await (await handle).setFiles(path)
    }
    await button('选择离线组件包').waitFor()
    await choose(bad)
    await page.getByRole('alert').filter({ hasText: '离线包' }).waitFor()
    assert.equal(await button('保存选择').count(), 0)
    // Prepare with the same user-facing offline command on any build host.
    execFileSync(process.execPath, ['scripts/dsh-components.mjs', 'offline', fixture.cwd, key], {
      env: { ...process.env, DSH_KNOWLEDGE_COMPONENTS: cache },
    })
    await choose(file)
    await page.getByRole('progressbar').waitFor()
    await shot('components-offline')
    await button('保存选择').waitFor({ timeout: 180000 })
  },
  { components: false },
)
