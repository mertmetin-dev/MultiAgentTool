import { beforeEach, expect, test } from 'vitest'
import options from '../src/main/agents/agents.json'
import { ClaudeStreamParser, claudeProvider } from '../src/main/agents/claude'
import type { AgentRequest } from '../src/main/agents/provider'

const AGENT_CALL =
  '{"type":"assistant","uuid":"u1","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"toolu_1","name":"Agent","input":{"description":"Find it","prompt":"Look for blue"}}]}}'

let parser: ClaudeStreamParser

beforeEach(() => {
  parser = new ClaudeStreamParser()
})

test('the first line gives the conversation id', () => {
  expect(parser.parse('{"type":"system","subtype":"init","session_id":"abc"}'))
    .toEqual([{ type: 'conversation', externalId: 'abc' }])
})

test('a server that can not be reached gives a failed step', () => {
  expect(parser.parse(
    '{"type":"system","subtype":"init","session_id":"abc","uuid":"u1","mcp_servers":[{"name":"Unity","status":"failed"},{"name":"Other","status":"connected"},{"name":"multiagenttool","status":"connected"}],"tools":["Read","mcp__Other__find","mcp__multiagenttool__add_card"]}'))
    .toEqual([
      { type: 'conversation', externalId: 'abc' },
      { type: 'step', key: 'u1:Unity', kind: 'connection', state: 'failed', title: 'Unity', output: 'failed' },
      { type: 'serverTools', server: 'Other', tools: ['find'] }
    ])
})

test('closed tools of a server stay out of the context, but are not forgotten', () => {
  const request: AgentRequest = {
    model: 'test', prompt: 'Task', folder: '/project', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' },
    setupFolder: '/setup', servers: { Unity: { command: 'unity', allowedTools: ['find'] } }, closedTools: { Unity: ['play', 'save'] },
    permissions: { deleteFiles: false, commit: false, push: false, publishArtifacts: false }, writable: null, canBuild: false, orchestratorTools: []
  }
  const list = claudeProvider.getArguments(request, options.providers.claude)
  expect(list[list.indexOf('mcp__Unity__play,mcp__Unity__save') - 1]).toBe('--disallowedTools')
  expect(list[list.indexOf('mcp__Unity__find') - 1]).toBe('--allowedTools')

  expect(claudeProvider.createParser(0, 0, request.closedTools).parse(
    '{"type":"system","subtype":"init","session_id":"abc","mcp_servers":[{"name":"Unity","status":"connected"}],"tools":["mcp__Unity__find","mcp__Unity__new"]}'))
    .toContainEqual({ type: 'serverTools', server: 'Unity', tools: ['find', 'new', 'play', 'save'] })
})

test('steps of a sub-agent point to the call that started them', () => {
  const [call] = parser.parse(AGENT_CALL)
  const [inner] = parser.parse(
    '{"type":"assistant","uuid":"u2","parent_tool_use_id":"toolu_1","message":{"content":[{"type":"text","text":"blue"}]}}')

  expect(call).toMatchObject({ key: 'toolu_1', kind: 'agent', title: 'Find it', body: 'Look for blue' })
  expect(inner).toMatchObject({ kind: 'text', parentKey: 'toolu_1', body: 'blue' })
})

test('a background agent stays open until its notification', () => {
  parser.parse(AGENT_CALL)
  parser.parse('{"type":"system","subtype":"task_started","tool_use_id":"toolu_1","is_backgrounded":true}')

  expect(parser.parse(
    '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_1","content":[{"type":"text","text":"Async agent launched"}]}]}}'))
    .toEqual([])
  expect(parser.parse(
    '{"type":"system","subtype":"task_notification","tool_use_id":"toolu_1","status":"completed","summary":"blue"}'))
    .toEqual([{ type: 'step', key: 'toolu_1', state: 'done', output: 'blue' }])
})

test('a tool error fails the step', () => {
  expect(parser.parse(
    '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_2","is_error":true,"content":"denied"}]}}'))
    .toEqual([{ type: 'step', key: 'toolu_2', state: 'failed', output: 'denied' }])
})

test('a call without permission is denied, not failed', () => {
  parser.parse('{"type":"system","subtype":"permission_denied","tool_name":"Bash","tool_use_id":"toolu_3"}')
  expect(parser.parse(
    '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_3","is_error":true,"content":"refused"}]}}'))
    .toEqual([{ type: 'step', key: 'toolu_3', state: 'denied', output: 'refused' }])
})

test('the result adds up the tokens of all models', () => {
  expect(parser.parse(
    '{"type":"result","subtype":"success","is_error":false,"modelUsage":{"a":{"inputTokens":6,"outputTokens":10,"cacheReadInputTokens":900,"cacheCreationInputTokens":100},"b":{"inputTokens":4,"outputTokens":5}}}'))
    .toEqual([{ type: 'tokens', input: 110, output: 15 }])
})

test('a failed result reports the reason', () => {
  expect(parser.parse('{"type":"result","subtype":"success","is_error":true,"result":"Limit reached"}'))
    .toEqual([{ type: 'failed', error: 'Limit reached' }])
})

test('a rate limit event gives the quota', () => {
  expect(parser.parse(
    '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.11,"resetsAt":1798493400}}}}'))
    .toEqual([{ type: 'quota', windows: [{ name: 'five_hour', utilization: 0.11, resets: '2026-12-28T21:30:00.000Z' }] }])
})

test('an agent that may change some files gets only those', () => {
  const request: AgentRequest = {
    model: 'test', prompt: 'Task', folder: '/project', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' },
    setupFolder: '/setup', servers: {}, closedTools: {}, permissions: { deleteFiles: false, commit: false, push: false, publishArtifacts: false },
    writable: ['src/a b'], canBuild: false, orchestratorTools: ['get_tasks']
  }
  const read = (change: Partial<AgentRequest>) => claudeProvider.getArguments({ ...request, ...change }, options.providers.claude)

  // The last mode counts.
  expect(read({}).slice(read({}).lastIndexOf('--permission-mode'))).toEqual(expect.arrayContaining(['dontAsk', 'Edit(/src/a b)', 'Edit(/src/a b/**)', 'Bash(npm *)']))
  expect(read({})).toContain('mcp__multiagenttool__get_tasks')
  expect(read({})).not.toContain('--effort')
  expect(read({ effort: 'xhigh' })).toEqual(expect.arrayContaining(['--effort', 'xhigh']))
  expect(read({ effort: 'max', externalId: 'c1' })).toEqual(expect.arrayContaining(['--effort', 'max', '--resume', 'c1']))
  expect(read({ canBuild: true })).not.toContain('Bash(npm *)')
  expect(read({ writable: null })).not.toContain('dontAsk')
})

test('a session with folders to read can not change them', () => {
  const request: AgentRequest = {
    model: 'test', prompt: 'Task', folder: '/work', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' },
    setupFolder: '/setup', servers: {}, closedTools: {}, permissions: { deleteFiles: true, commit: true, push: true, publishArtifacts: true },
    writable: null, canBuild: false, orchestratorTools: [], readable: ['/notes', '/code/a b']
  }
  const list = claudeProvider.getArguments(request, options.providers.claude)

  expect(list).toEqual(expect.arrayContaining(['--add-dir', '/notes', '/code/a b', 'Read,Edit,Write,Grep,Glob,Bash,Agent,WebSearch,WebFetch,Artifact']))
  // Only its own folder is open for changes.
  expect(list).toEqual(expect.arrayContaining(['dontAsk', 'Edit(//notes/**)', 'Edit(//code/a b/**)']))
  expect(list.some((x) => x.startsWith('Edit(/**),'))).toBe(true)
  expect(list).toContain('{"permissions":{"blockReadsOutsideWorkingDirectories":true}}')
  expect(list).toEqual(expect.arrayContaining(['Bash(git -C /notes log *)', 'Bash(git -C "/code/a b" diff)', 'Bash(git * push *)', 'Bash(git * --ou*)']))
  // A bare rule would open the file tools outside the folders, and "diff" with any arguments reads any file.
  expect(list.filter((x) => x.split(',').includes('Read') && !x.includes('Bash'))).toEqual([])
  expect(list.filter((x) => x.endsWith(' diff *)'))).toEqual([])
  expect(list).not.toContain('acceptEdits')
})

test('publishing artifacts is closed until the user opens it', () => {
  const request: AgentRequest = {
    model: 'test', prompt: 'Task', folder: '/project', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' },
    setupFolder: '/setup', servers: {}, closedTools: {}, permissions: { deleteFiles: false, commit: false, push: false, publishArtifacts: false },
    writable: null, canBuild: false, orchestratorTools: []
  }
  const open: AgentRequest = { ...request, permissions: { ...request.permissions, publishArtifacts: true } }
  const read = (x: AgentRequest) => claudeProvider.getArguments(x, options.providers.claude)
  const tools = (x: AgentRequest) => read(x)[read(x).indexOf('--tools') + 1].split(',')

  expect(tools(request)).not.toContain('Artifact')
  expect(read(request)).toContain('Artifact,ArtifactComments,ArtifactData')
  expect(claudeProvider.getEnvironment!(request)).not.toHaveProperty('CLAUDE_CODE_ARTIFACT')

  expect(tools(open)).toContain('Artifact')
  expect(read(open)[read(open).indexOf('Artifact') - 1]).toBe('--allowedTools')
  expect(claudeProvider.getEnvironment!(open)).toMatchObject({ CLAUDE_CODE_ARTIFACT: '1' })
})

test('built-in Claude models support low through max effort with medium as default', () => {
  const claude = options.list.filter((x) => x.provider === 'claude')
  expect(claude.map((x) => [x.id, x.defaultEffort, x.efforts])).toEqual([
    ['claude-opus', 'medium', ['low', 'medium', 'high', 'xhigh', 'max']],
    ['claude-sonnet', 'medium', ['low', 'medium', 'high', 'xhigh', 'max']],
    ['claude-haiku', 'medium', ['low', 'medium', 'high', 'xhigh', 'max']]
  ])
})

test('the quota is read from the text of the usage command', () => {
  const result = 'You are using your subscription\n\nCurrent session: 51% used · 1h 48m of 5h · resets Dec 29 at 3:30am (Europe/Berlin)\n' +
    'Current week (all models): 21% used\nCurrent week (Opus): 90% used\n\n  65%  Start fresh'
  expect(claudeProvider.quota!.parse(JSON.stringify({ result }))).toEqual([
    { name: 'five_hour', utilization: 0.51, resets: 'Dec 29 at 3:30am (Europe/Berlin)' }, { name: 'seven_day', utilization: 0.21 }
  ])
  expect(claudeProvider.quota!.parse('{"result":"Something else"}')).toEqual([])
})

test('a card with attachments opens read-only access to its attachment folder only', () => {
  const request: AgentRequest = {
    model: 'test', prompt: 'Task', folder: '/project', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' },
    setupFolder: '/setup', servers: {}, closedTools: {}, permissions: { deleteFiles: false, commit: false, push: false, publishArtifacts: false },
    writable: null, canBuild: false, orchestratorTools: [], attachmentFolder: '/data/attachments/7'
  }
  const list = claudeProvider.getArguments(request, options.providers.claude)
  expect(list).toEqual(expect.arrayContaining(['--add-dir', '/data/attachments/7']))
  // Code card stays in code mode (acceptEdits), not read-only mode.
  expect(list).toContain('acceptEdits')
  const settings = JSON.parse(list[list.indexOf('--settings') + 1]).permissions
  expect(settings.allow).toContain('Read(//data/attachments/7/**)')
  expect(settings.deny).toEqual(expect.arrayContaining(['Edit(//data/attachments/7/**)', 'Write(//data/attachments/7/**)']))
})

test('agentsFiles and agentsFull sessions get the right permission arguments and notes for Claude', () => {
  const base: AgentRequest = {
    model: 'test', prompt: 'Update notes', folder: '/Users/me/Agents', externalId: null,
    tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' }, setupFolder: '/setup',
    servers: {}, closedTools: {}, writable: null, canBuild: false, orchestratorTools: [],
    permissions: { deleteFiles: true, commit: false, push: false, publishArtifacts: false }
  }

  const filesReq: AgentRequest = { ...base, agentsAccess: 'agentsFiles' }
  const filesArgs = claudeProvider.getArguments(filesReq, options.providers.claude)
  expect(filesArgs).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits', '--permission-prompts', 'none']))
  expect(filesArgs).not.toContain('dontAsk')
  expect(filesArgs).not.toContain('--dangerously-skip-permissions')
  expect(filesArgs.join(' ')).not.toContain('Bash(rm *)')
  expect(filesArgs.join(' ')).not.toContain('Bash(rmdir *)')
  expect(filesArgs).toEqual(expect.arrayContaining(['Bash(git -C *)', 'Bash(git commit *)', 'Bash(git push *)']))
  const filesInput = claudeProvider.getInput(filesReq, options.providers.claude)
  expect(filesInput).toContain('full file access inside the current folder')
  expect(filesInput).not.toContain('only files you made in this session')
  expect(filesInput).toContain('request_permission')

  const fullReq: AgentRequest = {
    ...base, agentsAccess: 'agentsFull',
    permissions: { deleteFiles: true, commit: true, push: true, publishArtifacts: false }
  }
  const fullArgs = claudeProvider.getArguments(fullReq, options.providers.claude)
  expect(fullArgs).toContain('--dangerously-skip-permissions')
  expect(fullArgs).not.toContain('acceptEdits')
  expect(fullArgs).not.toContain('dontAsk')
  expect(fullArgs.join(' ')).not.toContain('Bash(rm *)')
  expect(fullArgs.join(' ')).not.toContain('Bash(git commit *)')
  expect(fullArgs.join(' ')).not.toContain('Bash(git push *)')
  expect(fullArgs.join(' ')).not.toContain('Bash(git -C *)')
  expect(fullArgs).toContain('Artifact,ArtifactComments,ArtifactData')
  const fullInput = claudeProvider.getInput(fullReq, options.providers.claude)
  expect(fullInput).toContain('full file and command permissions')
  expect(fullInput).not.toContain('request_permission')
})
