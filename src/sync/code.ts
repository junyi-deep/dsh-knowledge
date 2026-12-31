import { parserFor } from './formats.ts'
import { basename, extname } from 'node:path'
import type { Snapshot } from './types.ts'

// Only known source types. Manifests, build scripts and arbitrary XML/JSON
// are never passed through to the graph tool as project configuration.
const languages = new Map<string, string>()
for (const [name, suffixes] of Object.entries({
  TypeScript: 'ts tsx cts mts',
  JavaScript: 'js jsx mjs cjs',
  Vue: 'vue',
  Svelte: 'svelte',
  Python: 'py pyi pyw',
  Go: 'go',
  Java: 'java',
  Kotlin: 'kt kts',
  Scala: 'scala sc',
  Rust: 'rs',
  Swift: 'swift',
  C: 'c h',
  'C++': 'cpp cc cxx hpp hxx hh',
  'C#': 'cs',
  'Objective-C': 'm mm',
  Dart: 'dart',
  Ruby: 'rb',
  PHP: 'php',
  Lua: 'lua',
  Zig: 'zig',
  Elixir: 'ex exs',
  Erlang: 'erl hrl',
  Haskell: 'hs',
  Clojure: 'clj cljs',
  Perl: 'pl pm',
  Shell: 'sh bash zsh fish',
  PowerShell: 'ps1 psm1',
  R: 'r',
  Julia: 'jl',
  Solidity: 'sol',
  SQL: 'sql',
  Groovy: 'groovy',
  Protobuf: 'proto',
  GraphQL: 'graphql gql',
  CSS: 'css scss less sass',
}))
  for (const ext of suffixes.split(' ')) languages.set(ext, name)

export function language(file: string) {
  const name = basename(file)
  if (/Mapper\.xml$/i.test(name)) return 'Mapper XML'
  return languages.get(extname(name).slice(1).toLowerCase())
}
export function excludedPath(key: string) {
  if (/[\p{Cc}\\]|(?:^|\/)\.{1,2}(?:\/|$)/u.test(key)) return '不安全的文件路径'
  if (
    /(?:^|\/)(?:node_modules|vendor|dist|build|target|coverage|out|__pycache__|venv|Pods|bower_components|site-packages|__pypackages__|[^/]+\.egg-info|obj|bin|Debug|Release|DerivedData|CMakeFiles|cmake-build-[^/]+|zig-out|zig-cache|_build|deps|generated-sources|generated-test-sources|__generated__|storybook-static|web_modules|htmlcov|dist-newstyle|bazel-[^/]+)(?:\/|$)/i.test(
      key,
    ) ||
    /\.(?:min|bundle|generated|gen)\.[a-z0-9]+$/i.test(key)
  )
    return '依赖、构建或生成文件'
  if (
    /(?:^|[._/-])(?:secrets?|credentials?|private[_-]?key|passwords?|keystore|api[_-]?keys?|\.?env)(?:[._/-]|$)/i.test(
      key,
    )
  )
    return '敏感文件或目录'
}
export const omittedCode = '未纳入源码，请编辑来源并确认'
export function contentCounts(snapshot: Snapshot) {
  let code = 0,
    images = 0
  const languages: Record<string, number> = {},
    samples: string[] = []
  for (const { key } of snapshot.rows) {
    if (parserFor(extname(key).slice(1))?.kind === 'image') images++
    const name = language(key)
    if (!name) continue
    code++
    languages[name] = (languages[name] || 0) + 1
    if (samples.length < 5) samples.push(key)
  }
  const detectedCode = code + (snapshot.skippedItems?.filter((r) => r.reason === omittedCode).length || 0)
  return {
    documents: snapshot.rows.length - code - images,
    images,
    code,
    skipped: snapshot.skipped,
    languages,
    samples,
    hasCode: detectedCode > 0,
    detectedCode,
  }
}
