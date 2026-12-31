import { existsSync, lstatSync, watch, type FSWatcher, renameSync, rmSync, mkdtempSync, chmodSync } from 'node:fs'
import { copyFile, cp } from 'node:fs/promises'
import { dirname, join, isAbsolute } from 'node:path'
import { assets, platform, type Asset } from './manifest.ts'
import { environment } from '../shared/tool-paths.ts'
import { ManagedXerj, privateDir, tar, hash, unpackEngine, externalXerj, executable } from './managed.ts'
import { CodeGraphTool, validGraph, unpackGraph, externalBundle } from './codegraph-tool.ts'
import { IndexError } from './xerj.ts'
import { syncDirectory } from '../core/paths.ts'

function configured(name: string) {
  const path = environment(name)
  return path && isAbsolute(path) ? path : undefined
}
async function verified(file: string | undefined, digest: string, signal: AbortSignal) {
  try {
    if (file && (await hash(file, signal)) === digest) return file
  } catch {
    signal.throwIfAborted()
  }
}

// Run both probes before switching either component. A failed check or
// rename cannot replace a working installation with an untested one.
function activate(updates: [string, string][]) {
  const rollback: (() => void)[] = []
  try {
    for (const [stage, path] of updates) {
      const old = path + '.previous'
      const prev = existsSync(path)
      if (prev) renameSync(path, old)
      rollback.push(() => {
        if (existsSync(path)) renameSync(path, stage)
        if (prev) renameSync(old, path)
      })
      renameSync(stage, path)
      syncDirectory(dirname(path))
    }
  } catch (err) {
    for (const undo of rollback.reverse()) undo()
    throw err
  }
  for (const [, path] of updates) rmSync(path + '.previous', { force: true, recursive: true })
}

export class Components {
  readonly managed: ManagedXerj
  readonly tool: CodeGraphTool
  readonly root: string
  phase = ''
  missing: Asset[] = []
  constructor(home: string) {
    this.managed = new ManagedXerj(home)
    this.tool = new CodeGraphTool(home, this.managed.network)
    this.root = join(home, 'components')
  }
  private watchers:FSWatcher[]=[]
  private stamp=''
  private fingerprint(){
    const engine=this.managed.assets
    const graph=this.tool.assets
    const files=[join(engine,executable),...(assets?.model||[]).map(m=>join(engine,'model',m.name)),
      ...[process.platform==='win32'?'node.exe':'node','lib/package.json','lib/dist/bin/codegraph.js','lib/kernel/codegraph-kernel.node'].map(p=>join(graph,p))]
    try{
      return files.map(file=>{
        const st=lstatSync(file,{bigint:true})
        if(!st.isFile())throw Error()
        return st.ino+'/'+st.ctimeNs
      }).join(',')
    }catch{return ''}
  }
  valid(){
    return !!this.stamp&&this.stamp===this.fingerprint()
  }
  unwatch(){
    this.stamp=''
    for(const watcher of this.watchers)watcher.close()
    this.watchers=[]
  }
  observe(changed:()=>void){
    this.unwatch()
    this.stamp=this.fingerprint()
    if(!this.stamp)throw new IndexError('本机组件已变化，请重新检测。')
    for(const dir of [this.managed.assets,this.tool.assets]){
      try{
        const watcher=watch(dir,{persistent:false,recursive:true},changed)
        watcher.on('error',changed)
        this.watchers.push(watcher)
      }catch{ /* Keep checking file stamps on requests and the timer. */ }
    }
  }
  async prepare(signal: AbortSignal) {
    if (!assets || !existsSync(tar)) throw new IndexError('当前平台缺少组件包或系统 tar 工具 · ' + platform)
    const { engine, graph, model } = assets
    const engineDir = this.managed.assets
    const graphDir = this.tool.assets
    privateDir(this.root)
    for (const path of [engineDir, graphDir]) {
      privateDir(dirname(path))
      if (!existsSync(path) && existsSync(path + '.previous')) renameSync(path + '.previous', path)
    }
    this.phase = '检查本机组件'
    const installedBin = join(engineDir, executable)
    const binary =
      (await verified(installedBin, engine.installed, signal)) ||
      (await verified(configured('XERJ_BIN') || externalXerj(), engine.installed, signal))
    const currentGraph = await validGraph(graphDir, signal)
    const existing = currentGraph ? graphDir : externalBundle()?.dir
    const graphSource =
      currentGraph || (existing && (await validGraph(existing, signal))) ? existing : undefined
    const sources = new Map<Asset, string>()
    const cache = configured('DSH_KNOWLEDGE_COMPONENTS')
    const models = configured('XERJ_MODEL_DIR')
    const missing: Asset[] = []
    for (const item of [engine, ...model, graph]) {
      if ((item === engine && binary) || (item === graph && graphSource)) continue
      const isModel = item !== engine && item !== graph
      const paths = [
        isModel && join(engineDir, 'model', item.name),
        isModel && models && join(models, item.name),
        cache && join(cache, item.name),
      ]
      for (const file of paths) {
        if (file && (await verified(file, item.digest, signal))) {
          sources.set(item, file)
          break
        }
      }
      if (!sources.has(item)) missing.push(item)
    }
    this.missing = missing
    if (missing.length) return false
    const dir = mkdtempSync(join(this.root, '.stage-'))
    try {
      let search = engineDir
      let code = graphDir
      const updates: [string, string][] = []
      if (
        binary !== installedBin ||
        model.some((item) => sources.get(item) !== join(engineDir, 'model', item.name))
      ) {
        this.phase = '安装 XERJ 和语义模型'
        search = join(dir, 'engine')
        privateDir(search)
        const bin = join(search, executable)
        if (binary) await copyFile(binary, bin)
        else await unpackEngine(sources.get(engine)!, bin, signal)
        if (process.platform !== 'win32') chmodSync(bin, 0o700)
        privateDir(join(search, 'model'))
        for (const item of model) await copyFile(sources.get(item)!, join(search, 'model', item.name))
        updates.push([search, engineDir])
      }
      if (!currentGraph) {
        this.phase = '安装 CodeGraph'
        if (graphSource) {
          code = join(dir, 'code')
          await cp(graphSource, code, { recursive: true })
        } else {
          const file = join(dir, graph.name)
          await copyFile(sources.get(graph)!, file)
          if (!(await verified(file, graph.digest, signal))) throw new IndexError('CodeGraph 安装包校验失败')
          code = await unpackGraph(dir, file, signal)
        }
        if (!(await validGraph(code, signal))) throw new IndexError('CodeGraph 组件不完整')
        updates.push([code, graphDir])
      }
      this.phase = '验证 CodeGraph 运行环境'
      await this.tool.probe(code, dir, signal)
      this.phase = '验证 XERJ 和语义模型'
      await new ManagedXerj(dir, search).probe(signal)
      signal.throwIfAborted()
      activate(updates)
      return true
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  async close() {
    this.unwatch()
    await Promise.allSettled([this.managed.close(), this.tool.close()])
  }
}
