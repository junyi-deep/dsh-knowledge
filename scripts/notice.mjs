// Build in memory using the same targets as build-dsh.mjs and build.mjs.
// --check compares the generated license inventory without writing anything.
// --artifacts also confirms the current JavaScript is what we inspected.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const manifest = JSON.parse(read('package.json'))
assert(manifest.files.includes('NOTICE'), '发布包需要包含 NOTICE')
const records = new Map()
const scopes = ['插件', '原型', '运行依赖', '宿主提供']
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
function record(name, license, body, scope) {
  assert(['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause'].includes(license), name + ' 新增许可，发布前请审查')
  assert(/copyright/i.test(body) && body.length > 400, '缺少许可正文 ' + name)
  const prev = records.get(name)
  if (prev) {
    assert.equal(prev.license, license)
    assert.equal(prev.body, body)
    prev.scopes.add(scope)
  } else records.set(name, { name, license, body, scopes: new Set([scope]) })
}
function addPackage(dir, scope) {
  const { name, version, license } = JSON.parse(read(join(dir, 'package.json')))
  const files = readdirSync(dir)
    .filter((n) => /^(licen[sc]e(?:-MIT)?|notice|copying)(\.(md|txt))?$/i.test(n))
    .sort()
  // The saxes 6.0.0 tarball omits the license file. Preserve the full
  // attribution, including sax, from its exact upstream release tag.
  // https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE
  if (!files.length && name === 'saxes' && version === '6.0.0') {
    record(name + '@' + version, license, read('scripts/licenses/saxes-6.0.0.txt').trimEnd(), scope)
    return
  }
  assert(files.length > 0, '缺少许可文件 ' + name)
  const body = files
    .map((f) =>
      read(join(dir, f))
        .replace(/^[ \t]+$/gm, '')
        .trimEnd(),
    )
    .join('\n\n')
  if (name === 'lucide-react') {
    assert(body.includes('Cole Bemis') && body.includes('Feather') && body.includes('Lucide Icons'))
  }
  record(name + '@' + version, license, body, scope)
}
for (const [scope, artifact, options] of [
  [
    '插件',
    'lib/client.js',
    {
      entryPoints: ['src/client/index.tsx'],
      format: 'cjs',
      // Keep whitespace in bundled grammar strings escaped across Windows checkouts.
      supported: { 'template-literal': false },
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
    },
  ],
  ['原型', 'prototype/index.html', { entryPoints: ['src/main.tsx'], format: 'iife' }],
]) {
  const result = await build({
    ...options,
    platform: 'browser',
    write: false,
    bundle: true,
    target: 'es2022',
    minify: true,
    legalComments: 'inline',
    metafile: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  if (process.argv.includes('--artifacts')) {
    const code = result.outputFiles[0].text
    const expected = scope === '插件' ? code : code.replace(/<\/script/gi, '<\\/script')
    assert(read(artifact).includes(expected), artifact + ' 和本次内存构建内容不一致，请先重建')
  }
  const dirs = new Set()
  for (const output of Object.values(result.metafile.outputs)) {
    for (const [file, info] of Object.entries(output.inputs)) {
      if (!info.bytesInOutput || !file.includes('node_modules/')) continue
      const dir = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
      assert(dir, '无法识别依赖 ' + file)
      dirs.add(dir)
    }
  }
  for (const dir of dirs) addPackage(dir, scope)
  addPackage('node_modules/tailwindcss', scope)
  record('yi-ui', 'MIT', read('src/LICENSE.yi-ui').trimEnd(), scope)
  record('shadcn/ui', 'MIT', read('src/components/ui/LICENSE').trimEnd(), scope)
}
for (const name of Object.keys(manifest.dependencies)) addPackage(join('node_modules', name), '运行依赖')
for (const name of Object.keys(manifest.peerDependencies)) addPackage(join('node_modules', name), '宿主提供')

const entries = [...records.values()].sort((a, b) => compare(a.name, b.name))
const bodies = [...new Set(entries.map((e) => e.body))]
const ref = (body) => '[' + String(bodies.indexOf(body) + 1).padStart(2, '0') + ']'
const header = [
  'DSH Knowledge · 第三方软件声明',
  '',
  '本项目自身的许可见 LICENSE。以下列出插件客户端与仓库内独立原型包含的第三方代码、',
  '样式和组件，以及单独安装的直接运行依赖与对等依赖。单独分发原型时请随附本文件。',
  '版本取自构建依赖。许可原文按相同文本合并，方括号中的编号对应后文。',
  '',
  '插件指 lib/client.js，原型指 prototype/index.html。二者均使用经适配的 yi-ui 样式和',
  'shadcn/ui 组件。Lucide 许可原文同时列出源自 Feather 的图标及其 MIT 许可。',
  'https://github.com/mozilla/pdf.js/blob/master/LICENSE',
  '插件包不包含 XERJ、向量模型、CodeGraph 运行包或 DSH 应用。独立组件的来源及许可见 https://github.com/junyi-deep/dsh-knowledge/blob/main/docs/components.md',
  '',
  ...entries.map(
    (e) =>
      ref(e.body) +
      ' ' +
      e.name +
      ' · ' +
      e.license +
      ' · ' +
      scopes.filter((scope) => e.scopes.has(scope)).join('、'),
  ),
].join('\n')
const text =
  header +
  '\n\n' +
  bodies
    .map((body) =>
      [
        '--------------------------------------------------------------------------',
        ref(body) +
          ' ' +
          entries
            .filter((e) => e.body === body)
            .map((e) => e.name)
            .join(', '),
        '',
        body,
      ].join('\n'),
    )
    .join('\n\n') +
  '\n'
if (process.argv.includes('--check')) {
  if (read('NOTICE') !== text) throw new Error('第三方声明与依赖不一致，请运行 node scripts/notice.mjs')
} else writeFileSync('NOTICE', text)
console.log('NOTICE', entries.length, '个组件，', bodies.length, '份许可文本')
