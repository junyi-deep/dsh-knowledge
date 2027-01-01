// One real DSH subagent requested from the main composer, both using the
// synthetic loopback provider. No DSH hooks or external agent plugins.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const trigger = '请子会话核对 SyntheticOrbit'
const prompt = '独立任务 CHILD542 查询 SyntheticOrbit'
const calls = []
await runSession(
  async function childScope({ page, click, until, shot }) {
    await click('配置当前会话的知识库')
    await page.getByLabel('添加文件到本会话').setInputFiles(
      {
        name: '主会话.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('SyntheticOrbit PRIVATE583'),
      },
      { timeout: 120000 },
    )
    await click('查看当前会话的读取范围')
    await page.getByText('1 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    const composer = page.locator('[data-composer-input=true]').first()
    await composer.fill(trigger)
    await click('Send message')
    const child = await until(
      () => calls.find((c) => c.kind === 'agent' && c.prompt.includes('CHILD542')),
      '没有收到子会话的模型请求',
    )
    const initial = calls.find((c) => c.kind === 'agent' && c.prompt.includes(trigger))
    assert(initial.tools.includes('knowledge_search') && initial.tools.includes('knowledge_read'))
    assert.deepEqual(child.tools, [])
    assert.doesNotMatch(JSON.stringify(child), /PRIVATE583/)
    await until(
      () =>
        calls.some((c) => c.kind === 'agent' && c.prompt.includes('Synthetic result — no knowledge access')),
      '主会话没有收到子会话回复',
    )
    await shot('child')
    await composer.fill('主会话再查 SyntheticOrbit')
    await click('Send message')
    const parent = await until(
      () => calls.find((c) => c.prompt.includes('主会话再查') && c.results.length),
      '主会话没有收到工具结果',
    )
    assert.match(parent.results.join(''), /PRIVATE583/)
  },
  { subagent: { trigger, prompt }, observe: (input) => calls.push(input) },
)
