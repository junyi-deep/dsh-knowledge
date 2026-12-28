import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Run the CLI with the current Node binary. Windows cannot exec a POSIX .bin shim.
export function compileCSS() {
  const pkg = import.meta.resolve('@tailwindcss/cli/package.json')
  const { bin } = JSON.parse(readFileSync(new URL(pkg), 'utf8'))
  const cli = fileURLToPath(new URL(bin.tailwindcss, pkg))
  return execFileSync(process.execPath, [cli, '-i', 'src/style.css', '--minify'], { encoding: 'utf8' })
}
