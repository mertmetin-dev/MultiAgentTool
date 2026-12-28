import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import options from '../src/main/agents/agents.json'
import { AntigravityStreamParser, antigravityProvider, readServers } from '../src/main/agents/antigravity'
import type { AgentRequest, StepUpdate } from '../src/main/agents/provider'

const REQUEST: AgentRequest = {
  model: 'test', kind: 'code', prompt: 'Task', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' }, setupFolder: '/setup',
  servers: { Unity: { command: 'uvx', args: ['${TRIAL_KEY}'], env: { KEY: '${TRIAL_KEY}', NONE: '${NO_SUCH_KEY}' }, allowedTools: ['save'] } },
  folder: '/project', writable: null, canBuild: false, orchestratorTools: [], closedTools: { Unity: ['play'] }, permissions: { deleteFiles: false, commit: true, push: false }
}

let parser: AntigravityStreamParser

beforeEach(() => {
  parser = new AntigravityStreamParser(100, 10)
})

test('text parts belong to the same step', () => {
  const [first] = parser.parse(
    '{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"hel"}}')
  const second = parser.parse(
    '{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"lo","usage":{"input_tokens":5,"output_tokens":2,"cache_read_tokens":900}}}')

  expect(second[0]).toMatchObject({ key: (first as StepUpdate).key, state: 'done', appendBody: 'lo' })
  expect(second[1]).toEqual({ type: 'tokens', input: 105, output: 12 })
})

test('code cards get the open and closed tools and permissions', () => {
  const read = (request: AgentRequest) => {
    const list = antigravityProvider.getArguments(request, options.providers.antigravity)
    expect(list.filter((x) => x === '--settings')).toHaveLength(1)
    return { prompt: list[list.indexOf('-p') + 1], ...JSON.parse(list[list.indexOf('--settings') + 1]).permissions }
  }

  const code = read(REQUEST)
  expect(code.allow).toEqual(expect.arrayContaining(['command(git diff)', 'command(git commit)', 'mcp(Unity/save)']))
  expect(code.deny).toEqual(expect.arrayContaining(['command(git -C)', 'command(rm)', 'command(git push)', 'mcp(Unity/play)']))
  expect(code.deny).not.toContain('command(git commit)')
  expect(code.prompt).toMatch(/^Task\n\nRules[^]*You may commit[^]*Of the MCP server Unity, only these tools are open: save\.$/)

  const general = read({ ...REQUEST, kind: 'general', servers: {}, closedTools: {} })
  expect(general.prompt).toBe('Task')
  expect(general.deny).toContain('command(*)')
  expect(general.allow).not.toContain('command(git commit)')
})

test('an agent that may change some files is kept away from the others', () => {
  const folder = mkdtempSync(join(tmpdir(), 'multiagenttool-'))
  mkdirSync(join(folder, 'src/a'), { recursive: true })
  mkdirSync(join(folder, 'src/b'))
  writeFileSync(join(folder, 'src/a/one.ts'), '')
  writeFileSync(join(folder, 'notes.md'), '')
  const readDenied = (change: Partial<AgentRequest>): string[] => {
    const list = antigravityProvider.getArguments({ ...REQUEST, folder, ...change }, options.providers.antigravity)
    return JSON.parse(list[list.indexOf('--settings') + 1]).permissions.deny
  }
  const files = (list: string[]) => list.filter((x) => x.startsWith('write_file')).sort()

  expect(files(readDenied({}))).toEqual([])
  expect(files(readDenied({ writable: ['src/a'] }))).toEqual([`write_file(${folder}/notes.md)`, `write_file(${folder}/src/b)`])
  expect(files(readDenied({ writable: ['src/a/one.ts', 'src/new/two.ts'] }))).toEqual([`write_file(${folder}/notes.md)`, `write_file(${folder}/src/b)`])
  expect(readDenied({ writable: [] })).toEqual(expect.arrayContaining(['write_file(*)', 'command(npm test)']))
  expect(readDenied({ writable: [], canBuild: true })).not.toContain('command(npm test)')
  rmSync(folder, { recursive: true })
})

test('environment variables are filled in for servers', () => {
  process.env.TRIAL_KEY = 'abc'
  const { mcpServers } = JSON.parse(antigravityProvider.getSetupFiles!(REQUEST)['.agents/mcp_config.json'])
  expect(mcpServers.Unity).toEqual({ command: 'uvx', args: ['abc'], env: { KEY: 'abc', NONE: '${NO_SUCH_KEY}' } })
  expect(Object.keys(mcpServers)).toEqual(['Unity', 'multiagenttool'])
})

test('servers without new files were not reached', () => {
  const folder = mkdtempSync(join(tmpdir(), 'multiagenttool-'))
  const write = (server: string, tool: string, time: number) => {
    mkdirSync(join(folder, server), { recursive: true })
    writeFileSync(join(folder, server, tool), '{}')
    utimesSync(join(folder, server, tool), time, time)
  }
  write('Unity', 'save.json', 200)
  write('Unity', 'removed.json', 50)
  write('Unity', 'instructions.md', 200)
  write('Old', 'find.json', 50)
  expect(readServers(folder, ['Unity', 'Old'], 100_000)).toEqual([])

  write('multiagenttool', 'add_card.json', 200)
  expect(readServers(folder, ['Unity', 'Old', 'None'], 100_000)).toMatchObject([
    { type: 'serverTools', server: 'Unity', tools: ['save'] },
    { type: 'step', kind: 'connection', state: 'failed', title: 'Old' }, { type: 'step', title: 'None' }
  ])
  rmSync(folder, { recursive: true })
})

test('a tool without permission is denied', () => {
  expect(parser.parse(
    '{"event":"step_update","step_update":{"step_index":6,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"rm a"},"error":{"type":"TOOL_ERROR","message":"permission check failed for command"}}}}'))
    .toMatchObject([{ kind: 'tool', state: 'denied', body: 'rm a' }])
})

test('a tool that ends with an error fails with the reason', () => {
  expect(parser.parse(
    '{"event":"step_update","step_update":{"step_index":6,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"echo hi"},"error":{"type":"TOOL_ERROR","message":"Permission denied"}}}}'))
    .toMatchObject([{ kind: 'tool', state: 'failed', body: 'echo hi', output: 'Permission denied' }])
})

test('a sub-agent is shown with its role', () => {
  expect(parser.parse(
    '{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"subagent","subagent_info":{"subagents":[{"type_name":"self","role":"File Writer","initial_prompt":"Write a file"}]}}}'))
    .toMatchObject([{ kind: 'agent', state: 'running', title: 'File Writer' }])
})

test('a missing permission without an answer is a failure', () => {
  const result = '{"event":"result","result":{"status":"SUCCESS","denied_actions":[{"action":"command"}]}}'
  expect(parser.parse(result)).toMatchObject([{ type: 'failed', error: expect.stringContaining('command') }])

  parser.parse(
    '{"event":"step_update","step_update":{"step_index":9,"state":"DONE","step_type":"agent_response","text_delta":"Done"}}')
  expect(parser.parse(result)).toEqual([])
})

test('the quota is what is used of the limits for Gemini models', () => {
  const { args, parse } = antigravityProvider.quota!
  expect(args).not.toContain('--disable-slash-commands')
  expect(parse(`warning: Invalid rules found:\n    • unsandboxed(print(f'{len(x)}'))\n${JSON.stringify({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-31T15:04:28Z' },
        { id: 'gemini-5h', window: '5h', remaining_fraction: 1 }
      ] },
      { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 0.5 }] }
    ] } }
  })}`)).toEqual([{ name: 'seven_day', utilization: 0.25, resets: '2026-12-31T15:04:28Z' }, { name: 'five_hour', utilization: 0 }])
  expect(parse('{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"id":"gemini-5h"}]}]}}}')).toEqual([])
})

test('an unsuccessful result is a failure', () => {
  expect(parser.parse('{"event":"result","result":{"status":"ERROR","error":"No quota"}}'))
    .toEqual([{ type: 'failed', error: 'No quota' }])
})
