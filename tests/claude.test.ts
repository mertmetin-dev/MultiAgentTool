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
    .toEqual([{ type: 'quota', windows: [{ name: 'five_hour', utilization: 0.11 }] }])
})

test('an agent that may change some files gets only those', () => {
  const request: AgentRequest = {
    model: 'test', kind: 'code', prompt: 'Task', folder: '/project', externalId: null, tools: { url: 'http://127.0.0.1:1/mcp', token: 'secret' },
    setupFolder: '/setup', servers: {}, closedTools: {}, permissions: { deleteFiles: false, commit: false, push: false },
    writable: ['src/a b'], canBuild: false, orchestratorTools: ['get_tasks']
  }
  const read = (change: Partial<AgentRequest>) => claudeProvider.getArguments({ ...request, ...change }, options.providers.claude)

  // The last mode counts.
  expect(read({}).slice(read({}).lastIndexOf('--permission-mode'))).toEqual(expect.arrayContaining(['dontAsk', 'Edit(/src/a b)', 'Edit(/src/a b/**)', 'Bash(npm *)']))
  expect(read({})).toContain('mcp__multiagenttool__get_tasks')
  expect(read({ canBuild: true })).not.toContain('Bash(npm *)')
  expect(read({ writable: null })).not.toContain('dontAsk')
})

test('the quota is read from the text of the usage command', () => {
  const result = 'You are using your subscription\n\nCurrent session: 51% used · 1h 48m of 5h · resets Dec 29 at 3:30am (Europe/Berlin)\n' +
    'Current week (all models): 21% used\nCurrent week (Opus): 90% used\n\n  65%  Start fresh'
  expect(claudeProvider.quota!.parse(JSON.stringify({ result }))).toEqual([
    { name: 'five_hour', utilization: 0.51, resets: 'Dec 29 at 3:30am (Europe/Berlin)' }, { name: 'seven_day', utilization: 0.21 }
  ])
  expect(claudeProvider.quota!.parse('{"result":"Something else"}')).toEqual([])
})
