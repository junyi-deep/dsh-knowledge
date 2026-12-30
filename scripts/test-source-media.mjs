import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { createCanvas } from '@napi-rs/canvas'
import { createKnowledge } from '../lib/host/service.mjs'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-source-media-')))
const folder = join(root, 'repo')
function file(name, data = 'hello') {
  const path = join(folder, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}
const k = await createKnowledge({
  dir: join(root, 'profile'),
  profile: 'test',
  resolveCredential: async () => undefined,
})
try {
  const { id: libraryId } = await k.call('library.create', { name: '来源图片' })
  const call = (op, i = {}) => k.call(op, { libraryId, requestId: crypto.randomUUID(), ...i })
  const canvas = createCanvas(800, 260)
  const c = canvas.getContext('2d')
  c.fillStyle = 'white'
  c.fillRect(0, 0, 800, 260)
  c.fillStyle = 'black'
  c.font = '52px Arial'
  c.fillText('Source 62734', 40, 130)
  file('docs/sample.jpg', canvas.toBuffer('image/png'))
  file('docs/readme.md')
  file('docs/source.ts')
  file('docs/drafts/skip.md')
  file('docs/skip.md')
  file('docs/excluded.ts')
  file('.gitignore', '*.md\n')
  file('docs/.gitignore', '!readme.md\nexcluded.ts\n')
  for (const dir of [
    'Node_Modules',
    'bin',
    'obj',
    'cmake-build-debug',
    'app.egg-info',
    '_build',
    'DerivedData',
    'site-packages',
    'target',
    'dist',
    'vendor',
    '__pycache__',
  ])
    file('docs/' + dir + '/generated.ts')
  const git = (...args) => execFileSync('git', args, { cwd: folder, windowsHide: true, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('add', '-f', '.')
  git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-m', 'template')
  const preview = (kind, content, gitignore = true) =>
    call('source.preview', {
      config: {
        name: kind,
        kind,
        location: folder,
        content,
        gitignore,
        exclude: 'docs/drafts/,drafts/',
        subdir: kind === 'git' ? 'docs' : '',
      },
    })
  for (const kind of ['local', 'git']) {
    const a = await preview(kind, 'auto')
    assert.deepEqual([a.content.documents, a.content.code, a.content.images], [1, 1, 1])
    assert.equal((await preview(kind, 'auto', false)).count, 5)
  }
  for (const [mode, n] of [
    ['documents', 1],
    ['images', 1],
    ['code', 1],
    ['docs', 2],
  ])
    assert.equal((await preview('local', mode)).count, n)
  const { token } = await preview('local', 'images')
  const { id } = await call('source.save', { token })
  const source = () => call('source.get', { id })
  assert.equal((await source()).config.content, 'images')
  async function run(retryErrors, sourceId = id) {
    const job = await call('run.start', { sourceId, retryErrors })
    for (let k = 0; k < 800; k++) {
      const r = await call('run.get', { id: job.id })
      if (r.status === 'success') return r
      assert(['running', 'queued'].includes(r.status), r.message)
      await wait(50)
    }
    throw Error('sync timed out')
  }
  const initial = await run(false)
  assert.equal(initial.diff.counts['待识别'], 1)
  assert.equal((await source()).errors, 0)
  assert.equal((await source()).waiting, 1)
  assert.equal((await call('run.files', { id: initial.id, kind: 'error' })).total, 0)
  const image = (await call('source.files', { id, status: 'waiting' })).items[0]
  assert(image.ocr)
  assert.equal((await run(false)).diff.unchangedErrors, 0)
  if ((await call('source.ocrStatus')).available) {
    const retry = await run(true)
    assert.equal(retry.diff.unchanged, 1)
    for (let k = 0; k < 600; k++) {
      const row = (await call('media.status', { sourceId: id })).items[0]
      if (row.state === 'done') break
      assert(['queued', 'running'].includes(row.state), row.message || row.state)
      await wait(100)
    }
    const doc = await call('item.get', { id: image.id })
    assert.equal(doc.status, 'available')
    assert.match(doc.text, /62734/)
    assert.equal((await source()).waiting, 0)
    assert.equal((await source()).errors, 0)
    assert.equal((await call('source.files', { id, status: 'available' })).total, 1)
  }
  const docs = await preview('git', 'documents')
  const saved = await call('source.save', { token: docs.token, confirmed: true })
  await run(false, saved.id)
  const entry = (await call('snapshot')).documents.find((d) => d.sourceId === saved.id)
  assert.equal(entry.sourceKind, 'git')
  assert.equal(entry.relativePath, 'docs/readme.md')
  assert.equal(entry.commit, git('rev-parse', 'HEAD').toString().trim())
  console.log('Local/Git filters, nested ignore, source preview, pending image and local OCR retry passed')
} finally {
  await k.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
