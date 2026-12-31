// Prepare a read-only cache, or stage (never publish) a reviewed GitHub Release.
// Use Node 24+ and an Info-ZIP build host. No downloaded executable is run.
import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  lstatSync,
  copyFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import {
  distribution,
  graphRelease,
  manifest,
  modelRevision,
  platform,
  platforms,
  xerjRelease,
} from '../src/search/manifest.ts'

const [, , mode, output, reviewDir] = process.argv
assert(
  mode === 'manifest' || (output && (mode === 'cache' || (mode === 'stage' && reviewDir))),
  'node scripts/dsh-components.mjs manifest | cache <path> | stage <new-path> <review-dir>',
)
const dir = resolve(output || '.')
const release = mode === 'stage'
if (release) assert(!existsSync(dir), 'Use a new, empty output directory')
const targets = mode === 'cache' ? [platform] : platforms
const manifests = Object.fromEntries(targets.map((key) => [key, manifest(key)]))
const records = { distribution, graphRelease, xerjRelease, modelRevision, targets: manifests }
const descriptor = JSON.stringify(records, null, 2) + '\n'
const digest = (data) => createHash('sha256').update(data).digest('hex')
if (mode === 'manifest') {
  process.stdout.write(descriptor)
  process.exitCode = 0
} else {
  if (release) {
    const review = JSON.parse(readFileSync(join(reviewDir, 'review.json'), 'utf8'))
    const notice = readFileSync(join(reviewDir, 'NOTICE.txt'), 'utf8')
    assert.equal(review.manifest, digest(descriptor), 'Review does not cover this manifest')
    assert.equal(review.notice, digest(notice), 'Notice has changed')
    for (const name of ['xerj', 'all-MiniLM-L6-v2', 'codegraph', 'node', 'third-party']) {
      assert(review.redistribution?.[name] === true, 'Review required for ' + name)
      assert(notice.toLowerCase().includes(name.toLowerCase()), 'Missing notice for ' + name)
    }
    assert(notice.length > 2000 && /copyright/i.test(notice), 'Include complete license texts')
    mkdirSync(dir, { recursive: true })
    copyFileSync(join(reviewDir, 'NOTICE.txt'), join(dir, 'NOTICE.txt'))
    writeFileSync(join(dir, 'manifest.json'), descriptor)
  } else mkdirSync(dir, { recursive: true })
  async function checksum(file) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    return hash.digest('hex')
  }
  const sums = new Map()
  for (const [key, parts] of Object.entries(manifests)) {
    assert(parts, 'Unsupported platform ' + key)
    const names = []
    for (const { name, bytes, digest, upstream } of [parts.engine, ...parts.model, parts.graph]) {
      names.push(name)
      if (sums.has(name)) continue
      const file = join(dir, name)
      const temp = file + '.partial'
      if (!existsSync(file)) {
        assert(!existsSync(temp), 'Check unfinished file ' + temp)
        try {
          const res = await fetch(upstream, { signal: AbortSignal.timeout(600000) })
          assert(res.ok && res.url.startsWith('https://'), 'Cannot download ' + name)
          let n = 0
          async function* checked() {
            for await (const block of res.body) {
              n += block.length
              assert(n <= bytes)
              yield block
            }
          }
          await pipeline(checked(), createWriteStream(temp, { flags: 'wx', flush: true }))
          assert.equal(n, bytes)
          assert.equal(await checksum(temp), digest, name)
          renameSync(temp, file)
        } finally {
          rmSync(temp, { force: true })
        }
      }
      assert(lstatSync(file).isFile())
      assert.equal(await checksum(file), digest, name)
      sums.set(name, digest)
    }
    if (release) {
      const name = distribution + '-' + key + '.zip'
      execFileSync('zip', ['-q', '-0', name, ...names, 'manifest.json', 'NOTICE.txt'], { cwd: dir })
      sums.set(name, await checksum(join(dir, name)))
    }
  }
  if (release) {
    for (const file of ['manifest.json', 'NOTICE.txt']) sums.set(file, await checksum(join(dir, file)))
    writeFileSync(join(dir, 'SHA256SUMS'), [...sums].map(([file, sum]) => sum + '  ' + file + '\n').join(''))
  }
  console.log(dir)
}
