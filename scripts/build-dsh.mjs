import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

await mkdir('lib/host', { recursive: true })
await build({
  entryPoints: ['src/host/index.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: 'lib/host/index.js',
  target: 'node24',
  packages: 'external',
  legalComments: 'inline',
})
const { outputFiles } = await build({
  entryPoints: ['src/client/index.tsx'],
  bundle: true,
  format: 'cjs',
  // Keep whitespace in bundled grammar strings escaped across Windows checkouts.
  supported: { 'template-literal': false },
  jsx: 'automatic',
  target: 'es2022',
  write: false,
  minify: true,
  legalComments: 'inline',
  platform: 'browser',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
})
const css = await readFile('.cache/knowledge.css', 'utf8')
await writeFile(
  'lib/client.js',
  `window.__ModuleLoader__.load({
  id: "dsh-knowledge",
  factory(require) {
    const module = {exports:{}};
    ${outputFiles[0].text}
    return module.exports;
  },
  meta: () => ({stylesheets: {"knowledge.css": {text: () => ${JSON.stringify(css)}}}}),
});
`,
)
