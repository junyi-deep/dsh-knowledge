// Loopback only. The disposable DSH profile must use synthetic documents and conversations.
// DSH_TEST_GENERATOR=/absolute/program node scripts/dsh-model.mjs [port]
// The program receives one JSON document on stdin and emits plain text or one tool_use.
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { realpathSync, statSync } from 'node:fs'
import { z } from 'zod'
import { readOptions } from '../bin/mcp-inputs.mjs'

const id = z.string().min(1).max(256)
const limit = z.number().int().min(1).max(20).optional()
const target = { libraryId: id, pageId: id }
const schemas = new Map([
  [
    'knowledge_search',
    z.strictObject({ query: z.string().trim().min(1).max(500), libraryId: id.optional(), limit }),
  ],
  ['knowledge_read', z.strictObject({ ...target, ...readOptions, limit })],
])

function text(content) {
  if (typeof content === 'string') return content
  return Array.isArray(content)
    ? content
        .filter((p) => p?.type === 'text')
        .map((p) => p.text)
        .join('\n')
    : ''
}
function envelope(body) {
  if (!Array.isArray(body.messages) || !body.messages.length) throw new Error('messages')
  const tools = (body.tools ?? []).map((t) => t.name).filter((name) => schemas.has(name))
  const kind = body.tools?.length ? 'agent' : 'text'
  const results = []
  let prompt = ''
  for (const m of body.messages.toReversed()) {
    if (m.role !== 'user') continue
    const blocks = Array.isArray(m.content) ? m.content.filter((p) => p?.type === 'tool_result') : []
    if (blocks.length) {
      results.unshift(...blocks.map((r) => text(r.content).slice(0, 32000)))
      continue
    }
    prompt = text(m.content)
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
      .trim()
      .slice(-60000)
    break
  }
  // Exclude DSH system messages, hidden reasoning, and earlier turns.
  return { kind, prompt, tools, results: results.slice(-6) }
}

function fixture({ kind, prompt, tools, results }) {
  if (kind !== 'agent') return 'Synthetic fixture'
  if (results.length) return 'Synthetic result ' + results.at(-1).slice(0, 3000)
  if (!tools.includes('knowledge_search')) return 'Synthetic result — no knowledge access'
  return JSON.stringify({
    type: 'tool_use',
    name: 'knowledge_search',
    input: { query: prompt.includes('SyntheticOrbit') ? 'SyntheticOrbit' : prompt.slice(-120) },
  })
}
function backend(path) {
  if (!path) return fixture
  if (!isAbsolute(path)) throw new Error('DSH_TEST_GENERATOR must be an absolute path')
  const file = realpathSync(path)
  if (!statSync(file).isFile()) throw new Error('Invalid test generator')
  const [executable, ...args] = file.endsWith('.mjs') ? [process.execPath, file] : [file]
  return (input, signal) =>
    new Promise((accept, reject) => {
      const child = execFile(
        executable,
        args,
        {
          shell: false,
          signal,
          timeout: 90000,
          maxBuffer: 256 * 1024,
          env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
        },
        (err, stdout) => (err ? reject(new Error('generator failed')) : accept(stdout.trim())),
      )
      child.stdin.on('error', reject)
      child.stdin.end(JSON.stringify(input) + '\n')
    })
}
function blockFor(output, tools) {
  if (!output) throw new Error('empty output')
  let value
  try {
    value = JSON.parse(output)
  } catch {}
  if (value?.type !== 'tool_use') return { type: 'text', text: output }
  if (!schemas.has(value.name) || !tools.includes(value.name)) throw new Error('tool not allowed')
  return {
    type: 'tool_use',
    id: 'call_' + randomUUID(),
    name: value.name,
    input: schemas.get(value.name).parse(value.input),
  }
}

export function respond(res, body, block) {
  const tool = block.type === 'tool_use'
  const stop_reason = tool ? 'tool_use' : 'end_turn'
  const message = {
    type: 'message',
    id: 'msg_' + randomUUID(),
    role: 'assistant',
    model: body.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 8, output_tokens: 0 },
  }
  if (!body.stream) {
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        ...message,
        content: [block],
        stop_reason,
        usage: { input_tokens: 8, output_tokens: 5 },
      }),
    )
    return
  }
  res.setHeader('Content-Type', 'text/event-stream')
  const emit = (event) => res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  emit({ type: 'message_start', message })
  emit({
    type: 'content_block_start',
    index: 0,
    content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' },
  })
  emit({
    type: 'content_block_delta',
    index: 0,
    delta: tool
      ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
      : { type: 'text_delta', text: block.text },
  })
  emit({ type: 'content_block_stop', index: 0 })
  emit({ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } })
  emit({ type: 'message_stop' })
  res.end()
}

export function modelServer({
  generator = process.env.DSH_TEST_GENERATOR,
  observe = () => {},
  subagent,
} = {}) {
  const run = backend(generator)
  let delegated = false
  return createServer(async (req, res) => {
    if (req.headers.origin || req.headers['x-api-key'] !== 'synthetic-test') return res.writeHead(403).end()
    if (req.method === 'GET' && req.url === '/models') {
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
    }
    if (req.method !== 'POST' || req.url !== '/v1/messages') return res.writeHead(404).end()
    const control = new AbortController()
    res.once('close', () => control.abort())
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 4 * 1024 * 1024) return res.writeHead(413).end()
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const input = envelope(body)
      const autoTitle =
        input.kind === 'text' && input.prompt.startsWith('Generate the session title from this JSON array')
      // Only the opt-in local fixture can request one synthetic child.
      // Keep the generator's knowledge-only tool allowlist unchanged.
      if (
        !generator &&
        subagent &&
        !delegated &&
        input.kind === 'agent' &&
        input.prompt.includes(subagent.trigger) &&
        body.tools.some((tool) => tool.name === 'subagent')
      ) {
        delegated = true
        const block = {
          type: 'tool_use',
          id: 'call_' + randomUUID(),
          name: 'subagent',
          input: { description: '核对会话隔离', prompt: subagent.prompt },
        }
        await observe(input, block, body.model)
        return respond(res, body, block)
      }
      const output = autoTitle ? 'Synthetic fixture' : await run(input, control.signal)
      const block = blockFor(output, input.tools)
      control.signal.throwIfAborted()
      await observe(input, block, body.model)
      respond(res, body, block)
    } catch {
      if (!res.destroyed)
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'Rejected test request or invalid generator output',
            },
          }),
        )
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = modelServer({
    observe: ({ kind, tools, results }, block) =>
      console.log(
        JSON.stringify({
          kind,
          tools,
          results: results.length,
          returned: block.name || 'text',
        }),
      ),
  })
  server.listen(Number(process.argv[2] ?? 18380), '127.0.0.1', () => {
    console.log(
      JSON.stringify({
        url: 'http://127.0.0.1:' + server.address().port,
        mode: process.env.DSH_TEST_GENERATOR ? 'external' : 'fixture',
      }),
    )
  })
}
