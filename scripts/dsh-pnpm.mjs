// Keep the decision local to this DSH invocation. Never patch Desktop's copy
// of pnpm or change versions for the user's other projects.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

export function pnpmForDSH(base = join(homedir(), 'Library/Application Support/dsh-tauri/dependencies')) {
  if (process.env.DSH_TEST_PNPM) return realpathSync(process.env.DSH_TEST_PNPM)
  const bundled = join(base, 'pnpm/bin/pnpm.mjs')
  const version = JSON.parse(readFileSync(join(base, 'pnpm/package.json'), 'utf8')).version
  if (version !== '11.7.0') return bundled
  // A second add can hang after writing the new package in 11.7.0 (#13617).
  // Probe outside the project so packageManager cannot transparently change
  // the version between the check and the real profile installation.
  for (const file of [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'pnpm'),
    '/opt/homebrew/bin/pnpm',
    '/usr/local/bin/pnpm',
  ]) {
    if (!file || !existsSync(file) || !/(?:^|\/)pnpm(?:\.c?js|\.mjs)?$/.test(file)) continue
    try {
      const binary = realpathSync(file)
      const actual = execFileSync(binary, ['--version'], {
        cwd: '/',
        encoding: 'utf8',
        timeout: 8000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (actual === '10.32.1' || /^12\.(?:[6-9]|\d{2,})\.[0-9]+$/.test(actual)) return binary
    } catch {}
  }
  throw Error(
    '此 DSH 的 pnpm 11.7.0 可能在升级后挂起，请用 DSH_TEST_PNPM 指定 pnpm 10.32.1 或 12.6.0 可执行文件。',
  )
}
