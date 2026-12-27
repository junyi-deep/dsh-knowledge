import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import postcss from 'postcss'

mkdirSync('.cache', { recursive: true })
await build({
  entryPoints: ['src/core/worker.ts', 'src/core/service.ts'],
  outdir: 'lib/host',
  bundle: true,
  outExtension: { '.js': '.mjs' },
  format: 'esm',
  platform: 'node',
  target: 'node24',
  packages: 'external',
  legalComments: 'inline',
})
const css = execFileSync('node_modules/.bin/tailwindcss', ['-i', 'src/style.css', '--minify'], {
  encoding: 'utf8',
})
const sheet = postcss.parse(
  [
    css,
    ...[
      'src/client/knowledge.css',
      'src/client/sync.css',
      'src/client/grants.css',
      'src/client/publish.css',
      'src/client/reading.css',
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
