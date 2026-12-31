import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import options from '../src/main/agents/agents.json'
import { AntigravityStreamParser, antigravityProvider, readServers } from '../src/main/agents/antigravity'
import type { AgentRequest, StepUpdate } from '../src/main/agents/provider'

const REQUEST: AgentRequest = {
  model: 'test', prompt: 'Task', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' }, setupFolder: '/setup',
  servers: { Unity: { command: 'uvx', args: ['${TRIAL_KEY}'], env: { KEY: '${TRIAL_KEY}', NONE: '${NO_SUCH_KEY}' }, allowedTools: ['save'] } },
  folder: '/project', writable: null, canBuild: false, orchestratorTools: [], closedTools: { Unity: ['play'] }, permissions: { deleteFiles: false, commit: true, push: false, publishArtifacts: false }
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

test('agents get the open and closed tools and permissions', () => {
  const read = (request: AgentRequest) => {
    const list = antigravityProvider.getArguments(request, options.providers.antigravity)
    expect(list.filter((x) => x === '--settings')).toHaveLength(1)
    return { prompt: list[list.indexOf('-p') + 1], ...JSON.parse(list[list.indexOf('--settings') + 1]).permissions }
  }

  const code = read(REQUEST)
  expect(code.allow).toEqual(expect.arrayContaining(['command(git diff)', 'command(git commit)', 'mcp(Unity/save)']))
  expect(code.deny).toEqual(expect.arrayContaining(['command(git -C)', 'command(rm)', 'command(git push)', 'mcp(Unity/play)']))
  expect(code.deny).not.toContain('command(git commit)')
  expect(code.prompt).toMatch(/^Task\n\nRules[^]*You may commit[^]*Of the MCP server Unity, only these tools are open: save\. [^]*request_permission/)
  expect(code.allow).toContain('mcp(multiagenttool/request_permission)')

  const granted = read({ ...REQUEST, granted: [{ action: 'command', target: 'make all' }, { action: 'read', target: '/other' }] })
  expect(granted.allow).toEqual(expect.arrayContaining(['command(make all)', 'read_file(/other)']))
  expect(granted.prompt).toContain('The user also allowed you to run the command `make all`, to read /other.')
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
  expect(parser.parse(result)).toEqual([{ type: 'failed', error: expect.stringContaining('command') }])

  // The last command is the one that ended the run.
  for (const command of ['ls', 'make all']) {
    parser.parse(
      `{"event":"step_update","step_update":{"step_index":6,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"parameters":{"CommandLine":"${command}"}}}}`)
  }
  expect(parser.parse(result)).toMatchObject([{ type: 'failed', missing: { action: 'command', target: 'make all' } }])

  parser.parse(
    '{"event":"step_update","step_update":{"step_index":9,"state":"DONE","step_type":"agent_response","text_delta":"Done"}}')
  expect(parser.parse(result)).toEqual([])
})

test('the quota is what is used of the limits for Gemini and Claude 5.5 models', () => {
  const { args, parse } = antigravityProvider.quota!
  expect(args).not.toContain('--disable-slash-commands')
  expect(parse(`warning: Invalid rules found:\n    • unsandboxed(print(f'{len(x)}'))\n${JSON.stringify({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-31T15:04:28Z' },
        { id: 'gemini-5h', window: '5h', remaining_fraction: 1 }
      ] },
      { name: 'Claude and GPT models', buckets: [
        { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.5 },
        { id: '3p-5h', window: '5h', remaining_fraction: 0.8, reset_time: '2026-12-30T00:01:41Z' }
      ] }
    ] } }
  })}`)).toEqual([
    { name: 'seven_day', utilization: 0.25, resets: '2026-12-31T15:04:28Z' },
    { name: 'five_hour', utilization: 0 },
    { name: 'seven_day', group: 'claude', utilization: 0.5 },
    { name: 'five_hour', group: 'claude', utilization: 0.19999999999999996, resets: '2026-12-30T00:01:41Z' }
  ])
  expect(parse('{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"id":"gemini-5h"},{"id":"3p-5h"}]}]}}}')).toEqual([])
})

test('a session with folders to read can not change them, and only asks git for the status', () => {
  const list = antigravityProvider.getArguments({ ...REQUEST, servers: {}, readable: ['/notes', '/odd (1)'] }, options.providers.antigravity)
  expect(list).not.toContain('/odd (1)')
  const { allow, deny } = JSON.parse(list[list.indexOf('--settings') + 1]).permissions

  expect(list).toEqual(expect.arrayContaining(['--sandbox', '--add-dir', '/notes']))
  expect(list.filter((x) => x === '--settings')).toHaveLength(1)
  expect(allow.filter((x: string) => x.startsWith('command('))).toEqual(['command(git -C /notes status)'])
  expect(allow).toContain('read_file(/notes)')
  expect(deny).toEqual(expect.arrayContaining(['write_file(/notes)', 'command(cat)', 'command(git -C /notes log)', 'command(git -C /notes push)']))
})

test('built-in Antigravity models include Gemini and lowest-priority Claude 5.5 models', () => {
  const antigravity = options.list.filter((x) => x.provider === 'antigravity')
  expect(antigravity.map((x) => [x.id, x.name, x.model])).toEqual([
    ['gemini-carbon', 'Gemini Carbon', 'gemini-4-carbon-high'],
    ['gemini-neon', 'Gemini Neon', 'gemini-4-neon-high'],
    ['gemini-helium', 'Gemini Helium', 'gemini-helium-medium'],
    ['gemini-claude-opus', 'Opus 5.5 (Gemini)', 'claude-opus-5-5-medium'],
    ['gemini-claude-sonnet', 'Sonnet 5.5 (Gemini)', 'claude-sonnet-5-5-medium']
  ])
  expect(antigravity.map((x) => [x.id, x.defaultEffort, x.efforts, 'quotaGroup' in x ? x.quotaGroup : undefined])).toEqual([
    ['gemini-carbon', 'high', ['low', 'medium', 'high'], undefined],
    ['gemini-neon', 'high', ['low', 'medium', 'high', 'xhigh'], undefined],
    ['gemini-helium', 'medium', ['low', 'medium', 'high', 'xhigh'], undefined],
    ['gemini-claude-opus', 'medium', ['low', 'medium', 'high'], 'claude'],
    ['gemini-claude-sonnet', 'medium', ['low', 'medium', 'high'], 'claude']
  ])
  const claudeOnGemini = antigravity.filter((x) => 'quotaGroup' in x && x.quotaGroup === 'claude')
  expect(claudeOnGemini.every((x) => x.description.includes('Lowest priority'))).toBe(true)
  expect(options.list.every((x) => x.provider in options.providers && Boolean(x.description))).toBe(true)
})

test('effort selects the matching Antigravity model variant', () => {
  const readModel = (model: string, effort?: AgentRequest['effort']) => {
    const list = antigravityProvider.getArguments({ ...REQUEST, model, effort }, options.providers.antigravity)
    return list[list.indexOf('--model') + 1]
  }

  expect(readModel('gemini-4-carbon-high')).toBe('gemini-4-carbon-high')
  expect(readModel('gemini-4-carbon-high', 'high')).toBe('gemini-4-carbon-high')
  expect(readModel('gemini-4-carbon-high', 'low')).toBe('gemini-4-carbon-low')
  expect(readModel('gemini-4-neon-high', 'xhigh')).toBe('gemini-4-neon-xhigh')
  expect(readModel('gemini-helium-medium', 'medium')).toBe('gemini-helium-medium')
  expect(readModel('gemini-helium-medium', 'high')).toBe('gemini-helium-high')
  expect(readModel('claude-opus-5-5-medium')).toBe('claude-opus-5-5-medium')
  expect(readModel('claude-opus-5-5-medium', 'low')).toBe('claude-opus-5-5-low')
  expect(readModel('claude-opus-5-5-medium', 'high')).toBe('claude-opus-5-5-high')
  expect(readModel('claude-sonnet-5-5-medium', 'low')).toBe('claude-sonnet-5-5-low')
  expect(readModel('claude-sonnet-5-5-medium', 'high')).toBe('claude-sonnet-5-5-high')
})

test('an unsuccessful result is a failure', () => {
  expect(parser.parse('{"event":"result","result":{"status":"ERROR","error":"No quota"}}'))
    .toEqual([{ type: 'failed', error: 'No quota' }])
})

test('a card with attachments opens read-only access to its attachment folder only', () => {
  const list = antigravityProvider.getArguments(
    { ...REQUEST, attachmentFolder: '/data/attachments/7' },
    options.providers.antigravity
  )
  expect(list).toEqual(expect.arrayContaining(['--add-dir', '/data/attachments/7']))
  expect(list.filter((x) => x === '--settings')).toHaveLength(1)
  const { allow, deny } = JSON.parse(list[list.indexOf('--settings') + 1]).permissions
  expect(allow).toContain('read_file(/data/attachments/7)')
  expect(deny).toContain('write_file(/data/attachments/7)')
  // Still keeps normal code rules.
  expect(allow).toContain('command(git diff)')
})

test('agentsFiles and agentsFull sessions get the right permission arguments and notes for Antigravity', () => {
  const base: AgentRequest = {
    ...REQUEST, servers: {}, closedTools: {}, folder: '/Users/me/Agents',
    permissions: { deleteFiles: true, commit: false, push: false, publishArtifacts: false }
  }

  const filesArgs = antigravityProvider.getArguments({ ...base, agentsAccess: 'agentsFiles' }, options.providers.antigravity)
  expect(filesArgs).toEqual(expect.arrayContaining(['--mode', 'accept-edits', '--sandbox']))
  expect(filesArgs).not.toContain('--dangerously-skip-permissions')
  const filesPrompt = filesArgs[filesArgs.indexOf('-p') + 1]
  expect(filesPrompt).toContain('full file access inside the current folder')
  expect(filesPrompt).toContain('never use BypassSandbox for rm or rmdir')
  expect(filesPrompt).toContain('request_permission')
  const filesPerms = JSON.parse(filesArgs[filesArgs.indexOf('--settings') + 1]).permissions
  expect(filesPerms.allow).toEqual(expect.arrayContaining(['command(rm)', 'command(rmdir)']))
  expect(filesPerms.deny).toEqual(expect.arrayContaining(['command(git -C)', 'command(git commit)', 'command(git push)']))
  expect(filesPerms.deny).not.toContain('command(rm)')
  expect(filesPerms.deny).not.toContain('command(rmdir)')

  const fullArgs = antigravityProvider.getArguments(
    { ...base, agentsAccess: 'agentsFull', permissions: { deleteFiles: true, commit: true, push: true, publishArtifacts: false } },
    options.providers.antigravity
  )
  expect(fullArgs).toEqual(expect.arrayContaining(['--mode', 'auto', '--dangerously-skip-permissions']))
  expect(fullArgs).not.toContain('--sandbox')
  expect(fullArgs).not.toContain('--settings')
  expect(fullArgs).not.toContain('accept-edits')
  const fullPrompt = fullArgs[fullArgs.indexOf('-p') + 1]
  expect(fullPrompt).toContain('full file and command permissions')
  expect(fullPrompt).not.toContain('request_permission')
})
