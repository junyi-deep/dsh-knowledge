import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'

let ledger
export const receipts = () => (!existsSync(ledger) ? [] : readFileSync(ledger, 'utf8').trim().split('\n'))
function synthetic(ctx) {
  const provider = 'synthetic-vision'
  const model = { provider, id: 'diagram', name: 'Diagram', inputModalities: ['text', 'image'] }
  ctx.llm.registerAdapter([provider], {
    providerInfo: (id) => ({ id, name: 'Synthetic' }),
    providerRetryPolicy: () => undefined,
    listModels: async () => [model],
    resolveModel: async () => model,
    async prepareCall() {
      return { model, stream: (options) => this.stream(options) }
    },
    async *stream({ messages, signal }) {
      const picture = messages[0].content.find((p) => p.type === 'image')
      if (!picture) throw Error('Missing image')
      const { data } = await ctx.attachments.readImage(picture.attachment, signal)
      const fs = await import('node:fs')
      const key = (await import('node:crypto')).createHash('sha256').update(data).digest('hex')
      const first = !fs.existsSync(ledger)
      fs.appendFileSync(ledger, key + '\n')
      if (first) throw Error('Lost response after billing')
      const text = JSON.stringify({ text: 'CRATER 579', description: '测试图' })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
}
export function installProvider(fixture, index) {
  if (index) return
  const name = 'dsh-synthetic-vision'
  const dir = join(fixture.root, name)
  ledger = join(fixture.cwd, 'synthetic-image-billing.txt')
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name,
      version: '0.0.1',
      type: 'module',
      exports: './index.mjs',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
  )
  writeFileSync(
    join(dir, 'index.mjs'),
    'const ledger=' +
      JSON.stringify(ledger) +
      ';export const name=' +
      JSON.stringify(name) +
      ';export const inject=["llm","attachments"];export const apply=' +
      synthetic.toString(),
  )
  writeFileSync(
    join(dir, 'cordis.patch.yml'),
    '- insert:\n    - id: ' + name + '\n      name: ' + name + '\n',
  )
  const archive = execFileSync('npm', ['pack', '--silent', '--ignore-scripts'], {
    cwd: dir,
    shell: process.platform === 'win32',
    encoding: 'utf8',
  }).trim()
  fixture.run(['plugin', '--profile', 'web', 'add', join(dir, archive)], { timeout: 240000 })
}
export function image(name, color) {
  const canvas = createCanvas(640, 320),
    ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 640, 320)
  return { name, mimeType: 'image/png', buffer: canvas.toBuffer('image/png') }
}
