// DSH main session, real panel, synthetic sources and observed loopback model.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

const requests = []
await runSession(
  async function overlap({ page, fixture, click, field, button, until }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('规范')
    await click('创建')
    await click('查看知识源')
    for (const [name, files] of [
      ['外部', { '精确.md': 'EXACT920', '打标.md': 'TAG078', '仅继承.md': 'OMIT563' }],
      ['内部', { '文档.md': 'KEEP679', 'private.py': 'def SyntheticOrbit(): return "CODE711"' }],
    ]) {
      const path = join(fixture.cwd, name)
      mkdirSync(path)
      for (const [file, body] of Object.entries(files))
        writeFileSync(join(path, file), file.endsWith('.md') ? 'SyntheticOrbit ' + body : body)
      await click('新增知识源')
      await field('来源名称').fill(name)
      await field('目录或文件绝对路径').fill(path)
      await click('检查来源范围与可读资料')
      if (name === '内部') await page.getByRole('checkbox', { name: '确认将源码加入知识库' }).check()
      await click('保存来源并立即同步')
      await button('查看知识源详情 ' + name).waitFor()
    }
    await click('查看全部资料')
    await click('打开「打标.md」')
    await button('整理标签和摘要').or(button('查看资料信息')).first().waitFor()
    if (!(await button('整理标签和摘要').isVisible())) await click('查看资料信息')
    await click('整理标签和摘要')
    await field('输入标签').fill('公开')
    await click('保存标签和摘要')
    await page.locator('.k-reader').getByText('#公开').waitFor()
    await click('关闭详情')
    await page.getByText('New Session', { exact: true }).last().click()
    const composer = page.locator('[data-composer-input=true]').first()
    await composer.fill('请查 SyntheticOrbit')
    await click('配置当前会话的知识库')
    const picker = page.getByRole('dialog', { name: '会话知识库' })
    const box = (name) => picker.getByRole('checkbox', { name })
    await box('规范').check()
    await click('查看当前会话的读取范围')
    await click('仅允许读取文档「规范」')
    await picker.getByText('4 份可用').waitFor()
    await click('更多选择')
    await click('精确选择资料')
    await box(/精确.md/).check()
    await click('返回会话选择')
    await click('打开知识库设置')
    await click('选标签')
    await page.getByRole('checkbox', { name: /公开/ }).check()
    await click('返回会话')
    await field('搜索知识库、来源或路径').fill('外部')
    await box('外部 · 规范').uncheck()
    await button('撤销缩小范围').waitFor()
    await picker.getByText('部分可读', { exact: true }).first().waitFor()
    await click('管理「外部」的读取范围')
    await picker.getByText('3 份可用').waitFor()
    await button('允许读取源码「内部」').waitFor()
    await button('从会话移除「精确.md」').waitFor()
    await button('从会话移除「公开」').waitFor()
    await picker.getByText('规范 · 独立选择', { exact: true }).first().waitFor()
    await page.keyboard.press('Escape')
    await composer.press('Enter')
    const result = await until(() => requests.find((r) => r.results.length), '没有返回依据')
    const text = result.results.join('')
    for (const marker of ['EXACT920', 'TAG078', 'KEEP679']) assert(text.includes(marker), text)
    assert.doesNotMatch(text, /OMIT563|CODE711/)
  },
  { observe: (r) => requests.push(r) },
)
