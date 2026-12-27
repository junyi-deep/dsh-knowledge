import { createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync, chmodSync, unlinkSync, existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { type Row, hash, uid, required, fail } from './store.ts'
import type { Catalog } from './catalog.ts'
import { fileURLToPath } from 'node:url'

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
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      text += chunk
      if (text.length > 16384) socket.destroy()
    })
    socket.on('end', async () => {
      try {
        const request = JSON.parse(text)
        const id = required(request.id)
        const row =
          s.one(
            'SELECT * FROM kb_clients WHERE id=? AND token=? AND expires>?',
            id,
            hash(required(request.token)),
            Date.now(),
          ) || fail('连接已撤销')
        const op = request.op
        if (!['knowledge_search', 'knowledge_read', 'knowledge_neighbors'].includes(op)) fail('方法不可用')
        const args = { ...request.input, libraryId: row.libraryId }
        const result = await c.agent(op, args, { clientId: id }, AbortSignal.timeout(25000))
        const library = { id: row.libraryId, name: s.lib(row.libraryId).name }
        socket.end(JSON.stringify({ data: { library, ...result } }))
      } catch {
        socket.end(JSON.stringify({ error: '查询被拒绝，请检查授权及页面范围' }))
      }
    })
  })
  function list(l: string) {
    return {
      bin: fileURLToPath(new URL('../../bin/knowledge.mjs', import.meta.url)),
      items: s
        .all(
          'SELECT id,name,expires,created FROM kb_clients WHERE libraryId=? ORDER BY created DESC LIMIT 100',
          l,
        )
        .map((r) => ({ ...r, file: file(r.id) })),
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
      if (op === 'connection.create') {
        if (s.one('SELECT count(*) n FROM kb_clients WHERE libraryId=?', l)!.n >= 100)
          fail('请先清理不再使用的连接')
        const id = uid(),
          token = randomBytes(32).toString('hex')
        const expires = Date.now() + 86400000 * Math.min(365, Math.max(1, Number(i.days) || 30))
        s.run(
          'INSERT INTO kb_clients VALUES(?,?,?,?,?,?)',
          id,
          l,
          required(i.name, 100),
          hash(token),
          expires,
          Date.now(),
        )
        writeFileSync(file(id), JSON.stringify({ id, token, endpoint }), { mode: 0o600, flag: 'wx' })
        s.touch(l, op, id)
        return list(l)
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
