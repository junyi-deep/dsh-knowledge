const sensitive =
  /^(?:\.|~|node_modules$|credentials?(?:\.|$)|secrets?(?:\.|$)|id_(?:rsa|dsa|ed25519|ecdsa)|.*(?:\.(?:bak|tmp|part|swp)(?:\.|$)|~$))/i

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
export function protectedName(name: string) {
  if (name.startsWith('.')) return '隐藏文件或目录'
  if (excludedPath(name)) return excludedPath(name)
  if (sensitive.test(name)) return '临时、依赖或敏感文件'
}
