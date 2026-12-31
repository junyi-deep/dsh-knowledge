// Public seam: select packaged files from the isolated DSH main conversation.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { realpathSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const cache = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS)
await runSession(
  async function offline({ fixture, page, button, click, shot }) {
    const file = join(fixture.cwd, 'components.zip')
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
    // The release manifest selects exactly this platform's assets even when
    // the cache contains multiple targets. Windows ships two ZIPs inside the ZIP.
    const { targets } = JSON.parse(
      execFileSync(process.execPath, ['scripts/dsh-components.mjs', 'manifest'], { encoding: 'utf8' }),
    )
    const { engine, model, graph } = targets[process.platform + '-' + process.arch]
    const files = [engine, ...model, graph].map((part) => part.name)
    if (process.platform === 'linux') execFileSync('zip', ['-q', '-0', file, ...files], { cwd: cache })
    else execFileSync('tar', ['-achf', file, '--options', 'zip:compression=store', ...files], { cwd: cache })
    await choose(file)
    await page.getByRole('progressbar').waitFor()
    await shot('components-offline')
    const ready = button('保存选择')
    const error = page.getByRole('alert').filter({ hasText: '离线包' })
    await ready.or(error).first().waitFor({ timeout: 180000 })
    assert(await ready.isVisible(), await page.getByRole('dialog').last().innerText())
  },
  { components: false },
)
