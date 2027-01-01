// Run either the macOS Desktop core or the official npm DSH distribution.
// The generated Desktop shim resets DSH_HOME and cannot isolate a test.
import { spawn, execFileSync } from 'node:child_process'
import { pnpmForDSH } from './dsh-pnpm.mjs'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve, basename } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'

const knowledge = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

export function isolated(
  sandbox,
  { corePath = process.env.DSH_TEST_CORE, expectedVersion = process.env.DSH_TEST_VERSION } = {},
) {
  const windows = process.platform === 'win32'
  const prefix = windows ? realpathSync(tmpdir()) : '/tmp'
  const npm = process.env.DSH_TEST_NPM
  const base = join(homedir(), 'Library/Application Support/dsh-tauri/dependencies')
  const executable = npm
    ? process.execPath
    : process.env.DSH_TEST_RUNTIME ||
      '/Applications/DSH Tauri.app/Contents/Resources/runtime/darwin-arm64/DSH Tauri.app/Contents/MacOS/DSH Tauri'
  const core = realpathSync(npm || corePath || join(base, 'dsh/core.asar'))
  const root = sandbox ? realpathSync(sandbox) : mkdtempSync(join(prefix, 'dsh-knowledge-'))
  assert.equal(dirname(realpathSync(root)), realpathSync(prefix))
  assert.match(basename(root), /^dsh-knowledge-[a-zA-Z0-9]{6}$/)
  if (!windows) assert.equal(lstatSync(root).uid, process.getuid())
  if (sandbox) {
    const marker = npm ? 'workspace.yml' : 'bin/asar-native.cjs'
    assert.ok(lstatSync(join(root, marker)).isFile(), 'Not a DSH Knowledge fixture')
  }
  const cli = join(core, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  const home = join(root, 'home')
  const state = join(home, '.dsh')
  const profile = join(state, 'profiles/web')
  const bin = join(root, 'bin')
  const cwd = join(root, '工作区 workspace')
  const tmp = join(root, 'tmp')
  const workspacePatch = join(root, 'workspace.yml')
  for (const dir of [home, state, bin, cwd, tmp]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    assert.equal(realpathSync(dir), join(realpathSync(root), dir.slice(root.length)))
  }
  if (!sandbox) {
    const hook = join(homedir(), '.local/bin/asar-native.cjs')
    // Desktop volume wrappers identify their fixtures using this file.
    // An npm host never loads the Desktop hook.
    if (!npm || (process.env.DSH_TEST_WRAPPER && existsSync(hook)))
      copyFileSync(hook, join(bin, 'asar-native.cjs'))
    if (!windows) {
      const pnpm = npm ? join(core, 'node_modules/pnpm/bin/pnpm.cjs') : pnpmForDSH(base)
      symlinkSync(realpathSync(pnpm), join(bin, 'pnpm'))
      symlinkSync(executable, join(bin, 'node'))
    }
    // The macOS controller otherwise asks AppleScript for the signed-in user's
    // Documents folder, regardless of HOME or the harness working directory.
    writeFileSync(
      workspacePatch,
      '- id: workspace-controller\n  config:\n    documentsDirectory: ' + JSON.stringify(cwd) + '\n',
      { mode: 0o600, flag: 'wx' },
    )
  }
  assert.ok(existsSync(workspacePatch), 'Recreate this fixture with --new before running DSH')
  const env = {
    PATH: [bin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    LANG: 'en_US.UTF-8',
    HOME: home,
    DSH_HOME: state,
    TMPDIR: tmp,
    DSH_TELEMETRY_DISABLED: '1',
    ELECTRON_RUN_AS_NODE: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local/share'),
    npm_config_userconfig: join(home, '.npmrc'),
  }
  if (windows) {
    const { SystemRoot, ComSpec, PATHEXT, ProgramFiles } = process.env
    Object.assign(env, {
      SystemRoot,
      ComSpec,
      PATHEXT,
      ProgramFiles,
      USERPROFILE: home,
      TEMP: tmp,
      TMP: tmp,
      LOCALAPPDATA: join(home, 'AppData/Local'),
      APPDATA: join(home, 'AppData/Roaming'),
      PATH: [
        join(core, 'node_modules/.bin'),
        dirname(executable),
        join(ProgramFiles, 'Git/cmd'),
        SystemRoot,
        join(SystemRoot, 'System32'),
        join(SystemRoot, 'System32/WindowsPowerShell/v1.0'),
      ].join(';'),
    })
  }
  if (process.env.DSH_TEST_BASE_URL) {
    const endpoint = new URL(process.env.DSH_TEST_BASE_URL)
    assert.equal(endpoint.hostname, '127.0.0.1')
    assert.equal(endpoint.protocol, 'http:')
    env.DEEPSEEK_BASE_URL = endpoint.origin
    env.DEEPSEEK_API_KEY = 'synthetic-test'
  }
  const pre = [...(npm ? [] : ['--require', join(bin, 'asar-native.cjs')]), '--use-system-ca', cli]
  const command = (args) =>
    args.includes('--profile') && args[0] !== 'plugin' && !args.includes('--dump-default-config')
      ? [...pre, '--patch', workspacePatch, ...args]
      : [...pre, ...args]
  const run = (args, options = {}) =>
    execFileSync(executable, command(args), { encoding: 'utf8', cwd, env, maxBuffer: 64 << 20, ...options })
  const version = run(['--version']).trim()
  if (expectedVersion) assert.equal(version, expectedVersion)
  assert.equal(evaluatePluginCompatibility(knowledge, {}, version), undefined, 'Incompatible DSH ' + version)
  if (!sandbox) run(['--profile', 'web', '--dump-default-config'])
  const manifest = join(profile, 'package.json')
  assert.equal(realpathSync(manifest), join(realpathSync(root), 'home/.dsh/profiles/web/package.json'))
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).name, 'dsh-profile-web')
  // An opt-in host sandbox can wrap each launch after plugin installation.
  const launchPrefix = []
  return {
    root,
    state,
    profile,
    env,
    cwd,
    version,
    run,
    launchPrefix,
    start: (args, options = {}) => {
      const [program, ...argv] = [...launchPrefix, executable, ...command(args)]
      return spawn(program, argv, { cwd, env, stdio: 'inherit', ...options })
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [directory, ...args] = process.argv.slice(2)
  const fixture = isolated(directory === '--new' ? undefined : directory)
  console.log(JSON.stringify({ root: fixture.root, profile: fixture.profile, version: fixture.version }))
  if (args.length) {
    const p = fixture.start(args)
    const stop = () => p.kill('SIGTERM')
    process.on('SIGTERM', stop)
    process.on('SIGINT', stop)
    p.on('exit', (code) => {
      process.exitCode = code ?? 1
    })
  }
}
