// Acceptance seam: DSH's isolated main conversation and its reachable panel.
// Discover only public runSession scripts. The old runUI probe is never loaded
// into a test host. Each script installs a fresh profile, including on failure.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const { values, positionals } = parseArgs({
  options: { list: { type: 'boolean' }, shard: { type: 'string' }, package: { type: 'string' } },
  allowPositionals: true,
})
const upgrades = {
  'preference-upgrade': 'DSH_MIGRATION_UPGRADE',
  'upgrade-protection': 'DSH_MIGRATION_UPGRADE',
  'project-upgrade': 'DSH_PROJECT_UPGRADE',
}
const files = readdirSync('scripts')
  .filter((name) => /^test-live-[\w-]+\.mjs$/.test(name))
  .sort()
  .filter((name) => /\bawait\s+runSession\s*\(/.test(readFileSync(join('scripts', name), 'utf8')))
  .map((name) => name.slice('test-live-'.length, -4))
for (const name of [...Object.keys(upgrades), 'components', 'index-space', 'word', ...positionals])
  assert(files.includes(name), 'Unknown or missing DSH session test: ' + name)
let cases = positionals.length ? positionals : files
if (values.shard) {
  assert.match(values.shard, /^[1-9]\d*\/[1-9]\d*$/)
  const [part, count] = values.shard.split('/').map(Number)
  assert(part <= count && count <= cases.length)
  cases = cases.filter((_, i) => i % count === part - 1)
}
for (const name of cases) {
  const fixture = upgrades[name]
    ? 'v0.8.2 → candidate via ' + upgrades[name]
    : name === 'format-upgrade'
      ? 'build parser versions 1 → 2'
      : name === 'index-space'
        ? 'DSH_TEST_ENGINE=1'
        : ''
  console.log(name, fixture)
}
if (values.list) process.exit(0)

const components = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS || '.cache/components')
const pack = (cwd, dest = '.') => {
  const name = execFileSync('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', dest], {
    encoding: 'utf8',
    cwd,
    shell: process.platform === 'win32',
  }).trim()
  return realpathSync(join(cwd, dest, name))
}
function baseline(dir) {
  const commit = 'bd34213afcb54cb33992ae38f4cc1072818fbc6a' // v0.8.2
  const tar = join(dir, 'baseline.tar')
  execFileSync('git', [
    'archive',
    '--output',
    tar,
    commit,
    'package.json',
    'lib',
    'bin',
    'icon.svg',
    'cordis.patch.yml',
    'README.md',
    'LICENSE',
    'NOTICE',
    'CHANGELOG.md',
    'locale',
  ])
  execFileSync('tar', ['-xf', tar, '-C', dir])
  const manifest = join(dir, 'package.json')
  const released = JSON.parse(readFileSync(manifest, 'utf8'))
  assert.equal(released.version, '0.8.2')
  if (JSON.parse(readFileSync('package.json', 'utf8')).version === released.version) {
    // A development checkout can still have the same package version as the
    // baseline. DSH must see two distinct versions to perform the upgrade.
    writeFileSync(manifest, JSON.stringify({ ...released, version: '0.8.2-before.1' }))
  }
  return pack(dir)
}
mkdirSync('.cache', { recursive: true })
const temp = mkdtempSync('.cache/session-')
const failures = []
try {
  const pkg = values.package ? realpathSync(values.package) : pack(process.cwd(), temp)
  let old
  for (const [i, name] of cases.entries()) {
    console.log(`[${i + 1}/${cases.length}] ${name}`)
    const test = join('scripts', 'test-live-' + name + '.mjs')
    const env = { ...process.env, DSH_KNOWLEDGE_COMPONENTS: components, DSH_TEST_ENGINE: '1' }
    if (env.DSH_TEST_SCREENSHOTS) env.DSH_TEST_SCREENSHOTS = resolve(env.DSH_TEST_SCREENSHOTS, name)
    const key = upgrades[name]
    if (key) {
      old ??= baseline(resolve(temp))
      env[key] = pkg
    }
    const result = spawnSync(env.DSH_TEST_WRAPPER || process.execPath, [test, key ? old : pkg], {
      env,
      stdio: 'inherit',
    })
    if (result.error) throw result.error
    if (result.signal) throw Error(name + ' interrupted: ' + result.signal)
    if (result.status !== 0) failures.push(name)
    console.log(name, result.status === 0 ? 'PASS' : 'FAIL')
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
assert.equal(failures.length, 0, 'DSH session failures: ' + failures.join(', '))
