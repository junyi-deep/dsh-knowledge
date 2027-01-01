// Disposable ACP peer. Uses only the public HTTP MCP endpoint provided to it by Agent Bridge.
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const agentInfo = { name: 'Orbit', version: '1.0.0' }
const model = { modelId: 'orbit', name: 'Orbit' }
const send = (packet) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
let servers = []
async function answer(params) {
  const server = servers.find((s) => s.type === 'http' && s.name.startsWith('dsh'))
  if (!server) throw Error('No HTTP MCP server from Bridge')
  const url = new URL(server.url)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw Error('Loopback required')
  const headers = Object.fromEntries(server.headers.map((h) => [h.name, h.value]))
  const client = new Client(agentInfo)
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers, redirect: 'error' } }),
    )
    const { tools } = await client.listTools()

    // Forward only this turn to the same local model used by runSession.
    const endpoint = new URL('/v1/messages', process.argv[2])
    if (
      endpoint.origin !== process.argv[2] ||
      endpoint.hostname !== '127.0.0.1' ||
      endpoint.protocol !== 'http:'
    )
      throw Error('Loopback required')
    const messages = [{ role: 'user', content: params.prompt }]
    async function reply() {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { 'x-api-key': 'synthetic-test', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'orbit',
          messages,
          tools: tools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            input_schema: inputSchema,
          })),
        }),
      })
      return (await response.json()).content[0]
    }
    const block = await reply()
    if (block.type === 'text') return block.text
    if (block.name !== 'knowledge_search' || block.input.query !== 'SyntheticOrbit')
      throw Error('Unexpected model request')
    const tool = await client.callTool({ name: block.name, arguments: block.input })
    messages.push(
      { role: 'assistant', content: [block] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: block.id, content: tool.content }] },
    )
    return (await reply()).text
  } finally {
    await client.close()
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  let result = {}
  if (method === 'initialize')
    result = {
      protocolVersion: 1,
      agentInfo,
      agentCapabilities: { mcpCapabilities: { http: true } },
      authMethods: [],
    }
  if (method === 'session/new') {
    servers = params.mcpServers
    result = { sessionId: randomUUID(), models: { availableModels: [model], currentModelId: model.modelId } }
  }
  if (method === 'session/prompt') {
    const text = await answer(params).catch((e) => 'Orbit failure ' + e.name + ' ' + e.code)
    send({
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      },
    })
    result = { stopReason: 'end_turn' }
  }
  send({ id, result })
}
