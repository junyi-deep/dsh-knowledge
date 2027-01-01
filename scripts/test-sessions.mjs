// Acceptance seam: DSH's isolated main conversation and its reachable panel.
// Discover only public runSession scripts. The old runUI probe is never loaded
// into a test host. Each script installs a fresh profile, including on failure.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const { values, positionals } = parseArgs({
  options: {
    list: { type: 'boolean' },
    commit: { type: 'string' },
    shard: { type: 'string' },
    package: { type: 'string' },
  },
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
if (values.commit !== undefined) {
  assert.match(values.commit, /^[a-f0-9]{40}$/)
  assert(!values.package && !values.shard, '--commit must be tested separately from the packaged build')
  assert.deepEqual(cases, ['release'], 'Use --commit <full commit> release')
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  execFileSync('git', [
    'diff',
    '--exit-code',
    '--quiet',
    values.commit,
    '--',
    'package.json',
    ...manifest.files,
  ])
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
  return pack(dir)
}
mkdirSync('.cache', { recursive: true })
const temp = mkdtempSync('.cache/session-')
const failures = []
try {
  const pkg = values.commit
    ? 'git+https://github.com/junyi-deep/dsh-knowledge.git#' + values.commit
    : values.package
      ? realpathSync(values.package)
      : pack(process.cwd(), temp)
  if (values.commit) console.log('DSH Git install', pkg)
  else {
    const sha256 = createHash('sha256').update(readFileSync(pkg)).digest('hex')
    console.log('DSH plugin SHA-256', sha256)
    if (process.env.DSH_TEST_SHA256) assert.equal(sha256, process.env.DSH_TEST_SHA256)
  }
  let old
  for (const [i, name] of cases.entries()) {
    console.log(`[${i + 1}/${cases.length}] ${name}`)
    const test = join('scripts', 'test-live-' + name + '.mjs')
    const env = { ...process.env, DSH_KNOWLEDGE_COMPONENTS: components, DSH_TEST_ENGINE: '1' }
    if (env.DSH_TEST_SCREENSHOTS) env.DSH_TEST_SCREENSHOTS = resolve(env.DSH_TEST_SCREENSHOTS, name)
    const key = upgrades[name]
    if (key) {
      // Isolate the released artifact even when a development package has the same filename.
      old ??= baseline(mkdtempSync(resolve(temp, 'baseline-')))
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
