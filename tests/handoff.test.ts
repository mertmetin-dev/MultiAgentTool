import { expect, test } from 'vitest'
import { buildHandoffContext, carryOverPermissions } from '../src/main/board/handoff'
import type { PermissionRequest, SessionHistory, StepView } from '../src/shared/types'

function makeSession(overrides: Partial<SessionHistory['session']> = {}): SessionHistory['session'] {
  return {
    id: 1,
    cardId: 10,
    agentId: 'claude-opus',
    agentName: 'Opus 5.6',
    state: 'failed',
    error: 'Rate limit reached',
    startedAt: '2026-12-30T00:00:00.000Z',
    endedAt: '2026-12-30T00:05:00.000Z',
    inputTokens: 1000,
    outputTokens: 200,
    canContinue: true,
    ...overrides
  }
}

function makeStep(overrides: Partial<StepView>): StepView {
  return {
    cardId: 10,
    sessionId: 1,
    key: 'step-1',
    parentKey: null,
    kind: 'text',
    state: 'done',
    title: '',
    body: '',
    output: '',
    ...overrides
  }
}

test('buildHandoffContext returns null for empty history', () => {
  expect(buildHandoffContext([])).toBeNull()
})

test('buildHandoffContext summarizes steps, excludes thinking and nested subagent text, and includes outcome', () => {
  const history: SessionHistory[] = [{
    session: makeSession(),
    steps: [
      makeStep({ key: '1', kind: 'user', body: 'Fix the login grid layout' }),
      makeStep({ key: '2', kind: 'thinking', body: 'Internal secret reasoning' }),
      makeStep({ key: '3', kind: 'tool', title: 'Edit', body: 'file: Login.tsx\nold: a\nnew: b', output: 'Updated Login.tsx' }),
      makeStep({ key: '4', kind: 'agent', title: 'Explore', body: 'Find styles', output: 'Found styles in app.css' }),
      makeStep({ key: '5', kind: 'text', parentKey: '4', body: 'Nested subagent chatter' }),
      makeStep({ key: '6', kind: 'connection', state: 'failed', title: 'UnityMCP', output: 'failed' }),
      makeStep({ key: '7', kind: 'text', body: 'Updated Login.tsx, still need to run tests.' })
    ]
  }]

  const text = buildHandoffContext(history)!
  expect(text).toContain('Previous agent: Opus 5.6')
  expect(text).toContain('Session ended as: failed (Rate limit reached)')
  expect(text).toContain('git status')
  expect(text).toContain('User: Fix the login grid layout')
  expect(text).toContain('Tool Edit: file: Login.tsx old: a new: b -> Updated Login.tsx')
  expect(text).toContain('Subagent Explore: Found styles in app.css')
  expect(text).toContain('MCP server UnityMCP: failed')
  expect(text).toContain('Agent: Updated Login.tsx, still need to run tests.')
  expect(text).not.toContain('Internal secret reasoning')
  expect(text).not.toContain('Nested subagent chatter')
})

test('buildHandoffContext respects maxChars and preserves newest entries', () => {
  const steps: StepView[] = Array.from({ length: 30 }, (_, index) =>
    makeStep({
      key: `s-${index}`,
      kind: 'tool',
      title: 'Read',
      body: `path: src/file-${index}.ts`,
      output: 'x'.repeat(200)
    })
  )
  steps.push(makeStep({ key: 'final', kind: 'text', body: 'MOST RECENT ANSWER' }))

  const text = buildHandoffContext([{ session: makeSession(), steps }], 1500)!
  expect(text.length).toBeLessThanOrEqual(1500)
  expect(text).toContain('MOST RECENT ANSWER')
  expect(text).toContain('omitted')
  expect(text).not.toContain('src/file-0.ts')
})

test('buildHandoffContext preserves earlier session work on chained handoffs', () => {
  const history: SessionHistory[] = [
    {
      session: makeSession({ id: 1, agentName: 'Opus 5.6', state: 'failed', error: 'Quota exceeded' }),
      steps: [
        makeStep({ sessionId: 1, key: '1', kind: 'text', body: 'Refactored parser in step 1.' })
      ]
    },
    {
      session: makeSession({ id: 2, agentId: 'gemini-neon', agentName: 'Gemini Neon', state: 'failed', error: 'Quota exceeded' }),
      steps: [
        makeStep({ sessionId: 2, key: '2', kind: 'user', body: 'Continue' })
      ]
    }
  ]

  const text = buildHandoffContext(history)!
  expect(text).toContain('Previous agent: Gemini Neon')
  expect(text).toContain('--- Session: Opus 5.6 (failed (Quota exceeded)) ---')
  expect(text).toContain('Refactored parser in step 1.')
  expect(text).toContain('--- Session: Gemini Neon (failed (Quota exceeded)) ---')
})

test('carryOverPermissions keeps commands only within the same provider and always keeps read/write', () => {
  const approved: PermissionRequest[] = [
    { action: 'read', target: '/tmp/data' },
    { action: 'write', target: '/tmp/out' },
    { action: 'command', target: 'npm run lint' }
  ]

  expect(carryOverPermissions(approved, 'claude', 'claude')).toEqual(approved)
  expect(carryOverPermissions(approved, 'claude', 'antigravity')).toEqual([
    { action: 'read', target: '/tmp/data' },
    { action: 'write', target: '/tmp/out' }
  ])
  expect(carryOverPermissions(approved, 'antigravity', 'claude')).toEqual([
    { action: 'read', target: '/tmp/data' },
    { action: 'write', target: '/tmp/out' }
  ])
  expect(carryOverPermissions(approved, null, 'claude')).toEqual([
    { action: 'read', target: '/tmp/data' },
    { action: 'write', target: '/tmp/out' }
  ])
})
