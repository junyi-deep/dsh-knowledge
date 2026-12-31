import './register-parsers.mjs'
import { build } from 'esbuild'
import { compileCSS } from './compile-css.mjs'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import postcss from 'postcss'

mkdirSync('.cache', { recursive: true })
await build({
  entryPoints: {
    worker: 'src/core/worker.ts',
    service: 'src/core/service.ts',
    'word-worker': 'src/sync/word-worker.mjs',
    'parser-worker': 'src/sync/parser-worker.ts',
  },
  outdir: 'lib/host',
  bundle: true,
  outExtension: { '.js': '.mjs' },
  format: 'esm',
  platform: 'node',
  target: 'node24',
  packages: 'external',
  legalComments: 'inline',
})
const css = compileCSS()
const sheet = postcss.parse(
  [
    css,
    ...[
      'src/client/knowledge.css',
      'src/client/sync.css',
      'src/client/grants.css',
      'src/client/tags.css',
      'src/client/reading.css',
      'src/client/processing.css',
      'src/client/relations.css',
    ]
      .filter(existsSync)
      .map((p) => readFileSync(p, 'utf8')),
  ].join('\n'),
)
sheet.walkRules((rule) => {
  if (rule.parent.type === 'atrule' && rule.parent.name.endsWith('keyframes')) return
  rule.selectors = rule.selectors.map((sel) => {
    if (sel.startsWith('&')) return sel
    if (/^(html|:root|:host|body)\b/.test(sel)) return sel.replace(/^(html|:root|:host|body)\b/, '.dsk-root')
    return '.dsk-root ' + sel
  })
})
sheet.walkAtRules('layer', (rule) => {
  rule.params = rule.params
    .split(',')
    .map((n) => 'dsk-' + n.trim())
    .join(',')
})
writeFileSync('.cache/knowledge.css', sheet.toString())
