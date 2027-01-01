// Synthetic DSHKB1 import via the public panel. Extra documents share the last body.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const list = (n, item) => Array.from({ length: n }, (_, i) => item(i))
const label = (i) => String(i).padStart(6, '0')
const digest = (data) => createHash('sha256').update(data).digest()
// History reconnects the first active sources. Keep all schedules on
// disconnected sources so a reconnect cannot trigger a scheduled run.
export function scaleMetadata(dir, active = 0) {
  const sources = list(Math.max(2000, active + 100), (i) => ({
    id: randomUUID(),
    enabled: i < active ? 1 : 0,
    config: { kind: 'local', name: '来源' + label(i), location: join(dir, label(i)) },
  }))
  for (const source of sources.slice(0, active)) mkdirSync(source.config.location)
  const schedules = list(10000, (i) => ({
    sourceId: sources[active + (i % (sources.length - active))].id,
    name: '任务' + label(i),
    enabled: 0,
    rule: { kind: 'interval' },
  }))
  const tags = list(20000, (i) => ({ id: randomUUID(), label: '标记' + label(i), pin: 0 }))
  return { tags, sources, schedules }
}

export function writeSample(
  dir,
  { name, blobs, count = blobs.length, tags = [], sources = [], schedules = [] },
) {
  const files = blobs.map((b) => ({ hash: digest(b).toString('hex'), size: b.length }))
  const documents = list(count, (i) => ({
    id: randomUUID(),
    sourceId: 'manual',
    title: '资料' + label(i),
    location: '',
    url: '',
    summary: null,
    review: 0,
    archived: 0,
    expires: 0,
    replacement: '',
    expired: false,
    excluded: false,
    key: '',
    fingerprint: '',
    remote: '',
    content: { kind: 'body', ...files[Math.min(i, files.length - 1)] },
  }))
  const marks = tags.map(({ id }, i) => ({ item: documents[i].id, tag: id, origin: 'user' }))
  const library = {
    id: randomUUID(),
    name,
    rules: '',
    budget: 6000,
    localIndex: false,
    sources,
    schedules,
    media: [],
    paused: [],
    daily: null,
    legacy: [],
    pausedMedia: [],
    tags,
    aliases: [],
    marks,
    decisions: [],
    documents,
  }
  const json = Buffer.from(JSON.stringify({ version: 1, libraries: [library], files }))
  const prefix = Buffer.alloc(44)
  prefix.write('DSHKB1\r\n')
  prefix.writeUInt32BE(json.length, 8)
  digest(json).copy(prefix, 12)
  const path = join(dir, 'sample.dshkb')
  writeFileSync(path, Buffer.concat([prefix, json, ...blobs]))
  console.log('Manifest bytes', json.length)
  return path
}

export async function importSample({ click, button, field }, path, name) {
  const began = performance.now()
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  console.log('First ready', performance.now() - began)
  await click('新建知识库')
  await field('新建知识库').fill('接收站')
  await click('创建')
  await click('知识库设置')
  await click('查看数据管理')
  await click('导入知识库')
  await field('迁移文件路径').fill(path)
  await click('检查迁移文件')
  const start = performance.now()
  await button('确认导入').click({ timeout: 30000 })
  const checked = performance.now()
  console.log('Checked', checked - start)
  await button('打开导入的知识库 ' + name).click({ timeout: 900000 })
  const installed = performance.now()
  console.log('Installed', installed - checked)
  return installed
}
