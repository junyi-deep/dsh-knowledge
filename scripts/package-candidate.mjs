// Compare the built tarball with what a checkout of the release commit ships.
// Run on macOS/Linux. Windows tests consume the same verified tarball.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
const { name, version, files } = manifest
if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, 'v' + version)
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const paths = ['package.json', ...files]
const output = resolve('.cache/candidate')
mkdirSync(output, { recursive: true })
const temp = mkdtempSync(resolve('.cache/pack-'))
try {
  const source = join(temp, 'source')
  mkdirSync(source)
  const tar = join(temp, 'source.tar')
  execFileSync('git', ['archive', '--output', tar, commit, ...paths])
  execFileSync('tar', ['-xf', tar, '-C', source])
  const pack = (cwd) => {
    const [report] = Object.values(
      JSON.parse(
        execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temp], {
          cwd,
          encoding: 'utf8',
        }),
      ),
    )
    assert.equal(report.name, name)
    assert.equal(report.version, version)
    assert.deepEqual(
      report.files.filter((f) => f.mode & 0o111).map((f) => f.path),
      ['bin/knowledge.mjs'],
    )
    const path = join(temp, report.filename)
    const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex')
    return { sha256, path, report }
  }
  const archived = pack(source)
  const { sha256, path, report } = pack(process.cwd())
  assert.equal(sha256, archived.sha256, 'Built package differs from release commit ' + commit)
  const expected = execFileSync('git', ['ls-tree', '-r', '--name-only', commit, '--', ...paths], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
  assert.deepEqual(report.files.map((f) => f.path).sort(), expected.sort())
  copyFileSync(path, join(output, report.filename))
  writeFileSync(join(output, report.filename + '.sha256'), sha256 + '  ' + report.filename + '\n')
  console.log({ commit, sha256, ...report })
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, 'sha256=' + sha256 + '\nfilename=' + report.filename + '\n')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
