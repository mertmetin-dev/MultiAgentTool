import { beforeEach, expect, test } from 'vitest'
import { AntigravityStreamParser } from '../src/main/agents/antigravity'
import type { StepUpdate } from '../src/main/agents/provider'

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

test('a denied tool fails with the reason', () => {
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

test('an unsuccessful result is a failure', () => {
  expect(parser.parse('{"event":"result","result":{"status":"ERROR","error":"No quota"}}'))
    .toEqual([{ type: 'failed', error: 'No quota' }])
})
