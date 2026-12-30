import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Exercise the real composer entry and normal grant refresh. Selecting a
// source must not also grant the distractor document in the same library.
export async function setBridgeSource(page, source) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('配置当前会话的知识库').click()
  const dialog = page.getByRole('dialog', { name: '会话知识库' })
  if (source) {
    await dialog.getByRole('tab', { name: '知识源', exact: true }).click()
    await dialog.getByRole('checkbox', { name: source + ' · Bridge fixture', exact: true }).check()
  } else {
    await button('清空当前会话的全部知识库选择').click()
  }
  await button('保存选择').click()
  await dialog.waitFor({ state: 'hidden' })
}

// DSH forwards session tools over a transient ACP lease. An independent
// Knowledge connection or a persistent Claude MCP server would hide regressions
// in that route. Inspect only this fixture's synthetic profile and workspace.
export async function assertBridgeOnly(fixture, call, libraryId) {
  const { env, cwd } = fixture
  assert.equal(env.HOME, join(fixture.root, 'home'))
  assert.equal(env.CLAUDE_CONFIG_DIR, join(env.HOME, '.claude'))
  assert.equal((await call('connection.list', { libraryId })).items.length, 0)
  const workspace = join(cwd, 'deepseek-harness', 'default-workspace')
  const files = [
    join(env.HOME, '.claude.json'),
    join(env.CLAUDE_CONFIG_DIR, '.claude.json'),
    join(env.CLAUDE_CONFIG_DIR, 'settings.json'),
    join(cwd, '.mcp.json'),
    join(workspace, '.mcp.json'),
    join(workspace, '.claude', 'settings.json'),
    join(workspace, '.claude', 'settings.local.json'),
  ]
  for (const file of files) {
    if (!existsSync(file)) continue
    const config = JSON.parse(readFileSync(file, 'utf8'))
    for (const item of [config, ...Object.values(config.projects ?? {})]) {
      assert.equal(Object.keys(item.mcpServers ?? {}).length, 0, 'Unexpected persistent MCP server')
    }
  }
}
