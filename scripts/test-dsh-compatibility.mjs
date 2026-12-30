import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'

const plugin = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const { engines, ...peersOnly } = plugin
// DSH checks engines.dsh first, while other installers may only check peers.
for (const manifest of [plugin, peersOnly]) {
  for (const version of [
    '0.3.0-rc.4',
    '0.3.0',
    '0.4.0-rc.1',
    '0.4.0-rc.2',
    '0.4.0',
    '0.4.1-alpha.1',
    '0.4.12',
  ]) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
  for (const version of ['0.3.0-rc.3', '0.4.0-alpha.1', '0.5.0-alpha.1', '0.5.0']) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version)?.exempted, false, version)
  }
}
for (const [name, range] of Object.entries(plugin.peerDependencies)) {
  if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(range, engines.dsh)
}
console.log('DSH engine and peer compatibility boundaries passed')
