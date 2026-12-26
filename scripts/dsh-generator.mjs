// Optional model adapter for the synthetic E06/E07 cases only. No real documents,
// credentials, DSH system prompts, conversation history or file tools are passed.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { z } from 'zod'

const input = JSON.parse(Buffer.concat(await Array.fromAsync(process.stdin)).toString())
const title = 'SyntheticOrbit'
const evidence = 'SyntheticOrbit 的演练口令是 ORBIT-417。'
const question = 'SyntheticOrbit 的演练口令是什么？'
const id = z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/)
function redact(data) {
  const match = JSON.parse(data)
  if (Array.isArray(match.results)) {
    return z
      .object({
        results: z
          .array(
            z.object({
              pageId: id,
              libraryId: id,
              name: z.literal(title),
              excerpt: z.literal(evidence),
            }),
          )
          .max(1),
      })
      .parse(match)
  }
  return z
    .object({
      page: z.object({ name: z.literal(title), text: z.literal(evidence) }),
      sources: z.array(z.object({ quote: z.literal(evidence) })).length(1),
    })
    .parse(match)
}
function task() {
  if (input.kind === 'text' && input.prompt.includes(evidence) && input.prompt.includes(question)) {
    return '根据材料回答问题，用 [1] 标明引用。问题 ' + question + ' 材料 [1] ' + evidence
  }
  if (input.kind !== 'agent' || input.prompt !== question)
    throw new Error('Synthetic evaluation prompt required')
  const tools = z
    .array(z.enum(['knowledge_search', 'knowledge_read', 'knowledge_neighbors', 'knowledge_propose']))
    .parse(input.tools)
  return [
    'Decide the next action for a knowledge-base assistant. No external actions are available.',
    'If a lookup is needed, return ONLY one JSON object in this format without markdown: ' +
      '{"type":"tool_use","name":"knowledge_search","input":{"query":"page title"}} or ' +
      '{"type":"tool_use","name":"knowledge_read","input":{"libraryId":"...","pageId":"..."}}.',
    'Use search for a page title and read the exact matching page to verify the source before giving an answer.',
    'Use only listed tools. If no tools are available respond exactly 无已授权知识库. If a verified quotation is available, answer in Chinese and cite [1].',
    JSON.stringify({ question, tools, results: input.results.map(redact) }),
  ].join('\n')
}
const prompt = task()
const cwd = mkdtempSync('/tmp/dsh-test-generation-')
try {
  const output = execFileSync(
    'codex',
    [
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--disable',
      'shell_tool',
      '--disable',
      'plugins',
      '--disable',
      'shell_snapshot',
      '--disable',
      'multi_agent',
      '-c',
      'mcp_servers={}',
      '-c',
      'web_search="disabled"',
      '-c',
      'model_reasoning_effort="low"',
      '-',
    ],
    {
      cwd,
      input: 'Do not invoke any real tools, read files, or access external resources.\n' + prompt,
      env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
      encoding: 'utf8',
      timeout: 80000,
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  )
  process.stdout.write(output.trim())
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
