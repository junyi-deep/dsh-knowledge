import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

// Only serve the compiled demo. The project and any source files remain private.
const file = new URL('../prototype/index.html', import.meta.url)
const server = createServer(async (req, res) => {
  if (req.url?.split('?')[0] !== '/' || !['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(404).end()
    return
  }
  const html = await readFile(file).catch(() => null)
  if (!html) {
    res.writeHead(503).end()
    return
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
  })
  res.end(html)
})
server.listen(Number(process.env.PORT || 0), '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + server.address().port + '/')
})
