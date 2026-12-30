import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

// Unlike the Windows main thread, a Node worker treats environment keys
// as case sensitive. The desktop host may pass Path, PATH or path.
export function environment(name: string) {
  if (process.platform !== 'win32' || process.env[name] !== undefined) return process.env[name]
  const key = Object.keys(process.env).find((key) => key.toUpperCase() === name.toUpperCase())
  return key && process.env[key]
}

export function systemPaths() {
  return (environment('PATH') || '')
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"(.+)"$/, '$1'))
    .filter(isAbsolute)
}

export function toolPaths() {
  const paths = systemPaths()
  if (process.platform === 'win32') {
    const home = homedir()
    const local = environment('LOCALAPPDATA') || join(home, 'AppData', 'Local')
    paths.push(
      join(home, '.cargo', 'bin'),
      join(home, '.local', 'bin'),
      join(home, 'scoop', 'shims'),
      join(local, 'Microsoft', 'WinGet', 'Links'),
      join(environment('APPDATA') || join(home, 'AppData', 'Roaming'), 'npm'),
    )
  }
  return new Set(paths.filter(isAbsolute))
}
