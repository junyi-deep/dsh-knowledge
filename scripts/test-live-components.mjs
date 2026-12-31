// Public seam: isolated DSH main composer and the library panel reached from it.
// No probe calls, direct knowledge operations or private database inspection.
import { join } from 'node:path'
import { symlinkSync, realpathSync, renameSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const cache = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS)
await runSession(
  [
    async function preparation({ fixture, page, click, button, shot }) {
      const composer = page.locator('[data-composer-input=true]').first()
      const draft = '稍后再问，先保留这段草稿。'
      await composer.fill(draft)
      await click('配置当前会话的知识库')
      const setup = page.getByRole('heading', { name: '准备知识库组件', exact: true })
      await setup.waitFor()
      assert.equal(await page.getByRole('tab', { name: '知识库' }).count(), 0)
      await shot('components-composer')
      await page.keyboard.press('Escape')
      await setup.waitFor({ state: 'hidden' })
      assert.equal(await composer.innerText(), draft)
      await click('知识库')
      await setup.waitFor()
      assert.equal(await button('新建知识库').count(), 0)
      await shot('components-panel')
      symlinkSync(cache, fixture.env.DSH_KNOWLEDGE_COMPONENTS, 'dir')
      const opened = button('新建知识库')
      const failed = page.getByText(/校验失败|操作失败|找不到 XERJ|请检查组件版本|限流/)
      await opened.or(failed).first().waitFor({ timeout: 45000 })
      assert(await opened.isVisible(), await page.locator('.dsk-root').first().innerText())
      assert.equal(await setup.count(), 0)
    },
    async function restart({ fixture, page, click, button }) {
      await click('配置当前会话的知识库')
      await button('保存选择').waitFor({ timeout: 30000 })
      const query = page.getByRole('dialog').last().getByRole('textbox').first()
      await query.fill('草稿 ORBIT327')
      const home = join(fixture.state, 'knowledge', 'web')
      const model = readdirSync(home, { recursive: true }).find((path) => path.endsWith('model.safetensors'))
      assert(model)
      const file = join(home, model)
      renameSync(file, file + '.off')
      await page.getByRole('heading', { name: '准备知识库组件', exact: true }).waitFor({ timeout: 6000 })
      assert.equal(await button('保存选择').count(), 0)
      renameSync(file + '.off', file)
      await button('保存选择').waitFor({ timeout: 30000 })
      assert.equal(await query.inputValue(), '草稿 ORBIT327')
    },
  ],
  {
    components: false,
    beforeStart(fixture, index) {
      fixture.env.DSH_KNOWLEDGE_COMPONENTS = join(fixture.root, 'cache-' + index)
    },
  },
)
