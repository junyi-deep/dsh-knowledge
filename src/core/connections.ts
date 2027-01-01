import { rawScope, clientInfo, visibility } from './grants.ts'
import { z } from 'zod'
import { createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, chmodSync, unlinkSync, existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { type Row, hash, uid, required, fail } from './store.ts'
import type { Catalog } from './catalog.ts'
import { fileURLToPath } from 'node:url'

const requestSchema = z.strictObject({
  id: z.uuid(),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  op: z.enum(['knowledge_capabilities', 'knowledge_search', 'knowledge_read', 'knowledge_add']),
  input: z.record(z.string(), z.unknown()).default({}),
})
// Only export fixed codes to a client. Database errors and local paths stay private.
const errors = new Set([
  'STORAGE',
  'NOT_FOUND',
  'READ_CHAPTER',
  'READ_POSITION',
  'READ_CURSOR',
  'READ_SCOPE',
  'MCP_REPLAY',
  'MCP_TAG',
  'MCP_CHANGED',
  'INPUT',
])

export function connections(c: Catalog, home = c.s.dir) {
  const s = c.s
  const root = join(home, 'clients')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const address =
    process.platform === 'win32' ? '\\\\.\\pipe\\dsh-kb-' + hash(home).slice(0, 24) : join(root, 'agent.sock')
  let endpoint = address
  if (process.platform !== 'win32' && Buffer.byteLength(address) > 98) {
    const dir = join('/tmp', 'dsh-kb-' + hash(home).slice(0, 32))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const st = lstatSync(dir)
    if (!st.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o077)
      fail('无法安全创建本地连接目录')
    endpoint = join(dir, 'agent.sock')
  }
  function file(id: string) {
    return join(root, id + '.json')
  }
  const sockets = new Set<Socket>()
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    if (sockets.size >= 32) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.setTimeout(30000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let text = ''
    let handled = false
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      if (handled) return
      text += chunk
      if (text.length > 1_500_000) {
        text = ''
        socket.destroy()
      } else if (process.platform === 'win32' && text.endsWith('\n')) void handle()
    })
    // Windows named pipes cannot half-close the write side. Accept one
    // newline-terminated JSON frame there while retaining the Unix EOF protocol.
    socket.once('end', handle)
    async function handle() {
      if (socket.destroyed || handled) return
      handled = true
      try {
        const request = requestSchema.parse(JSON.parse(text))
        s.paths.require('root')
        const id = required(request.id)
        const row =
          s.one(
            'SELECT * FROM kb_clients WHERE id=? AND token=? AND expires IS NULL',
            id,
            hash(required(request.token)),
          ) || fail('连接已失效')
        const op = request.op
        if (Object.hasOwn(request.input, 'libraryId')) fail('连接只允许访问绑定的知识库')
        const args = { ...request.input, libraryId: row.libraryId }
        const grant = c.grants({ clientId: id })[0]
        if (!grant) fail('此连接未获授权')
        const result =
          op === 'knowledge_capabilities'
            ? { access: grant.access, allowedTags: grant.allowedTags }
            : await c.agent(op, args, { clientId: id }, AbortSignal.timeout(25000))
        const library = { id: row.libraryId, name: s.lib(row.libraryId).name }
        if (op !== 'knowledge_capabilities') {
          s.run(
            `INSERT INTO kb_client_scope(clientId,lastCall) VALUES(?,?)
            ON CONFLICT(clientId) DO UPDATE SET lastCall=excluded.lastCall`,
            id,
            Date.now(),
          )
        }
        socket.end(JSON.stringify({ data: { library, ...result } }))
      } catch (err: any) {
        const error = err instanceof z.ZodError ? 'INPUT' : errors.has(err.code) ? err.code : 'DENIED'
        socket.end(JSON.stringify({ error }))
      }
    }
  })
  function list(l: string) {
    return {
      target: s.one('SELECT target FROM kb_client_preference WHERE slot=1')?.target || 'Claude Code',
      bin: fileURLToPath(new URL('../../bin/knowledge.mjs', import.meta.url)),
      items: s
        .all(
          `SELECT c.id,c.libraryId,c.name,c.expires,c.created,c.access,a.scope,a.lastCall
           FROM kb_clients c LEFT JOIN kb_client_scope a ON c.id=a.clientId
           WHERE c.libraryId=? ORDER BY c.created DESC LIMIT 100`,
          l,
        )
        .map((row) => clientInfo(s, row))
        .map((r) =>
          r.expires !== null
            ? { ...r, status: 'expired' }
            : r.access === 'off'
              ? { ...r, status: 'unscoped' }
              : { ...r, status: 'active', file: file(r.id) },
        ),
    }
  }
  return {
    async start() {
      // Caller holds the profile lock. Only remove a leftover socket in our private directory.
      if (process.platform !== 'win32' && existsSync(endpoint) && lstatSync(endpoint).isSocket())
        unlinkSync(endpoint)
      await new Promise<void>((ok, reject) => {
        server.once('error', reject)
        server.listen(endpoint, () => {
          if (process.platform !== 'win32') chmodSync(endpoint, 0o600)
          ok()
        })
      })
    },
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((ok) => server.close(() => ok()))
    },
    call(op: string, i: Row) {
      const l = i.libraryId
      if (op === 'connection.list') return list(l)
      if (op === 'connection.preference') {
        const target = z.enum(['Claude Code', 'Codex', 'CLI']).parse(i.target)
        s.run('INSERT OR REPLACE INTO kb_client_preference VALUES(1,?)', target)
        return { target }
      }
      if (op === 'connection.test') {
        const id = required(i.id)
        const row = s.one(
          'SELECT id,token FROM kb_clients WHERE libraryId=? AND id=? AND expires IS NULL',
          l,
          id,
        )
        if (!row) fail('此连接已失效，请重新创建连接')
        let valid = false
        try {
          const info = lstatSync(file(id))
          if (
            info.isFile() &&
            info.size <= 4096 &&
            (process.platform === 'win32' || (info.uid === process.getuid?.() && !(info.mode & 0o077)))
          ) {
            const data = JSON.parse(readFileSync(file(id), 'utf8'))
            valid = data.id === id && hash(data.token) === row.token && data.endpoint === endpoint
          }
        } catch {}
        if (!valid || !server.listening) fail('连接文件不可用，请核对权限或重新创建连接')
        const grant = c.grants({ clientId: id })[0]
        const state = visibility(s, grant)
        if (state === 'offline') fail('宿主可达，当前知识库的存储目录已离线', 'STORAGE')
        const readable = state === 'ready'
        return {
          host: true,
          readable,
          lastCall: s.one('SELECT lastCall FROM kb_client_scope WHERE clientId=?', id)?.lastCall,
        }
      }
      if (op === 'connection.create') {
        const previous = i.replaceId == null ? undefined : z.uuid().parse(i.replaceId)
        if (
          previous &&
          !s.one('SELECT 1 FROM kb_clients WHERE libraryId=? AND id=? AND expires IS NULL', l, previous)
        )
          fail('原连接已撤销或失效，请重新核对授权')
        if (!previous && s.one('SELECT count(*) n FROM kb_clients WHERE libraryId=?', l)!.n >= 100)
          fail('请先清理不再使用的连接')
        const serialized = rawScope(s, l, i.raw)
        if (!serialized) fail('请选择知识库、知识源或标签')
        const access = z.enum(['read', 'manage']).default('read').parse(i.access)
        const scope = JSON.parse(serialized)
        if (access === 'manage' && !scope.all && (scope.sourceIds.length || !scope.tagIds.length))
          fail('管理连接仅支持整库或指定标签')
        const id = uid(),
          token = randomBytes(32).toString('hex')
        s.run(
          'INSERT INTO kb_clients(id,libraryId,name,token,expires,created,access) VALUES(?,?,?,?,NULL,?,?)',
          id,
          l,
          required(i.name, 100),
          hash(token),
          Date.now(),
          access,
        )
        s.run('INSERT INTO kb_client_scope(clientId,scope) VALUES(?,?)', id, serialized)
        if (previous) {
          s.run('DELETE FROM kb_clients WHERE id=?', previous)
          s.touch(l, 'connection.revoke', previous)
        }
        s.touch(l, op, id)
        const result = { ...list(l), createdId: id }
        writeFileSync(file(id), JSON.stringify({ id, token, endpoint }), { mode: 0o600, flag: 'wx' })
        try {
          if (previous && existsSync(file(previous))) unlinkSync(file(previous))
        } catch {
          unlinkSync(file(id))
          fail('无法移除原连接文件，请检查文件权限后重试')
        }
        return result
      }
      if (op === 'connection.revoke') {
        const row =
          s.one('SELECT id FROM kb_clients WHERE libraryId=? AND id=?', l, required(i.id)) ||
          fail('未找到此连接')
        s.run('DELETE FROM kb_clients WHERE id=?', row.id)
        if (existsSync(file(row.id))) unlinkSync(file(row.id))
        s.touch(l, op, row.id)
        return list(l)
      }
      fail('未知连接操作')
    },
  }
}
